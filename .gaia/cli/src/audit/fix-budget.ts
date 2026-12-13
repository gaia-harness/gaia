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
import {findingClass} from './fix-commit.js';
import type {FixSession} from './fix-session.js';
import {readJson, readResult, trackedChanges} from './fix-session.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, PR_BODY_FILE, PROSE_SOURCE} from './state.js';
import {git, isRecord, showAt, stringOrEmpty} from './step-helpers.js';

const CHANGELOG = 'CHANGELOG.md';

// Text a fix may make false and must then correct: the changelog entry and the
// release manifest's ship-or-withhold answers for a file the fix adds.
const COMPANIONS: readonly string[] = [
  CHANGELOG,
  '.gaia/manifest.json',
  '.gaia/release-exclude',
];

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

// The spellings that name a file from another one: its own name, the `.js`
// an ESM import of a TypeScript file uses, and a prompt's name as the driver
// reads it.
const namesOf = (file: string): string[] => {
  const base = path.basename(file);
  const extension = path.extname(base);
  const stem = base.slice(0, base.length - extension.length);

  return [
    base,
    ...(extension === '.ts' || extension === '.tsx' ? [`${stem}.js`] : []),
    ...(file.startsWith('.gaia/audit/prompts/') ? [`'${stem}'`] : []),
  ];
};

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
      before.includes(from) &&
      !after.includes(from) &&
      after.includes(to)
  );
};

const isNamedBy = (finding: Finding, file: string): boolean =>
  [finding.summary, finding.failureScenario, finding.direction ?? ''].some(
    (text) => text.includes(file) || text.includes(path.basename(file))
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
    namesOf(finding.file).some((name) => before.includes(name)) ||
    renames.some(({from}) => before.includes(from))
  );
};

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
  targets: readonly Finding[]
): Overrun[] => {
  const {context, writers} = session;
  const budgeted = targets.filter(
    (finding) =>
      isCriticalOrMajor(finding) &&
      finding.file !== '' &&
      finding.file !== PR_BODY_FILE
  );

  if (budgeted.length === 0) return [];

  // A finding with no file has no budget, so a path no entry claims may be its.
  const isEveryTargetBudgeted = budgeted.length === targets.length;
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
  // The verifier refuses any change the fixer did not declare, so its own
  // declaration is the whole of its change; the security writer's tests are
  // bounded by the writer's own checks.
  const result = readResult(session);
  const changed = [
    ...new Set([
      ...(result?.changedPaths ?? []),
      ...(result?.revertedPaths ?? []),
      ...[...entries.values()].flatMap((entry) => entry.changed),
    ]),
  ].filter((file) => !writers.has(file) && !COMPANIONS.includes(file));
  const found: Overrun[] = [];

  for (const file of changed) {
    const claimants = budgeted.filter((finding) =>
      entries.get(findingClass(finding))?.changed.includes(file)
    );
    const owners =
      claimants.length > 0 ? claimants
      : isEveryTargetBudgeted ? budgeted
      : [];

    if (
      owners.length > 0 &&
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

/**
 * Abandons the fix when a Critical or Major entry changed a path outside its
 * budget, so nothing past the budget is committed; `settleAbandonedFix` parks
 * on it. A security finding's path stays out of the shown reason.
 */
export const checkFixBudget = (
  session: FixSession,
  targets: readonly Finding[]
): void => {
  const found = overruns(session, targets);
  const [first] = found;

  if (first === undefined) return;

  const findings = [...new Set(found.flatMap((overrun) => overrun.findings))];
  const [named] = first.findings;
  const where =
    first.findings.some((finding) => finding.isSecurity) ?
      ' (recorded locally)'
    : ` changed ${first.file}`;

  throw new FixAbandoned(
    `fix budget: ${found.map(({file}) => file).join(', ')}`,
    `a fix went past its scope budget: ${named === undefined ? 'a finding' : publicName(named)}${where}, outside its file, tests and direct callers`,
    {findingIds: findings.map((finding) => finding.id), kind: 'fix-budget'}
  );
};

// Fills the fixer prompt's manifest line where no maintainer CLI exists, so
// `dropManifestLine` can find the line and drop it.
const NO_MANIFEST_COMMAND = '\u0000no-manifest-command';

/** The release-manifest CLI the fixer may run, in the maintainer repo only. */
export const manifestCommand = (
  context: Pick<FlowContext, 'isMaintainerRepo' | 'root'>
): string =>
  context.isMaintainerRepo ?
    path.join(context.root, '.gaia/cli/gaia-maintainer')
  : NO_MANIFEST_COMMAND;

/** The filled fixer prompt without its manifest line where none applies. */
export const dropManifestLine = (prompt: string): string =>
  prompt
    .split('\n')
    .filter((line) => !line.includes(NO_MANIFEST_COMMAND))
    .join('\n');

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
  const diff = git(context, 'diff', '-U0', 'HEAD', '--', CHANGELOG).stdout;
  const isInside = diff.split('\n').every((line) => {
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
