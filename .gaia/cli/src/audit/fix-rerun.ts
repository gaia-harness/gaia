/**
 * Which findings a fix round takes again after it was abandoned.
 */
import type {FixAbandoned} from './fix-abandoned.js';
import type {FixSession} from './fix-session.js';
import type {Finding} from './state.js';
import {isCriticalOrMajor} from './state.js';

/** Whether what an abandoned fix changed parks the run, since only a person may decide it. A fix opened on authored Minors alone (`isMinorsOnly`) never parks on it. */
export const isParkedByGuard = (
  {isMinorsOnly}: Pick<FixSession, 'isMinorsOnly'>,
  {guard}: FixAbandoned
): boolean =>
  !isMinorsOnly &&
  (guard?.kind === 'approved-wording' || guard?.kind === 'unoffered-machinery');

export type Rerun = {reason: RerunReason; targets: readonly Finding[]};

/** What a rerun leaves out: the findings past their scope budget, the ones an `undone-fix` guard names, or everything below Major. */
export type RerunReason = 'over-budget' | 'without-minors' | 'without-undone';

// A target charged only with a path no finding claims is not known to have
// overrun, so it is taken again.
const withoutOverrun = (
  {guard}: FixAbandoned,
  targets: readonly Finding[]
): {hasOverrun: boolean; left: Finding[]} => {
  const {findingIds = [], unclaimedIds = []} =
    guard?.kind === 'fix-budget' ? guard : {};
  const isOver = ({id, outcome}: Finding): boolean =>
    outcome === 'scope-exceeded' ||
    (findingIds.includes(id) && !unclaimedIds.includes(id));

  return {
    hasOverrun: targets.some(isOver),
    left: targets.filter(
      (finding) => finding.outcome === 'open' && !isOver(finding)
    ),
  };
};

/**
 * The next attempt at a round that `error` abandoned, each reason once a round
 * (`used`): first without the findings whose fix is known to have overrun, the
 * ones a drop already left `scope-exceeded` or the ones the budget's own
 * refusal proves; then without the findings an `undone-fix` guard names, whatever
 * the others' severity; then with its Criticals and Majors alone, so nothing
 * smaller costs them their fix, again less the named ones and those a repair
 * undid (`undoneIds`) unless no other is left. Undefined
 * when none would leave anything new to try. What only a person may decide
 * (`isParkedByGuard`) takes the last alone: it parks when a Critical's or
 * Major's own fix does it again.
 */
export const nextRerun = (
  session: Pick<FixSession, 'isMinorsOnly' | 'undoneIds'>,
  error: FixAbandoned,
  {targets, used}: {targets: readonly Finding[]; used: ReadonlySet<RerunReason>}
): Rerun | undefined => {
  const {hasOverrun, left} = withoutOverrun(error, targets);

  if (
    hasOverrun &&
    left.length > 0 &&
    !used.has('over-budget') &&
    !isParkedByGuard(session, error)
  ) {
    return {reason: 'over-budget', targets: left};
  }

  const undone =
    error.guard?.kind === 'undone-fix' ? error.guard.findingIds : [];
  const others = left.filter(({id}) => !undone.includes(id));
  const spared = others.filter(({id}) => session.undoneIds?.has(id) !== true);

  if (undone.length > 0 && others.length > 0 && !used.has('without-undone')) {
    return {
      reason: 'without-undone',
      targets: spared.length > 0 ? spared : others,
    };
  }

  const major = (spared.some(isCriticalOrMajor) ? spared : left).filter(
    isCriticalOrMajor
  );
  // Leaving out a smaller or an undone finding gives the last resort something
  // new to try; leaving out only one past its budget does not.
  const isNewAttempt = targets.some(
    (target) =>
      !major.includes(target) &&
      (!isCriticalOrMajor(target) ||
        undone.includes(target.id) ||
        session.undoneIds?.has(target.id) === true)
  );

  return major.length > 0 && !used.has('without-minors') && isNewAttempt ?
      {reason: 'without-minors', targets: major}
    : undefined;
};
