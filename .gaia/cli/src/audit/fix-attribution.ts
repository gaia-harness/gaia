/**
 * Who answers for each path a fix changed: the fixer entries that list it and
 * the budgeted findings whose scope budget covers it (`fix-budget.ts`).
 */
import {escapeRegExp} from '../util/escape-regexp.js';
import {filesNamed} from './citation.js';
import {FixAbandoned} from './fix-abandoned.js';
import {findingClass} from './fix-commit.js';
import {isCompanion, MANIFEST} from './fix-companions.js';
import {isFollowThrough} from './fix-follow-through.js';
import {isGeneratedPath, isRebuiltBy} from './fix-generated.js';
import {listHead, readHead} from './fix-head.js';
import {heldRenames} from './fix-renames.js';
import type {Rename} from './fix-renames.js';
import type {FixSession} from './fix-session.js';
import {readJson} from './fix-session.js';
import {changedByBranch} from './fix-siblings.js';
import {isFixableMinor} from './minor-rubric.js';
import {callsFile, hasPath, hasWord, loadsFile} from './names-file.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, PR_BODY_FILE} from './state.js';
import {isRecord, stringOrEmpty} from './step-helpers.js';
import {isNamedInWords} from './worded-name.js';

// The files whose tests and direct callers are in `finding`'s budget. A finding
// that names no file is bounded by `fileless`, the files the pull request
// changes and the run's own fix commits changed, since a final gate fails on
// those too.
const anchorsOf = (
  finding: Finding,
  fileless: readonly string[]
): readonly string[] =>
  finding.file === '' ? fileless : [finding.trackedFile ?? finding.file];

// Read on first need and once per `attribute` call: the files the pull request
// changes, the tracked files a short spelling can stand for, every file at HEAD,
// and a file's text there.
type BudgetReads = {
  changed: () => ReadonlySet<string>;
  filesNamedBy: (cited: string) => readonly string[];
  headFiles: () => readonly string[];
  headText: (file: string) => string | undefined;
};

// Whether `text` cites `file` by line through a shorter spelling, a bare
// basename or the path's last folders (`fix-siblings.ts:188`), that no other
// tracked file shares. The spellings come from `file`, so a route name's `$` or
// brackets are read whole, and most citations cost no git call.
const citesByLine = (
  {filesNamedBy}: BudgetReads,
  text: string,
  file: string
): boolean => {
  const segments = file.split('/');

  return segments.slice(1).some((_segment, index) => {
    const cited = segments.slice(index + 1).join('/');
    // A leading `./`, `.../` or `…/` only abbreviates the folders before it.
    const citation = new RegExp(
      String.raw`(?<![\w$+./@~-])(?:(?:\.|\.{3}|…)/)?${escapeRegExp(cited)}:\d`
    );

    if (!citation.test(text)) return false;

    const files = filesNamedBy(cited);

    return files.length === 1 && files[0] === file;
  });
};

// A finding may cite a file by its absolute path under either checkout; the
// worktree root goes first, since it sits inside the main one.
const isNamedBy = (
  context: FlowContext,
  finding: Finding,
  {file, reads}: {file: string; reads: BudgetReads}
): boolean =>
  [finding.summary, finding.failureScenario, finding.direction ?? ''].some(
    (text) => {
      const relative = text
        .replaceAll(`${context.root}/`, '')
        .replaceAll(`${context.mainRoot}/`, '');

      return hasPath(relative, file) || citesByLine(reads, relative, file);
    }
  );

/**
 * `listed`, or the fix abandoned for `reason` when git could not give it:
 * taking a failed listing for an empty one would park the fix and ask a person
 * to accept a git failure.
 */
export const listedOrAbandon = <T>(
  listed: T | undefined,
  reason: string
): T => {
  if (listed === undefined) {
    throw new FixAbandoned(`fix budget: ${reason}`, reason);
  }

  return listed;
};

const budgetReads = (context: FlowContext): BudgetReads => {
  let changed: ReadonlySet<string> | undefined;
  let headFiles: readonly string[] | undefined;
  const named = new Map<string, readonly string[]>();
  const texts = new Map<string, string | undefined>();

  return {
    changed: () => {
      changed ??= new Set(
        listedOrAbandon(
          changedByBranch(context),
          'git could not list what the pull request changed'
        )
      );

      return changed;
    },
    filesNamedBy: (cited) => {
      const files =
        named.get(cited) ??
        listedOrAbandon(
          filesNamed(context, cited),
          'git could not list the files a citation names'
        );

      named.set(cited, files);

      return files;
    },
    headFiles: () => {
      headFiles ??= listHead(context);

      return headFiles;
    },
    headText: (file) => {
      if (!texts.has(file)) texts.set(file, readHead(context, file));

      return texts.get(file);
    },
  };
};

/** Whether `file` is inside `finding`'s budget, with the renames its entry made. */
const isInBudget = (
  context: FlowContext,
  finding: Finding,
  {
    anchors,
    file,
    generated,
    listed,
    reads,
    renames,
  }: {
    anchors: readonly string[];
    file: string;
    generated: readonly string[];
    listed: ReadonlyMap<string, readonly string[]>;
    reads: BudgetReads;
    renames: readonly Rename[];
  }
): boolean => {
  if (file === finding.file || file === finding.trackedFile) return true;

  if (isNamedBy(context, finding, {file, reads})) return true;

  const before = reads.headText(file);

  // A file the fix created, one the pull request deleted among them, is in
  // budget only when the finding names it by path.
  if (before === undefined) return false;

  if (file === MANIFEST || generated.includes(file)) return false;

  if (anchors.includes(file) || reads.changed().has(file)) return true;

  // `generated` is empty outside the maintainer repository, and a worded name
  // admits no generated file in any.
  if (
    isNamedInWords(finding, file, reads.headFiles) &&
    !isGeneratedPath(context, file)
  ) {
    return true;
  }

  const own = finding.trackedFile ?? finding.file;

  if (own !== '') {
    const ownText = reads.headText(own);

    if (
      ownText !== undefined &&
      loadsFile(ownText, {importer: own, readText: reads.headText}, file)
    ) {
      return true;
    }
  }

  return (
    anchors.some((anchor) =>
      callsFile(before, {importer: file, readText: reads.headText}, anchor)
    ) ||
    renames.some(({from}) => hasWord(before, from)) ||
    isFollowThrough(context, file, {anchors, listed, text: before})
  );
};

/**
 * Whether `finding` has a scope budget. A CI finding's `file` is a check's name
 * and a held-out security test's is the reverted test, so neither says where its
 * repair belongs: no budget. A Minor has one only when a fix takes it. Read
 * once, as the fix opens (`FixSession.budgeted`): a test the fix writes can mark
 * its own Minor as security.
 */
export const hasBudget = (
  context: Pick<FlowContext, 'isUnacceptedAuthored' | 'loop' | 'state'>,
  finding: Finding
): boolean =>
  (isCriticalOrMajor(finding) || isFixableMinor(context, finding)) &&
  finding.file !== PR_BODY_FILE &&
  finding.source !== 'ci' &&
  !finding.source.startsWith('security-test-');

const entryRenames = (entry: Record<string, unknown>): Rename[] =>
  (Array.isArray(entry.renamed) ? entry.renamed : [])
    .filter(isRecord)
    .map((rename) => ({
      from: stringOrEmpty(rename.from),
      to: stringOrEmpty(rename.to),
    }));

// The fixer's entries by finding class: the paths each changed and the
// renames it declared. Read raw, since the shared reader drops `renamed`.
const readEntries = (
  session: FixSession
): Map<string, {changed: string[]; renames: Rename[]}> => {
  const raw = readJson(session, session.resultFile);
  const results =
    isRecord(raw) && Array.isArray(raw.results) ? raw.results : [];

  return new Map(
    results.filter(isRecord).map((entry) => [
      stringOrEmpty(entry.finding_class),
      {
        changed: (Array.isArray(entry.changed_paths) ?
          entry.changed_paths
        : []
        ).filter((file): file is string => typeof file === 'string'),
        renames: entryRenames(entry),
      },
    ])
  );
};

/**
 * Whether `file` serves the whole round rather than one finding: a security
 * writer's test, bounded by the writer's own checks, or a release companion.
 */
export const isRoundShared = (session: FixSession, file: string): boolean =>
  session.writers.has(file) || isCompanion(session.context, file);

/** Who answers for each changed path: the entries that list it, the budgets that cover it. */
export type Attribution = {
  /** The targets that have a scope budget. */
  budgeted: readonly Finding[];
  /** The targets whose fixer entry lists `file`. */
  claimedBy: (file: string) => Finding[];
  /** The budgeted targets whose budget covers `file`. */
  coveredBy: (file: string) => Finding[];
  /**
   * The changed paths that are CLI bundles the pre-commit hook rebuilds: each
   * answers to the source it is rebuilt from (`isRebuiltBy`), so only a finding
   * on it or naming it holds it in budget.
   */
  generated: readonly string[];
  // A finding that names no file keeps the pull request's files, its stand-ins.
  /** Whether `finding`'s budget covers `file` apart from the pull request having changed it. */
  isCoveredApart: (finding: Finding, file: string) => boolean;
  /** Whether `finding` names `file`, by path or by a `file:line` citation. */
  isNamed: (finding: Finding, file: string) => boolean;
};

/** One path past the budget and the findings it is charged to. */
export type Overrun = {file: string; findings: Finding[]; isUnclaimed: boolean};

export const attribute = (
  session: FixSession,
  targets: readonly Finding[],
  {
    fileless,
    generated,
  }: {fileless: readonly string[]; generated: readonly string[]}
): Attribution => {
  const {context, listedFiles: listed = new Map<string, string[]>()} = session;
  const budgeted = targets.filter((finding) => session.budgeted.has(finding));
  const entries = readEntries(session);
  const reads = budgetReads(context);
  const renamesOf = new Map(
    budgeted.map((finding) => [
      finding,
      heldRenames(
        context,
        anchorsOf(finding, fileless),
        entries.get(findingClass(finding))?.renames ?? []
      ),
    ])
  );

  // Answered once per path: the follow-through check lists and reads the tree at
  // HEAD, and a drop asks again for every path on each pass.
  const memo = (
    answer: (file: string) => Finding[]
  ): ((file: string) => Finding[]) => {
    const answers = new Map<string, Finding[]>();

    return (file) => {
      const known = answers.get(file) ?? answer(file);

      answers.set(file, known);

      return known;
    };
  };

  const covers =
    (covering: BudgetReads) =>
    (finding: Finding, file: string): boolean =>
      isInBudget(context, finding, {
        anchors: anchorsOf(finding, fileless),
        file,
        generated,
        listed,
        reads: covering,
        renames: renamesOf.get(finding) ?? [],
      });

  return {
    budgeted,
    claimedBy: memo((file) =>
      targets.filter(
        (finding) =>
          entries.get(findingClass(finding))?.changed.includes(file) === true
      )
    ),
    coveredBy: memo((file) =>
      budgeted.filter((finding) => covers(reads)(finding, file))
    ),
    generated,
    isCoveredApart: covers({...reads, changed: () => new Set()}),
    isNamed: (finding, file) => isNamedBy(context, finding, {file, reads}),
  };
};

export const overruns = (
  session: FixSession,
  targets: readonly Finding[],
  {attribution, paths}: {attribution: Attribution; paths: readonly string[]}
): Overrun[] => {
  const {budgeted, generated} = attribution;

  if (budgeted.length === 0) return [];

  const unbudgeted = targets.filter(
    (finding) => !session.budgeted.has(finding)
  );
  const changed = paths.filter((file) => !isRoundShared(session, file));
  const found: Overrun[] = [];

  const check = (file: string): void => {
    const claimers = attribution.claimedBy(file);
    const claimants = claimers.filter((finding) =>
      session.budgeted.has(finding)
    );
    // A held-out test's repair is in code its finding never names, so its
    // entry's claim is what puts the path in budget, whatever a budgeted entry
    // also lists.
    const isUnbudgetedOwn = unbudgeted.some(
      (finding) =>
        claimers.includes(finding) ||
        file === finding.file ||
        file === finding.trackedFile ||
        attribution.isNamed(finding, file)
    );

    // Any budgeted finding's budget covers the path, whichever entry lists it.
    if (!isUnbudgetedOwn && attribution.coveredBy(file).length === 0) {
      // A path nobody claims cannot be named for one finding among several,
      // budgeted or not, but each is marked, so an accept of the park settles
      // it on a later head.
      found.push({
        file,
        findings: claimants.length > 0 ? claimants : [...budgeted],
        isUnclaimed: claimants.length === 0 && targets.length > 1,
      });
    }
  };
  const sources = changed.filter((file) => !generated.includes(file));

  for (const file of sources) check(file);

  const inBudget = sources.filter(
    (source) => !found.some((overrun) => overrun.file === source)
  );

  for (const file of generated.filter(
    (other) => !isRebuiltBy(other, inBudget)
  )) {
    check(file);
  }

  return found;
};
