/**
 * What a fix may change. A Minor is recorded, not fixed. A Critical or Major
 * entry may change only its finding's file, the files that already named that
 * file (its tests and direct callers), a file its finding names, a file swept
 * for a shared name the entry renamed, its follow-through
 * (`fix-follow-through.ts`), the release companions (`fix-companions.ts`)
 * and, in the maintainer repository, a `linguist-generated` file when the fix
 * changes an in-budget path in the `src/` folder beside it. A finding that
 * names no file (a final-gate repair among them) takes the pull request's
 * changed files and those the run's committed fixes changed in place of one.
 * A path in any budgeted finding's budget is in the fix's budget, whichever
 * entry lists it.
 */
import path from 'node:path';
import {publicName} from './challenge.js';
import {FixAbandoned} from './fix-abandoned.js';
import {findingClass, protectedPathStatus} from './fix-commit.js';
import {isCompanion, MANIFEST} from './fix-companions.js';
import {isFollowThrough} from './fix-follow-through.js';
import {readHead} from './fix-head.js';
import {heldRenames} from './fix-renames.js';
import type {Rename} from './fix-renames.js';
import type {FixSession} from './fix-session.js';
import {
  declaredPaths,
  listTrackedChanges,
  listUntrackedPaths,
  readJson,
  readResult,
} from './fix-session.js';
import {
  changedByBranch,
  changedByFixes,
  editedSiblings,
} from './fix-siblings.js';
import {readPrompt} from './model.js';
import {hasPath, hasWord, namesFile} from './names-file.js';
import {findingFile, runSecuritySet} from './run-security.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, PR_BODY_FILE, PROSE_SOURCE} from './state.js';
import {git, isRecord, stringOrEmpty} from './step-helpers.js';

/** The reason prefix, in any case, of a cannot_fix whose repair needs more than its scope budget (`.gaia/audit/prompts/fixer.md`). */
const SCOPE_REASON = /^\s*scope\s*:/i;

/**
 * Records every open Minor in `findings` for the lane instead of fixing it.
 * Prose findings are the exception: they are Minor by construction and the
 * prose check bounds their fixes itself.
 */
export const recordMinors = (findings: readonly Finding[]): void => {
  for (const finding of findings) {
    if (
      finding.outcome === 'open' &&
      !isCriticalOrMajor(finding) &&
      finding.source !== PROSE_SOURCE
    ) {
      finding.outcome = 'recorded';
      finding.notes.push(
        'a Minor: recorded for the lane, not fixed in the run'
      );
    }
  }
};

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

// A CI finding's `file` is a check's name and a held-out security test's is the
// reverted test, so neither says where its repair belongs: no budget.
const hasBudget = (finding: Finding): boolean =>
  isCriticalOrMajor(finding) &&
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

// The values `git check-attr` prints for an attribute that is not set:
// `linguist-generated=true` prints `true`, so a set value is any other.
const NOT_SET = new Set(['false', 'unset', 'unspecified']);

// A failed lookup lists none, so a generated file must pass the ordinary
// budget, which fails toward a park.
const generatedPaths = (
  context: FlowContext,
  paths: readonly string[]
): string[] => {
  if (paths.length === 0) return [];

  const looked = git(
    context,
    'check-attr',
    '-z',
    'linguist-generated',
    '--',
    ...paths
  );

  if (looked.exitCode !== 0) return [];

  const fields = looked.stdout.split('\0');

  return paths.filter((file) =>
    fields.some(
      (field, index) =>
        index % 3 === 0 &&
        field === file &&
        !NOT_SET.has(fields[index + 2] ?? 'unspecified')
    )
  );
};

/** One path past the budget and the findings it is charged to. */
type Overrun = {file: string; findings: Finding[]; isUnclaimed: boolean};

const overruns = (
  session: FixSession,
  targets: readonly Finding[],
  {fileless, paths}: {fileless: readonly string[]; paths: readonly string[]}
): Overrun[] => {
  const {
    context,
    listedFiles: listed = new Map<string, string[]>(),
    writers,
  } = session;
  const budgeted = targets.filter(hasBudget);

  if (budgeted.length === 0) return [];

  const unbudgeted = targets.filter((finding) => !hasBudget(finding));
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
  // The writer's test files are bounded by its own checks.
  const changed = paths.filter(
    (file) => !writers.has(file) && !isCompanion(context, file)
  );
  const found: Overrun[] = [];

  const check = (file: string): void => {
    const isClaimedBy = (finding: Finding): boolean =>
      entries.get(findingClass(finding))?.changed.includes(file) === true;
    const claimants = budgeted.filter(isClaimedBy);
    // A held-out test's repair is in code its finding never names, so its
    // entry's claim is what puts the path in budget, whatever a budgeted entry
    // also lists.
    const isUnbudgetedOwn = unbudgeted.some(
      (finding) =>
        isClaimedBy(finding) ||
        file === finding.file ||
        file === finding.trackedFile ||
        isNamedBy(context, finding, file)
    );

    // Any budgeted finding's budget covers the path, whichever entry lists it.
    if (
      !isUnbudgetedOwn &&
      !budgeted.some((finding) =>
        isInBudget(context, finding, {
          anchors: anchorsOf(finding, fileless),
          file,
          listed,
          renames: renamesOf.get(finding) ?? [],
        })
      )
    ) {
      // A path nobody claims cannot be named for one finding among several, but
      // each is marked, so an accept of the park settles it on a later head.
      found.push({
        file,
        findings: claimants.length > 0 ? claimants : budgeted,
        isUnclaimed: claimants.length === 0 && budgeted.length > 1,
      });
    }
  };
  // In the maintainer repository `.gitattributes` marks the CLI bundles the
  // pre-commit hook rebuilds `linguist-generated`.
  const generated =
    context.isMaintainerRepo ? generatedPaths(context, changed) : [];
  const sources = changed.filter((file) => !generated.includes(file));

  for (const file of sources) check(file);

  const isBuiltByFix = (file: string): boolean =>
    sources.some(
      (source) =>
        source.startsWith(`${path.posix.dirname(file)}/src/`) &&
        !found.some((overrun) => overrun.file === source)
    );

  for (const file of generated.filter((other) => !isBuiltByFix(other))) {
    check(file);
  }

  return found;
};

// The budgeted targets the fixer returned `cannot_fix` as wider than their
// budget. An unattended protected path takes its own handling instead.
const tooWide = (
  session: FixSession,
  targets: readonly Finding[]
): {finding: Finding; reason: string}[] => {
  const {context} = session;

  return (readResult(session)?.entries ?? []).flatMap((entry) => {
    const finding = targets.find(
      (candidate) => findingClass(candidate) === entry.findingClass
    );

    return (
        finding !== undefined &&
          hasBudget(finding) &&
          entry.disposition === 'cannot_fix' &&
          SCOPE_REASON.test(entry.reason) &&
          !(
            context.isUnattendedAutonomy &&
            entry.protectedPath !== '' &&
            protectedPathStatus(context, entry.protectedPath) !==
              'not-protected'
          )
      ) ?
        [{finding, reason: entry.reason}]
      : [];
  });
};

// A sibling in code the pull request did not change is left for follow-up,
// whatever budget covers its file.
const refuseEditedSiblings = (
  session: FixSession,
  targets: readonly Finding[],
  paths: readonly string[]
): void => {
  const edited = editedSiblings(session, targets, paths);

  if (edited === undefined) {
    const reason = 'git could not list what the pull request changed';

    throw new FixAbandoned(`fix budget: ${reason}`, reason);
  }

  if (edited.length > 0) {
    throw new FixAbandoned(
      `fix budget: edited a sibling: ${edited.join(', ')}`,
      'a fix edited a sibling in code the pull request did not change'
    );
  }
};

/**
 * Abandons the fix when it changed a path outside every budgeted finding's
 * budget, a Critical or Major entry was returned as needing more than its
 * budget, or it edited a sibling in code the pull request did not change, so
 * nothing is committed;
 * `settleAbandonedFix` parks on it. A security finding's path stays out of the
 * shown reason. `isAboutToCommit` also counts every tracked change: the
 * security writer and a gate repair's autofix edit files no one declared, and
 * the commit holds them.
 */
export const checkFixBudget = (
  session: FixSession,
  targets: readonly Finding[],
  {isAboutToCommit = false}: {isAboutToCommit?: boolean} = {}
): void => {
  const wide = tooWide(session, targets);
  const [widest] = wide;

  if (widest !== undefined) {
    for (const {finding, reason} of wide) {
      finding.notes.push(`cannot_fix: ${reason.slice(0, 400)}`);
    }

    throw new FixAbandoned(
      `fix budget: ${wide.map(({finding}) => finding.id).join(', ')} cannot_fix`,
      `a fix needs more than its scope budget: ${publicName(widest.finding)}`,
      {findingIds: wide.map(({finding}) => finding.id), kind: 'fix-budget'}
    );
  }

  // A declared path the tree no longer differs on (an edit the fixer undid)
  // changes nothing, so it spends no budget.
  const tracked = listTrackedChanges(session.context);
  const untracked = listUntrackedPaths(session.context);

  // Without both listings, an out-of-budget edit would commit unchecked.
  if (tracked === undefined || untracked === undefined) {
    const reason = 'git could not list what the fix changed';

    throw new FixAbandoned(`fix budget: ${reason}`, reason);
  }

  // Listed once, so no later git failure can quietly shrink a budget. A git
  // failure is no scope park: a person must not be asked to accept it.
  let fileless: string[] = [];

  if (targets.some((finding) => hasBudget(finding) && finding.file === '')) {
    const byBranch = changedByBranch(session.context);
    const byFixes = changedByFixes(session.context);

    if (byBranch === undefined || byFixes === undefined) {
      const reason =
        "git could not list what the pull request or the run's fixes changed";

      throw new FixAbandoned(`fix budget: ${reason}`, reason);
    }

    fileless = [...byBranch, ...byFixes];
  }

  const differing = new Set([...tracked, ...untracked]);
  const paths = [
    ...new Set([
      ...declaredPaths(session).filter((file) => differing.has(file)),
      ...(isAboutToCommit ? tracked : []),
    ]),
  ];
  const found = overruns(session, targets, {fileless, paths});
  const [first] = found;

  if (first === undefined) {
    refuseEditedSiblings(session, targets, paths);

    return;
  }

  const findings = [...new Set(found.flatMap((overrun) => overrun.findings))];
  const named = first.isUnclaimed ? undefined : first.findings[0];
  // Any security target hides the path: the fixer may list a file it touched
  // for that repair under another finding's entry. So does a security finding
  // the run holds on that file, though this fix does not target it.
  const security = runSecuritySet(session.context.state.findings);
  const isPathHidden =
    targets.some((finding) => finding.isSecurity) ||
    security.isEveryFile ||
    security.files.has(findingFile({file: first.file}));
  const where = isPathHidden ? ' (recorded locally)' : ` changed ${first.file}`;

  throw new FixAbandoned(
    `fix budget: ${found.map(({file}) => file).join(', ')}`,
    named === undefined ?
      `a fix went past its scope budget: no finding claims the change to ${isPathHidden ? 'a path recorded locally' : first.file}`
    : `a fix went past its scope budget: ${publicName(named)}${where}, outside its file, tests and direct callers`,
    {findingIds: findings.map((finding) => finding.id), kind: 'fix-budget'}
  );
};

// Found by prefix, since a release-excluded prompt's name stays out of the
// shipped bundle.
const MAINTAINER_PREFIX = 'maintainer-fixer-';

/**
 * The fixer's maintainer-only instructions, appended in the maintainer repo
 * only; empty when the merge base holds none.
 */
export const maintainerFixerPrompts = (context: FlowContext): string => {
  if (!context.isMaintainerRepo) return '';

  const listed = context.effects.run('ls', [
    '-1',
    path.join(context.machineryRoot, '.gaia/audit/prompts'),
  ]);

  // Going on without the instructions would drop them with nothing to show it.
  if (listed.exitCode !== 0) {
    throw new FixAbandoned(
      `fixer prompts: ${listed.stderr.trim().slice(-300)}`,
      "the fixer's maintainer instructions could not be listed"
    );
  }

  return listed.stdout
    .split('\n')
    .filter(
      (name) => name.startsWith(MAINTAINER_PREFIX) && name.endsWith('.md')
    )
    .map(
      (name) =>
        `\n${readPrompt(context, name.slice(0, -'.md'.length), {ROOT: context.root})}`
    )
    .join('');
};
