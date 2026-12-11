/**
 * `gaia codify-tally` - the deterministic, TTL-bounded recurrence tally for the
 * policy-memory loop.
 *
 * Resolves the rolling 90-day merged-PR window via `gh`, extracts the findings
 * each PR's comments carry (every revision of the audit driver's summary
 * comment, or a legacy block on a PR merged before it), counts distinct PRs
 * per `finding_class` at any severity, drops classes a promoted rule already
 * covers or a decline
 * (committed store or legacy ledger) suppresses, and prints the candidate
 * list, the classes a decline suppresses (`team_declined`) and the classless
 * `unclassified` recurrence signal as JSON to stdout. The
 * statusline refresher composes a nudge reason from `triggers` (or from
 * counts when no review snapshot exists); `/gaia-codify` re-runs this
 * to get the live list.
 *
 * No LLM, no drafting, no writes other than the one-time state-directory move
 * `resolveCodifyRoot` may do. The window read and the comment-history read are
 * the only network access, and they are non-fatal: a gh failure or a window
 * the paged read cannot finish yields an empty candidate list and
 * `gh_ok: false` rather than aborting the refresher.
 *
 * `audited_pr_count` and `class_inventory` give a review snapshot the full
 * denominator and vocabulary it needs; `triggers` names what changed against
 * the last completed review's snapshot (`.gaia/local/codify/reviewed.json`),
 * evaluated by `evaluateTriggers` (`triggers.ts`).
 */
import path from 'node:path';
import {EXIT_CODES} from '../exit.js';
import {KEY_PATTERN, parseKey} from '../residue/key.js';
import {
  SUMMARY_MARKER,
  TRUSTED_AUTHOR_ASSOCIATIONS,
} from '../residue/leftovers.js';
import {readProjectFindingClassesChecked} from '../schemas/finding-class.js';
import {readReviewSnapshot} from '../schemas/review-snapshot.js';
import {structuredError} from '../stderr.js';
import {
  MERGED_PR_PAGE_CEILING,
  MERGED_PR_WINDOW_MAX_PAGES,
  readMergedPrWindow,
} from '../util/merged-pr-window.js';
import {resolveRepoRoot} from '../util/repo-root.js';
import {readCommentRevisions} from './comment-history.js';
import {computeTally} from './compute-tally.js';
import type {TallyPrRecord, TallyResult} from './compute-tally.js';
import {coveredClassesFromRules} from './covered-classes.js';
import {loadDeclineSources} from './decline-suppression.js';
import type {DeclineSources} from './decline-suppression.js';
import {TALLY_SCHEMA_VERSION} from './material-rise.js';
import {parsePrFindings} from './parse-findings-block.js';
import {resolveCodifyRoot} from './state-dir.js';
import {evaluateTriggers} from './triggers.js';
import type {CodifyTrigger} from './triggers.js';
import {WINDOW_DAYS} from './window.js';

const HELP_TEXT = `Usage: gaia codify-tally

  Tallies recurring Code Audit Team findings across the rolling 90-day
  merged-PR window and prints the candidate list as JSON. A class is a
  candidate when it recurs across >= 3 distinct PRs at any severity, no
  promoted rule covers it, and no decline suppresses it (a committed
  decline or a legacy machine-local one). A classless (unclassified) finding recurring the same way surfaces separately
  as the \`unclassified\` field instead of a candidate.

  Also emits audited_pr_count (the window's audited-PR denominator),
  class_inventory (every uncovered, unsuppressed counted class,
  below-threshold included), team_declined (the at-threshold classes a
  decline suppresses, same shape as candidates), unclassified_window_count (the classless
  count below its signal threshold), tally_schema_version, and, against
  the last completed review's snapshot, snapshot_present /
  snapshot_reviewed_at / triggers.

  Network failures are non-fatal: gh errors yield an empty candidate list
  and gh_ok: false. A window the paged read cannot finish does the same,
  with a window_truncated error on stderr, since reading part of it as the
  whole would undercount every class.
`;

const HELP_TOKENS = new Set(['--help', '-h', 'help']);

/** The emitted tally JSON: the pure result plus the window-read fields. */
type EmittedTally = TallyResult & {
  gh_ok: boolean;
  snapshot_present: boolean;
  snapshot_reviewed_at: null | string;
  tally_schema_version: number;
  triggers: CodifyTrigger[];
};

type RunOptions = {
  cwd?: string;
  declines?: Pick<DeclineSources, 'check'>;
  now?: () => Date;
};

/**
 * The decline sources for one repository root, loaded once, or `null` when the
 * root cannot be resolved so the caller can fail closed. Load reports go to
 * stderr as structured errors.
 */
const openDeclineSources = (
  cwd: string,
  now: Date
): null | Pick<DeclineSources, 'check'> => {
  let repoRoot: string;

  try {
    repoRoot = resolveRepoRoot(cwd);
  } catch {
    return null;
  }

  const sources = loadDeclineSources({now, repoRoot, windowDays: WINDOW_DAYS});

  for (const report of sources.reports) {
    structuredError({...report, subcommand: 'codify-tally'});
  }

  return sources;
};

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
type GhComment = {body: string; editedId?: string};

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
const ACCEPTED_HEADING = '## Accepted residuals (recorded, not fixed)';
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
        trimmed === WAIVED_HEADING || trimmed === ACCEPTED_HEADING ?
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
  const {authorAssociation, body, id, includesCreatedEdit} = comment as Record<
    string,
    unknown
  >;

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

  return typeof id === 'string' && includesCreatedEdit === true ?
      {body, editedId: id}
    : {body};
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

// Builds a tally record from a parsed gh PR and the earlier bodies of its
// summary comments (`revisions`, keyed by comment id). A driver PR keeps every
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
  revisions: ReadonlyMap<string, readonly string[]>
): null | TallyPrRecord => {
  const {blocks, isLegacy} = parsePrFindings(
    pr.comments.flatMap((comment) => [
      comment.body,
      // The newest revision is the current body, already read above.
      ...(comment.editedId === undefined ?
        []
      : (revisions.get(comment.editedId) ?? []).filter(
          (revision) => revision !== comment.body
        )),
    ])
  );

  if (blocks.length === 0) return null;

  if (!isLegacy) {
    return {
      findings: blocks.flatMap((block) => block.findings),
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
const fetchWindowPrs = (cwd: string, now: Date): WindowPrs => {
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

export const run = (
  argv: readonly string[],
  options: RunOptions = {}
): number => {
  const [firstArgument] = argv;

  if (firstArgument !== undefined && HELP_TOKENS.has(firstArgument)) {
    process.stdout.write(HELP_TEXT);

    return EXIT_CODES.OK;
  }

  const cwd = options.cwd ?? process.cwd();

  try {
    resolveCodifyRoot(cwd);
  } catch {
    // Not inside a repository: the reads below already degrade on their own.
  }

  // One clock read serves the window start and the decline lapse.
  const now = (options.now ?? (() => new Date()))();
  const declines = options.declines ?? openDeclineSources(cwd, now);

  const {ghOk, prs} = fetchWindowPrs(cwd, now);
  const covered = coveredClassesFromRules(path.join(cwd, '.claude', 'rules'));
  const {vocabulary} = readProjectFindingClassesChecked(cwd);

  const tallyResult = computeTally({
    coveredClass: (findingClass) => covered.has(findingClass),
    prs,
    // Fail closed: an unresolvable root keeps a class suppressed, so a
    // missing store never silently re-surfaces a decline.
    suppressedClass: (findingClass, currentPrCount, currentAuditedPrCount) => {
      if (declines === null) return true;

      return (
        declines.check(findingClass, currentPrCount, currentAuditedPrCount)
          .status === 'suppressed'
      );
    },
    vocabulary,
    windowDays: WINDOW_DAYS,
  });

  // Read the review snapshot unconditionally (not gated on `ghOk`), so a
  // malformed snapshot is always reported. A malformed snapshot reads as
  // absent for trigger purposes: trusting a corrupt file's counts would risk
  // a wrong comparison, and a missing one already falls back to the
  // count-based nudge text the statusline refresher composes when no
  // snapshot exists.
  const snapshotResult = readReviewSnapshot(cwd);

  if (snapshotResult.status === 'malformed') {
    structuredError({
      code: 'malformed_snapshot',
      message: snapshotResult.error,
      subcommand: 'codify-tally',
    });
  }

  const snapshot =
    snapshotResult.status === 'ok' ? snapshotResult.snapshot : null;

  // Triggers only evaluate against a real snapshot read on a successful
  // window read: a failed `gh` read yields an empty, non-authoritative
  // `prs`/`candidates`, so comparing it to the snapshot would report a false
  // "everything vanished" rather than staying silent until the window reads
  // again.
  const triggers: CodifyTrigger[] =
    ghOk && snapshot !== null ?
      evaluateTriggers({
        live: {
          auditedPrCount: tallyResult.audited_pr_count,
          candidates: tallyResult.candidates,
          tallySchemaVersion: TALLY_SCHEMA_VERSION,
          unclassified:
            tallyResult.unclassified === null ?
              null
            : {distinct_pr_count: tallyResult.unclassified.distinct_pr_count},
        },
        snapshot,
      })
    : [];

  // Emit `gh_ok` at the I/O boundary so a gh outage is distinguishable from an
  // all-clear. It stays off the pure `TallyResult`: the tally core cannot know
  // whether the window read succeeded. The read is non-fatal, so run() still
  // exits 0 in every case.
  const emitted: EmittedTally = {
    ...tallyResult,
    gh_ok: ghOk,
    snapshot_present: snapshot !== null,
    snapshot_reviewed_at: snapshot?.reviewed_at ?? null,
    tally_schema_version: TALLY_SCHEMA_VERSION,
    triggers,
  };

  process.stdout.write(`${JSON.stringify(emitted)}\n`);

  return EXIT_CODES.OK;
};
