/**
 * What an abandoned fix leaves on the record once its tree is reset, and the
 * park when only a person can go on.
 */
import {AuditStop} from './audit-stop.js';
import {discardHeldOut} from './discarded-test.js';
import type {FixAbandoned, FixGuardFailure} from './fix-abandoned.js';
import {isPathWithheld} from './fix-budget.js';
import {applyCannotFix} from './fix-commit.js';
import {findingClass} from './fix-entry.js';
import {askAboutApprovedWording} from './fix-guards.js';
import {isParkedByGuard} from './fix-rerun.js';
import type {Rerun, RerunReason} from './fix-rerun.js';
import {readResult} from './fix-session.js';
import type {FixSession} from './fix-session.js';
import {parkOnScopeExceeded} from './leftover-settle.js';
import {isFixableMinor} from './minor-rubric.js';
import {recordPreexisting} from './preexisting-settle.js';
import type {Finding, FixRecord} from './state.js';
import {isCriticalOrMajor, logEvent} from './state.js';

// A finding's repair touched a file when it cites it or the fixer's own entry
// says it changed it.
const askedFindings = (
  session: FixSession,
  targets: readonly Finding[],
  {files, lines}: {files: readonly string[]; lines: readonly string[]}
): Finding[] => {
  const entries = readResult(session)?.entries ?? [];

  return askAboutApprovedWording(targets, lines, (finding) =>
    [
      finding.file,
      ...(entries.find((entry) => entry.findingClass === findingClass(finding))
        ?.changedPaths ?? []),
    ].some((file) => files.includes(file))
  );
};

const unofferedReason = (
  session: FixSession,
  targets: readonly Finding[],
  publicDetail: string
): string =>
  `a fix would change a path no specialist audit was offered for${
    isPathWithheld(session, targets, publicDetail) ?
      ' (recorded locally)'
    : `: ${publicDetail}`
  }`.slice(0, 300);

// Outside the full loop, `authoredOpenMinors` and `sharedAbandonMinors` say when a
// Minor is retried.
const unclaimedNote = (
  {context}: FixSession,
  {round}: Pick<FixRecord, 'round'>
): string =>
  `fix ${round} changed a path no finding claims${context.loop === undefined ? '' : ': left open to retry'}`;

const rerunText = {
  'over-budget': 'the fix past its scope budget',
  'without-minors': 'its smaller findings',
  'without-undone': 'the fix that failed a check',
} satisfies Record<RerunReason, string>;

// The ones the guard names, and the ones an earlier repair of this attempt undid.
const undoneFindingIds = (
  {undoneIds = new Set<string>()}: FixSession,
  {guard}: FixAbandoned
): string[] => [
  ...new Set([
    ...undoneIds,
    ...(guard?.kind === 'undone-fix' ? guard.findingIds : []),
  ]),
];

const noteOfRerun = (
  undone: readonly string[],
  targets: readonly Finding[],
  rerun?: Rerun
): string => {
  if (rerun === undefined) return '';

  // With no smaller finding, the last resort left out only the undone one.
  const reason =
    rerun.reason === 'without-minors' && targets.every(isCriticalOrMajor) ?
      'without-undone'
    : rerun.reason;
  const isUndoneLeftOut =
    reason !== 'without-undone' &&
    undone.length > 0 &&
    !rerun.targets.some(({id}) => undone.includes(id));
  const alsoLeftOut =
    isUndoneLeftOut ? ` and ${rerunText['without-undone']}` : '';

  return `, and the round ran again without ${rerunText[reason]}${alsoLeftOut}`;
};

type Abandoned = {
  error: FixAbandoned;
  record: FixRecord;
  /** The round's next attempt, when it runs again. */
  rerun?: Rerun;
  targets: readonly Finding[];
};

const markOverrun = (
  session: FixSession,
  guard: Extract<FixGuardFailure, {kind: 'fix-budget'}>,
  {record, rerun, targets}: Omit<Abandoned, 'error'>
): void => {
  const {context, isMinorsOnly} = session;
  const {findingIds: ids, unclaimedIds = []} = guard;

  for (const finding of targets.filter((target) => ids.includes(target.id))) {
    // A path no finding claims says nothing about whose fix overran, so a
    // finding charged only with such paths stays open rather than count as past
    // its own budget, when the round runs again or it is an authored Minor. A
    // rerun takes it at once. With none, the full loop retries the Minor in a
    // later fix round, or parks on it with none to follow; any other flow
    // records it, unless `authoredOpenMinors` or `sharedAbandonMinors` takes it
    // again.
    if (
      unclaimedIds.includes(finding.id) &&
      (rerun !== undefined || isMinorsOnly || isFixableMinor(context, finding))
    ) {
      finding.notes.push(unclaimedNote(session, record));
    } else {
      finding.outcome = 'scope-exceeded';
    }
  }
};

// No rerun takes these again, so each is settled here, as after an undo that
// stood. A weak test's fix that the verifier refused still says `fixed`.
const settleLeftOut = (
  session: FixSession,
  findings: readonly Finding[],
  shownReason: string
): void => {
  const entries = readResult(session)?.entries ?? [];

  for (const finding of findings) {
    const entry = entries.find(
      ({disposition, findingClass: name}) =>
        name === findingClass(finding) && disposition === 'cannot_fix'
    );

    applyCannotFix(
      session.context,
      finding,
      entry ?? {protectedPath: '', reason: shownReason}
    );
  }
};

// Parks on the targets past their scope budgets that the merge base is not
// proven to have. The shown reason can name one the proof just took out.
const parkPastBudget = async (
  {context}: FixSession,
  targets: readonly Finding[],
  shownReason: string
): Promise<void> => {
  const exceeded = targets.filter(
    (finding) => finding.outcome === 'scope-exceeded'
  );
  const parked = await recordPreexisting(context, exceeded);

  parkOnScopeExceeded(
    parked,
    parked.length === exceeded.length ? shownReason : undefined
  );
};

/**
 * Records `error` against the fix's `targets`. A fix that changed approved
 * wording, went past a Critical or Major finding's scope budget, or changed a
 * path no specialist audit was offered for, parks here: only a person may
 * decide any of them, so no flow goes on past it, except past the budget of a
 * security finding the merge base is proven to have already. Outside the full loop a fix
 * of authored Minors alone parks on none of these: its reset left the tree as
 * it was, and each Minor is recorded. A round that is about to run again parks
 * on nothing yet.
 */
export const settleAbandonedFix = async (
  session: FixSession,
  {error, record, rerun, targets}: Abandoned
): Promise<void> => {
  const {context} = session;
  const isRerunning = rerun !== undefined;
  // A rerun without the smaller findings shows whose fix it was, so no one is
  // asked before it.
  const isParked = !isRerunning && isParkedByGuard(session, error);

  // The raw output can name a diverted security finding's files, so it stays
  // in the local event below.
  record.outcome = `not committed: ${error.shownReason}`;

  const asked =
    !isRerunning && error.guard?.kind === 'approved-wording' ?
      askedFindings(session, targets, {
        files: error.lostFrom,
        lines: error.guard.lines,
      })
    : [];

  const undone = undoneFindingIds(session, error);
  const rerunNote = noteOfRerun(undone, targets, rerun);

  discardHeldOut(session, targets);
  context.state.tests.push(
    `Fix round ${record.round} was abandoned (${error.shownReason}); none of its fixes was committed${rerunNote}.`
  );

  for (const finding of targets.filter(
    (candidate) => candidate.outcome === 'open'
  )) {
    // The judge reads notes and publishes its ruling, so the raw output stays
    // in the local event below.
    finding.notes.push(`fix ${record.round} failed: ${error.shownReason}`);
  }

  settleLeftOut(
    session,
    targets.filter(
      (target) =>
        undone.includes(target.id) && rerun?.targets.includes(target) !== true
    ),
    error.shownReason
  );

  logEvent(context, {
    kind: 'fix-abandoned',
    round: record.round,
    why: error.message,
  });

  if (isParked && error.guard?.kind === 'approved-wording') {
    throw new AuditStop(
      'parked',
      'a fix would change maintainer-approved wording',
      asked
    );
  }

  if (error.guard?.kind === 'fix-budget') {
    markOverrun(session, error.guard, {record, rerun, targets});

    // The rerun may still fix the others; the leftover park holds the ones
    // that overran.
    if (isRerunning) return;

    await parkPastBudget(session, targets, error.shownReason);
  }

  if (isParked && error.guard?.kind === 'unoffered-machinery') {
    throw new AuditStop(
      'parked',
      unofferedReason(session, targets, error.guard.publicDetail)
    );
  }
};
