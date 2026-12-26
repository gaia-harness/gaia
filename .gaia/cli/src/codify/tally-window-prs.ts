/**
 * The merged-PR window read behind `gaia codify-tally`: the `gh` read, the
 * PR-body disposed-finding scan and the per-PR record. See `tally.ts`.
 */
import {isResidualsHeading} from '../residue/attribution.js';
import {KEY_PATTERN, parseKey} from '../residue/key.js';
import {
  SUMMARY_MARKER,
  TRUSTED_AUTHOR_ASSOCIATIONS,
} from '../residue/leftovers.js';
import {structuredError} from '../stderr.js';
import {
  MERGED_PR_PAGE_CEILING,
  MERGED_PR_WINDOW_MAX_PAGES,
  readMergedPrWindow,
} from '../util/merged-pr-window.js';
import {readCommentRevisions} from './comment-history.js';
import type {CommentRevision} from './comment-history.js';
import type {TallyPrRecord} from './compute-tally-types.js';
import {parsePrFindings} from './parse-findings-block.js';
import type {ParsedFindingsBlock} from './parse-findings-block.js';
import {WINDOW_DAYS} from './window.js';

/**
 * The window read plus a success flag. `ghOk` is `true` when the merged-PR
 * window was read successfully (including a genuinely empty window) and `false`
 * when the `gh` read failed, so a network outage is distinguishable from an
 * all-clear at the emit boundary.
 */
type WindowPrs = {
  ghOk: boolean;
  prs: TallyPrRecord[];
};

const windowStartDate = (now: Date): string => {
  const start = new Date(now.getTime() - WINDOW_DAYS * 24 * 60 * 60 * 1000);

  return start.toISOString().slice(0, 10);
};

/** A finding the PR body records as not needing a fix. */
type DisposedFinding = {areaTag: string; findingClass: string};

/**
 * A trusted comment. `editedId`, its GraphQL node id, is kept only for a
 * comment gh reports as edited (`includesCreatedEdit`), the only kind with
 * earlier bodies to read.
 */
type GhComment = {body: string; createdAt: string; editedId?: string};

type GhPr = {
  comments: GhComment[];
  disposed: DisposedFinding[];
  number: number;
};

// tally-semantics:start
// Findings the audit chose not to fix are not recurrence evidence, so the
// tally skips the two PR-body sections the old audit loop rendered for them,
// on PRs merged before the audit driver replaced it. A waive for another
// member's remit and a filed finding still count. The driver writes neither
// section; its refuted findings are dropped by `parseAuditFindings` instead.
//
// Honest limit: the body is the PR author's text, not a trusted comment, so an
// author can hand-write a section that hides findings on their own PR. It
// reaches only that PR's record, never another PR's.
const WAIVED_HEADING = '## Waived below triage threshold (not filed)';
const WAIVED_LINE_PATTERN = /^- (?<path>.+?):\d+ (?<findingClass>[\w./-]+): /u;

// A legacy block's default area tag was the finding path's directory, so that
// is what a body entry is matched on.
const directoryOf = (filePath: string): string => {
  const slash = filePath.lastIndexOf('/');

  return slash === -1 ? '.' : filePath.slice(0, slash);
};

const disposedEntry = (
  heading: string,
  line: string
): DisposedFinding | null => {
  if (heading === WAIVED_HEADING) {
    const groups = WAIVED_LINE_PATTERN.exec(line)?.groups;

    if (groups?.path === undefined || groups.findingClass === undefined) {
      return null;
    }

    return {
      areaTag: directoryOf(groups.path),
      findingClass: groups.findingClass,
    };
  }

  const innerKey = KEY_PATTERN.exec(line)?.[1];
  const key = innerKey === undefined ? null : parseKey(innerKey, 'gate');

  if (!key?.ok) return null;

  return {areaTag: directoryOf(key.value.path), findingClass: key.value.class};
};

// Each section is its heading's contiguous run of `- ` entries.
const disposedFindings = (body: string): DisposedFinding[] => {
  const disposed: DisposedFinding[] = [];
  let heading: null | string = null;
  let listStarted = false;

  for (const line of body.split('\n')) {
    const trimmed = line.trimEnd();

    if (line.startsWith('#')) {
      heading =
        trimmed === WAIVED_HEADING || isResidualsHeading(trimmed) ?
          trimmed
        : null;
      listStarted = false;
    } else if (heading !== null && line.startsWith('- ')) {
      listStarted = true;
      const entry = disposedEntry(heading, line);

      if (entry !== null) disposed.push(entry);
    } else if (listStarted && trimmed !== '') {
      heading = null;
    }
  }

  return disposed;
};

const trustedComment = (comment: unknown): GhComment | null => {
  if (typeof comment !== 'object' || comment === null) return null;
  const {authorAssociation, body, createdAt, id, includesCreatedEdit} =
    comment as Record<string, unknown>;

  // Findings comments are posted under the auditing maintainer's own gh
  // login, so the write-access associations cover every real producer.
  // On a public repository anyone can comment, and the block's in-band
  // `auditor` field is self-declared, so any other association could
  // supersede a real block or fabricate a recurring class. Fails closed:
  // a missing or unrecognized association is untrusted.
  if (
    typeof body !== 'string' ||
    typeof authorAssociation !== 'string' ||
    !TRUSTED_AUTHOR_ASSOCIATIONS.has(authorAssociation)
  ) {
    return null;
  }

  const trusted = {
    body,
    createdAt: typeof createdAt === 'string' ? createdAt : '',
  };

  return typeof id === 'string' && includesCreatedEdit === true ?
      {...trusted, editedId: id}
    : trusted;
};

const parseGhPr = (value: unknown): GhPr | null => {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;

  if (typeof v.number !== 'number' || !Number.isFinite(v.number)) return null;
  if (!Array.isArray(v.comments)) return null;

  return {
    comments: v.comments
      .map(trustedComment)
      .filter((comment): comment is GhComment => comment !== null),
    // Only the entries are kept: the whole window's bodies are several times
    // the size of its comments, and nothing else reads them.
    disposed: typeof v.body === 'string' ? disposedFindings(v.body) : [],
    number: v.number,
  };
};

// Drops one finding per disposed entry from one auditor's findings. Each
// auditor's block is cancelled on its own, because two auditors reporting the
// same waived finding each carry their own copy of it.
const withoutDisposed = (
  findings: TallyPrRecord['findings'],
  disposed: readonly DisposedFinding[]
): TallyPrRecord['findings'] => {
  const remaining = [...findings];

  for (const {areaTag, findingClass} of disposed) {
    const index = remaining.findIndex(
      (finding) =>
        finding.finding_class === findingClass &&
        finding.area_tags.includes(areaTag)
    );

    if (index !== -1) remaining.splice(index, 1);
  }

  return remaining;
};

const placeOf = (findingClass: string, filePath = ''): string =>
  `${findingClass} ${filePath}`;

// The findings of a driver PR's blocks, newest run first. Once a run disputed a
// class in a file, older entries for the same pair still count but lose their
// location, so none becomes an example under the outcome the later ruling
// replaced. A refutation names one finding of the pair, not all of them, so it
// takes the location only from older entries nothing settled: a fixed or
// disputed one stays.
const driverFindings = (
  blocks: readonly ParsedFindingsBlock[]
): TallyPrRecord['findings'] => {
  const disputed = new Set<string>();
  const refutedPlaces = new Set<string>();

  return blocks.flatMap(({findings, refuted = []}) => {
    const kept = findings.map((finding) => {
      const place = placeOf(finding.finding_class, finding.location?.path);
      const outcome = finding.location?.outcome;
      const isSettled = outcome === 'fixed' || outcome === 'disputed';

      return disputed.has(place) || (!isSettled && refutedPlaces.has(place)) ?
          {...finding, location: undefined}
        : finding;
    });

    for (const {finding_class: findingClass, location} of findings) {
      if (location?.outcome === 'disputed') {
        disputed.add(placeOf(findingClass, location.path));
      }
    }

    for (const {finding_class: findingClass, path} of refuted) {
      refutedPlaces.add(placeOf(findingClass, path));
    }

    return kept;
  });
};

// The bodies to parse. A PR with summary comments yields every body they have
// held, newest first across all of them: each GitHub account that audits posts
// its own comment, so comment order is not run order. A comment's current body
// dates from its last edit. A legacy PR keeps comment order.
const commentBodies = (
  comments: readonly GhComment[],
  revisions: ReadonlyMap<string, readonly CommentRevision[]>
): string[] => {
  const summaries = comments
    .filter((comment) => comment.body.startsWith(SUMMARY_MARKER))
    .flatMap(({body, createdAt, editedId}) => {
      const history =
        editedId === undefined ? [] : (revisions.get(editedId) ?? []);
      let lastEditedAt = createdAt;

      for (const {editedAt} of history) {
        if (editedAt > lastEditedAt) lastEditedAt = editedAt;
      }

      return [
        {body, editedAt: lastEditedAt},
        // The newest revision is the current body, listed above.
        ...history.filter((revision) => revision.body !== body),
      ];
    })
    .toSorted((a, b) => b.editedAt.localeCompare(a.editedAt));

  return (summaries.length > 0 ? summaries : comments).map(({body}) => body);
};

// Builds a tally record from a parsed gh PR and the revisions of its summary
// comments (`revisions`, keyed by comment id). A driver PR keeps every
// block's findings: every audit run leaves a revision, so a run that parked and
// a clean rerun both count. A finding raised again by a later run is not
// counted twice, because `computeTally` counts each class once per PR.
// A legacy PR merges PER AUDITOR instead: the block's `auditor` field
// (normalized to `''` for a missing/empty/non-string auditor by the parser)
// keys a Map, so a later block from the SAME auditor supersedes its own
// earlier one, while blocks from DIFFERENT auditors both survive, less the
// findings the PR body disposes of. A PR with at least one parseable block
// (even one with an empty findings array, or one a legacy PR's body empties)
// is "audited": this is the predicate `audited_pr_count` counts. Returns null
// when no comment carries a parseable block.
const recordFromGhPr = (
  pr: GhPr,
  revisions: ReadonlyMap<string, readonly CommentRevision[]>
): null | TallyPrRecord => {
  const {blocks, isLegacy} = parsePrFindings(
    commentBodies(pr.comments, revisions)
  );

  if (blocks.length === 0) return null;

  if (!isLegacy) {
    return {
      findings: driverFindings(blocks),
      pr_number: pr.number,
    };
  }

  const byAuditor = new Map<string, TallyPrRecord['findings']>();

  for (const block of blocks) byAuditor.set(block.auditor, block.findings);

  return {
    findings: [...byAuditor.values()].flatMap((findings) =>
      withoutDisposed(findings, pr.disposed)
    ),
    pr_number: pr.number,
  };
};

// The ids of the driver's edited summary comments, whose earlier bodies hold the
// findings of every run before the last.
const summaryCommentIds = (prs: readonly GhPr[]): string[] =>
  prs.flatMap((pr) =>
    pr.comments.flatMap((comment) =>
      (
        comment.editedId !== undefined &&
        comment.body.startsWith(SUMMARY_MARKER)
      ) ?
        [comment.editedId]
      : []
    )
  );

/**
 * Reads the merged-PR window via gh, then the edit history of its summary
 * comments. Returns one record per PR that carries a parseable findings block
 * (see `recordFromGhPr` for how blocks merge), alongside `ghOk`.
 * `ghOk` is `false` on any read failure of either (non-zero exit, unparseable
 * JSON, a well-formed response of the wrong shape) and on a window the paged
 * read could not finish, and `true` otherwise, including a genuinely empty
 * window. The
 * refresher never blocks: an empty `prs` list is returned in every failure
 * case.
 */
export const fetchWindowPrs = (cwd: string, now: Date): WindowPrs => {
  const window = readMergedPrWindow<{createdAt: string; number: number}>({
    cwd,
    fields: ['body', 'comments'],
    sinceIso: windowStartDate(now),
  });

  if (!window.ok) return {ghOk: false, prs: []};

  // An unfinished window is not a complete one: reading it as whole would
  // undercount every class. The stderr line is what separates this from an
  // outage, whose remedy (wait for gh) does not fix it.
  if (window.truncated) {
    structuredError({
      code: 'window_truncated',
      message: `the merged-PR window holds more than ${MERGED_PR_WINDOW_MAX_PAGES * MERGED_PR_PAGE_CEILING} PRs, more than the paged read covers; report this as a GAIA bug`,
      subcommand: 'codify-tally',
    });

    return {ghOk: false, prs: []};
  }

  const prs = window.prs.map(parseGhPr).filter((pr): pr is GhPr => pr !== null);
  const ids = summaryCommentIds(prs);
  const revisions = readCommentRevisions(cwd, ids);

  // Without the history only the last run of each PR would count, the
  // undercount this read exists to prevent, so it fails like the window.
  if (revisions === null) return {ghOk: false, prs: []};

  const records: TallyPrRecord[] = [];

  for (const pr of prs) {
    const record = recordFromGhPr(pr, revisions);

    if (record !== null) records.push(record);
  }

  return {ghOk: true, prs: records};
};
// tally-semantics:end
