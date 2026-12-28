/**
 * What a fix may change: the mechanical form of the scope the coding guidelines
 * give a change (`## 2. Surgical Changes` in
 * `.claude/rules/coding-guidelines.md`), less its judgment call on older
 * defects, with the pull request as the change.
 * What it adds to the guideline: a Minor from outside the
 * prose check that no fix takes (`isFixableMinor`) is recorded, not fixed, and so is a sibling left alone
 * (`unchangedSiblings`), even inside a budget. A Critical or Major entry, or an authored
 * Minor's, may change only its finding's file, the files that already named
 * that file (its tests and direct callers), the modules, stylesheets and JSON
 * files that file imports, the libraries it sources, the audit prompts it
 * loads, the files the pull request changes other than the release manifest
 * and, in the maintainer repository, a generated file, a file its finding names
 * or cites by `file:line`, a file its reviewer lists for its fix
 * (`fix-files.ts`; the manifest or a generated one in no repository), a file
 * swept for a shared name the entry renamed,
 * its follow-through (`fix-follow-through.ts`), the release companions
 * (`fix-companions.ts`) and, in the maintainer repository, a
 * `linguist-generated` file when the fix changes an in-budget input it rebuilds
 * from (`isRebuiltBy` in `fix-generated.ts`). A finding that names no file (a
 * final-gate repair among them) takes the pull request's changed files and
 * those the run's committed fixes changed in place of one, though the same two
 * exceptions stay out of its budget. A file made by splitting one the fix took
 * past a length limit (`fix-split.ts`) spends no budget. A path in any
 * budgeted finding's budget is in the fix's budget, whichever entry lists it.
 */
import path from 'node:path';
import {publicName} from './challenge.js';
import {FixAbandoned} from './fix-abandoned.js';
import {
  attribute,
  isRoundShared,
  listedOrAbandon,
  overruns,
} from './fix-attribution.js';
import type {Attribution, Overrun} from './fix-attribution.js';
import {protectedPathStatus} from './fix-commit.js';
import {findingClass} from './fix-entry.js';
import {generatedPaths} from './fix-generated.js';
import type {FixSession} from './fix-session.js';
import {
  declaredPaths,
  didSecurityWork,
  listTrackedChanges,
  readResult,
} from './fix-session.js';
import {
  changedByBranch,
  changedByFixes,
  editedSiblings,
} from './fix-siblings.js';
import {readPrompt} from './model.js';
import {findingFile, runSecuritySet} from './run-security.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, PROSE_SOURCE} from './state.js';
import {listUntrackedPaths} from './tree-check.js';

/** The reason prefix, in any case, of a cannot_fix whose repair needs more than its scope budget (`.gaia/audit/prompts/fixer.md`). */
const SCOPE_REASON = /^\s*scope\s*:/i;

/**
 * Records every open Minor in `findings` for a person instead of fixing it.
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
        'a Minor: recorded, since no fix in this run takes it'
      );
    }
  }
};

// The budgeted targets the fixer returned `cannot_fix` as wider than their
// budget. An unattended protected path takes its own handling instead.
const tooWide = (
  session: FixSession,
  targets: readonly Finding[]
): {finding: Finding; reason: string}[] => {
  const {budgeted, context} = session;

  return (readResult(session)?.entries ?? []).flatMap((entry) => {
    const finding = targets.find(
      (candidate) => findingClass(candidate) === entry.findingClass
    );

    return (
        finding !== undefined &&
          budgeted.has(finding) &&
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

/** A fix past its budget: the whole-round abandon, and who answers for each path. */
export type BudgetOverrun = Attribution & {
  error: FixAbandoned;
  overruns: readonly Overrun[];
  /** Every path the check charged. */
  paths: readonly string[];
  /** The targets returned `cannot_fix` as wider than their budget, with the fixer's reason. */
  tooWide: readonly {finding: Finding; reason: string}[];
};

/** Records on each too-wide finding the fixer's reason, once its fix is settled. */
export const noteTooWide = (wide: BudgetOverrun['tooWide']): void => {
  for (const {finding, reason} of wide) {
    finding.notes.push(`cannot_fix: ${reason.slice(0, 400)}`);
  }
};

// The findings `found` proves to have overrun: each claims a path past the
// budget, or is the round's only target.
const claimants = (found: readonly Overrun[]): Set<Finding> =>
  new Set(
    found
      .filter((overrun) => !overrun.isUnclaimed)
      .flatMap((overrun) => overrun.findings)
  );

// Every finding known to have overrun is in the guard, those with an edit past
// their budget beside the too-wide ones, so that no rerun takes one again.
const tooWideError = (
  wide: readonly {finding: Finding; reason: string}[],
  found: readonly Overrun[] = []
): FixAbandoned =>
  new FixAbandoned(
    `fix budget: ${wide.map(({finding}) => finding.id).join(', ')} cannot_fix`,
    `a fix needs more than its scope budget: ${wide[0] === undefined ? '' : publicName(wide[0].finding)}`,
    {
      findingIds: [
        ...new Set([...wide.map(({finding}) => finding), ...claimants(found)]),
      ].map((finding) => finding.id),
      kind: 'fix-budget',
    }
  );

/**
 * Whether what is published leaves out that this fix changed `file`. Any
 * security target withholds it: the fixer may list a file it touched for that
 * repair under another finding's entry. So does a security finding the run
 * holds on that file, though this fix does not target it.
 */
export const isPathWithheld = (
  session: FixSession,
  targets: readonly Finding[],
  file: string
): boolean => {
  const security = runSecuritySet(session.context.state.findings);

  return (
    didSecurityWork(session) ||
    targets.some((finding) => finding.isSecurity) ||
    security.isEveryFile ||
    security.files.has(findingFile({file}))
  );
};

const overrunError = (
  session: FixSession,
  {
    first,
    found,
    targets,
  }: {first: Overrun; found: readonly Overrun[]; targets: readonly Finding[]}
): FixAbandoned => {
  const findings = [...new Set(found.flatMap((overrun) => overrun.findings))];
  const claimed = claimants(found);
  const named = first.isUnclaimed ? undefined : first.findings[0];
  const isPathHidden = isPathWithheld(session, targets, first.file);
  const where = isPathHidden ? ' (recorded locally)' : ` changed ${first.file}`;

  return new FixAbandoned(
    `fix budget: ${found.map(({file}) => file).join(', ')}`,
    named === undefined ?
      `a fix went past its scope budget: no finding claims the change to ${isPathHidden ? 'a path recorded locally' : first.file}`
    : `a fix went past its scope budget: ${publicName(named)}${where}`,
    {
      findingIds: findings.map((finding) => finding.id),
      kind: 'fix-budget',
      unclaimedIds: findings
        .filter((finding) => !claimed.has(finding))
        .map((finding) => finding.id),
    }
  );
};

// The files that stand in for the file of a finding that names none.
const filelessAnchors = (
  {budgeted, context}: FixSession,
  targets: readonly Finding[],
  generated: readonly string[]
): string[] => {
  if (
    !targets.some((finding) => budgeted.has(finding) && finding.file === '')
  ) {
    return [];
  }

  const reason =
    "git could not list what the pull request or the run's fixes changed";

  return [
    ...listedOrAbandon(changedByBranch(context), reason),
    ...listedOrAbandon(changedByFixes(context), reason),
  ].filter((file) => !generated.includes(file));
};

const assess = (
  session: FixSession,
  targets: readonly Finding[],
  {
    isAboutToCommit,
    wide,
  }: {isAboutToCommit: boolean; wide: BudgetOverrun['tooWide']}
): BudgetOverrun | undefined => {
  const {context, split} = session;
  // Without both listings, an out-of-budget edit would commit unchecked.
  const reason = 'git could not list what the fix changed';
  const tracked = listedOrAbandon(listTrackedChanges(context), reason);
  const untracked = listedOrAbandon(listUntrackedPaths(context), reason);
  // A declared path the tree no longer differs on (an edit the fixer undid)
  // changes nothing, so it spends no budget.
  const differing = new Set([...tracked, ...untracked]);
  const paths = [
    ...new Set([
      ...declaredPaths(session).filter((file) => differing.has(file)),
      ...(isAboutToCommit ? tracked : []),
    ]),
  ].filter((file) => split?.created.has(file) !== true);
  const generated =
    context.isMaintainerRepo ?
      listedOrAbandon(
        generatedPaths(
          context,
          paths.filter((file) => !isRoundShared(session, file))
        ),
        'git could not read which changed files are generated'
      )
    : [];
  const attribution = attribute(session, targets, {
    fileless: filelessAnchors(session, targets, generated),
    generated,
  });
  const found = overruns(session, targets, {attribution, paths});
  const [first] = found;

  if (first === undefined && wide.length === 0) {
    refuseEditedSiblings(session, targets, paths);

    return undefined;
  }

  return {
    ...attribution,
    error:
      // A fixer's own cannot_fix is named first, as before any overrun.
      wide.length > 0 || first === undefined ?
        tooWideError(wide, found)
      : overrunError(session, {first, found, targets}),
    overruns: found,
    paths,
    tooWide: wide,
  };
};

/**
 * Reads the fix against its targets' budgets: undefined when it is within
 * them, else the overrun with the abandon `checkFixBudget` throws. Throws
 * itself when git cannot read what the budgets rest on, or the fix edited a
 * sibling in code the pull request did not change. `isAboutToCommit` also
 * counts every tracked change: the security writer and a gate repair's autofix
 * edit files no one declared, and the commit holds them.
 */
export const assessFixBudget = (
  session: FixSession,
  targets: readonly Finding[],
  {isAboutToCommit = false}: {isAboutToCommit?: boolean} = {}
): BudgetOverrun | undefined => {
  const wide = tooWide(session, targets);

  try {
    return assess(session, targets, {isAboutToCommit, wide});
  } catch (error) {
    // A git failure is no scope park: a person must not be asked to accept it.
    // A fixer's own cannot_fix needs no git read, so it still parks, noted here
    // since no caller gets an overrun to note.
    if (!(error instanceof FixAbandoned) || wide.length === 0) throw error;

    noteTooWide(wide);

    throw tooWideError(wide);
  }
};

/**
 * Abandons the fix when `assessFixBudget` finds it past its budget, so
 * nothing is committed; `settleAbandonedFix` decides whether the run parks on
 * it. A security finding's path stays out of the shown
 * reason.
 */
export const checkFixBudget = (
  session: FixSession,
  targets: readonly Finding[],
  options: {isAboutToCommit?: boolean} = {}
): void => {
  const overrun = assessFixBudget(session, targets, options);

  if (overrun === undefined) return;

  noteTooWide(overrun.tooWide);

  throw overrun.error;
};

// Found by prefix, since a release-excluded prompt's name stays out of the
// shipped bundle.
export const MAINTAINER_PREFIX = 'maintainer-fixer-';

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
