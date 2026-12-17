/**
 * Who answers for each path a fix changed: the fixer entries that list it and
 * the budgeted findings whose scope budget covers it (`fix-budget.ts`).
 */
import {findingClass} from './fix-commit.js';
import {isCompanion, MANIFEST} from './fix-companions.js';
import {isFollowThrough} from './fix-follow-through.js';
import {isRebuiltBy} from './fix-generated.js';
import {readHead} from './fix-head.js';
import {heldRenames} from './fix-renames.js';
import type {Rename} from './fix-renames.js';
import type {FixSession} from './fix-session.js';
import {readJson} from './fix-session.js';
import {isFixableMinor} from './minor-rubric.js';
import {hasPath, hasWord, namesFile} from './names-file.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, PR_BODY_FILE} from './state.js';
import {isRecord, stringOrEmpty} from './step-helpers.js';

// The files whose tests and direct callers are in `finding`'s budget. A finding
// that names no file is bounded by `fileless`, the files the pull request
// changes and the run's own fix commits changed, since a final gate fails on
// those too.
const anchorsOf = (
  finding: Finding,
  fileless: readonly string[]
): readonly string[] =>
  finding.file === '' ? fileless : [finding.trackedFile ?? finding.file];

// A finding may cite a file by its absolute path under either checkout; the
// worktree root goes first, since it sits inside the main one.
const isNamedBy = (
  context: FlowContext,
  finding: Finding,
  file: string
): boolean =>
  [finding.summary, finding.failureScenario, finding.direction ?? ''].some(
    (text) =>
      hasPath(
        text
          .replaceAll(`${context.root}/`, '')
          .replaceAll(`${context.mainRoot}/`, ''),
        file
      )
  );

/** Whether `file` is inside `finding`'s budget, with the renames its entry made. */
const isInBudget = (
  context: FlowContext,
  finding: Finding,
  {
    anchors,
    file,
    listed,
    renames,
  }: {
    anchors: readonly string[];
    file: string;
    listed: ReadonlyMap<string, readonly string[]>;
    renames: readonly Rename[];
  }
): boolean => {
  if (file === finding.file || file === finding.trackedFile) return true;

  if (isNamedBy(context, finding, file)) return true;

  if (anchors.includes(file)) return true;

  if (file === MANIFEST) return false;

  const before = readHead(context, file);

  // A file the fix created is in budget only when the finding names it.
  if (before === undefined) return false;

  return (
    anchors.some((anchor) => namesFile(before, file, anchor)) ||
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
};

/** One path past the budget and the findings it is charged to. */
export type Overrun = {file: string; findings: Finding[]; isUnclaimed: boolean};

export const attribute = (
  session: FixSession,
  targets: readonly Finding[],
  fileless: readonly string[]
): Attribution => {
  const {context, listedFiles: listed = new Map<string, string[]>()} = session;
  const budgeted = targets.filter((finding) => session.budgeted.has(finding));
  const entries = readEntries(session);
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

  // Read once per path: a budget check reads the file's HEAD text from git,
  // and a drop asks again for every path on each pass.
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

  return {
    budgeted,
    claimedBy: memo((file) =>
      targets.filter(
        (finding) =>
          entries.get(findingClass(finding))?.changed.includes(file) === true
      )
    ),
    coveredBy: memo((file) =>
      budgeted.filter((finding) =>
        isInBudget(context, finding, {
          anchors: anchorsOf(finding, fileless),
          file,
          listed,
          renames: renamesOf.get(finding) ?? [],
        })
      )
    ),
  };
};

export const overruns = (
  session: FixSession,
  targets: readonly Finding[],
  {
    attribution,
    generated,
    paths,
  }: {
    attribution: Attribution;
    generated: readonly string[];
    paths: readonly string[];
  }
): Overrun[] => {
  const {context} = session;
  const {budgeted} = attribution;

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
        isNamedBy(context, finding, file)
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
