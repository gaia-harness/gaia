/**
 * What a fix may change. A Minor is recorded, not fixed. A Critical or Major
 * entry may change only its finding's file, the files that already named that
 * file (its tests and direct callers), a file its finding names, a file swept
 * for a name the entry renamed, and the release companions. CHANGELOG.md
 * changes only inside `## [Unreleased]`.
 */
import path from 'node:path';
import {publicName} from './challenge.js';
import {FixAbandoned} from './fix-abandoned.js';
import {findingClass, protectedPathStatus} from './fix-commit.js';
import type {FixSession} from './fix-session.js';
import {
  declaredPaths,
  readJson,
  readResult,
  trackedChanges,
} from './fix-session.js';
import {readPrompt} from './model.js';
import {hasPath, hasWord, namesFile} from './names-file.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, PR_BODY_FILE, PROSE_SOURCE} from './state.js';
import {git, isRecord, showAt, stringOrEmpty} from './step-helpers.js';

const CHANGELOG = 'CHANGELOG.md';

/** The reason prefix of a cannot_fix whose repair needs more than its scope budget (`.gaia/audit/prompts/fixer.md`). */
const SCOPE_REASON_PREFIX = 'scope:';

// Text a fix may make false and must then correct: the changelog entry and the
// release manifest's ship answer for a file the fix adds.
const COMPANIONS: readonly string[] = [CHANGELOG, '.gaia/manifest.json'];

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

type Rename = {from: string; to: string};

// Each rename the entry declared that really happened in the finding's file.
const heldRenames = (
  context: FlowContext,
  finding: Finding,
  renames: readonly Rename[]
): Rename[] => {
  if (renames.length === 0) return [];

  const before = showAt(context, 'HEAD', finding.file) ?? '';
  const after =
    context.effects.readFile(path.join(context.root, finding.file)) ?? '';

  return renames.filter(
    ({from, to}) =>
      from !== '' &&
      to !== '' &&
      hasWord(before, from) &&
      !hasWord(after, from) &&
      hasWord(after, to)
  );
};

const isNamedBy = (finding: Finding, file: string): boolean =>
  [finding.summary, finding.failureScenario, finding.direction ?? ''].some(
    (text) => hasPath(text, file)
  );

/** Whether `file` is inside `finding`'s budget, with the renames its entry made. */
const isInBudget = (
  context: FlowContext,
  finding: Finding,
  {file, renames}: {file: string; renames: readonly Rename[]}
): boolean => {
  if (file === finding.file || file === finding.trackedFile) return true;

  if (isNamedBy(finding, file)) return true;

  const before = showAt(context, 'HEAD', file);

  // A file the fix created is in budget only when the finding names it.
  if (before === undefined) return false;

  return (
    namesFile(before, file, finding.trackedFile ?? finding.file) ||
    renames.some(({from}) => hasWord(before, from))
  );
};

// A CI finding's `file` is a check's name and a held-out security test's is the
// reverted test, so neither says where its repair belongs: no budget.
const hasBudget = (finding: Finding): boolean =>
  isCriticalOrMajor(finding) &&
  finding.file !== '' &&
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

/** One path past the budget and the findings it is charged to. */
type Overrun = {file: string; findings: Finding[]};

const overruns = (
  session: FixSession,
  targets: readonly Finding[],
  paths: readonly string[]
): Overrun[] => {
  const {context, writers} = session;
  const budgeted = targets.filter(hasBudget);

  if (budgeted.length === 0) return [];

  const unbudgeted = targets.filter((finding) => !hasBudget(finding));
  const entries = readEntries(session);
  const renamesOf = new Map(
    budgeted.map((finding) => [
      finding,
      heldRenames(
        context,
        finding,
        entries.get(findingClass(finding))?.renames ?? []
      ),
    ])
  );
  // The writer's test files are bounded by its own checks.
  const changed = paths.filter(
    (file) => !writers.has(file) && !COMPANIONS.includes(file)
  );
  const found: Overrun[] = [];

  for (const file of changed) {
    const claimants = budgeted.filter((finding) =>
      entries.get(findingClass(finding))?.changed.includes(file)
    );
    const isUnbudgetedOwn =
      claimants.length === 0 &&
      unbudgeted.some(
        (finding) =>
          file === finding.file ||
          file === finding.trackedFile ||
          isNamedBy(finding, file)
      );
    // A path no budgeted entry claims is charged to every budgeted finding.
    const owners = claimants.length > 0 ? claimants : budgeted;

    if (
      !isUnbudgetedOwn &&
      !owners.some((finding) =>
        isInBudget(context, finding, {
          file,
          renames: renamesOf.get(finding) ?? [],
        })
      )
    ) {
      found.push({file, findings: owners});
    }
  }

  return found;
};

// The Critical and Major targets the fixer returned `cannot_fix` as wider than
// their budget. An unattended protected path takes its own handling instead.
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
          isCriticalOrMajor(finding) &&
          entry.disposition === 'cannot_fix' &&
          entry.reason.trimStart().startsWith(SCOPE_REASON_PREFIX) &&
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

/**
 * Abandons the fix when a Critical or Major entry changed a path outside its
 * budget, or was returned as needing more than it, so nothing is committed;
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

  const found = overruns(session, targets, [
    ...new Set([
      ...declaredPaths(session),
      ...(isAboutToCommit ? trackedChanges(session.context) : []),
    ]),
  ]);
  const [first] = found;

  if (first === undefined) return;

  const findings = [...new Set(found.flatMap((overrun) => overrun.findings))];
  const [named] = first.findings;
  // Any security target hides the path: the fixer may list a file it touched
  // for that repair under another finding's entry.
  const where =
    targets.some((finding) => finding.isSecurity) ?
      ' (recorded locally)'
    : ` changed ${first.file}`;

  throw new FixAbandoned(
    `fix budget: ${found.map(({file}) => file).join(', ')}`,
    `a fix went past its scope budget: ${named === undefined ? 'a finding' : publicName(named)}${where}, outside its file, tests and direct callers`,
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

  if (listed.exitCode !== 0) return '';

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

// The 1-based line span of `## [Unreleased]` in `text`, heading included.
const unreleasedSpan = (
  text: string
): undefined | {first: number; last: number} => {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.startsWith('## [Unreleased]'));

  if (start === -1) return undefined;

  const next = lines.findIndex(
    (line, index) => index > start && line.startsWith('## [')
  );

  return {first: start + 1, last: next === -1 ? lines.length : next};
};

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/;

/**
 * Abandons the fix when it changed CHANGELOG.md outside `## [Unreleased]`:
 * the fixer may correct the entry its own change made false, never a
 * released section.
 */
export const changelogScopeCheck = (
  context: FlowContext
): FixAbandoned | undefined => {
  if (!trackedChanges(context).includes(CHANGELOG)) return undefined;

  const span = unreleasedSpan(showAt(context, 'HEAD', CHANGELOG) ?? '');
  const diff = git(context, 'diff', '-U0', 'HEAD', '--', CHANGELOG);

  // A failed diff lists no hunk, which would read as nothing outside.
  if (diff.exitCode !== 0) {
    return new FixAbandoned(
      `changelog: the diff failed: ${diff.stderr.trim().slice(-300)}`,
      'the fix to CHANGELOG.md could not be checked'
    );
  }

  const isInside = diff.stdout.split('\n').every((line) => {
    const hunk = HUNK.exec(line);

    if (hunk === null) return true;

    const start = Number(hunk[1]);
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);

    if (span === undefined) return false;

    // A pure insertion lands after line `start`, so right under the heading
    // is inside; a change must leave the heading itself alone.
    return count === 0 ?
        start >= span.first && start <= span.last
      : start > span.first && start + count - 1 <= span.last;
  });

  return isInside ? undefined : (
      new FixAbandoned(
        'changelog: an edit outside ## [Unreleased]',
        'a fix edited CHANGELOG.md outside its Unreleased section'
      )
    );
};
