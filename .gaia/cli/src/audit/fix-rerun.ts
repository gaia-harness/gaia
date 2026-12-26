/**
 * Which findings a fix round takes again after one finding's fix went past its
 * scope budget.
 */
import type {FixAbandoned} from './fix-abandoned.js';
import type {FixSession} from './fix-session.js';
import type {Finding} from './state.js';

/** Whether what an abandoned fix changed parks the run, since only a person may decide it. A fix opened on authored Minors alone (`isMinorsOnly`) never parks on it. */
export const isParkedByGuard = (
  {isMinorsOnly}: Pick<FixSession, 'isMinorsOnly'>,
  {guard}: FixAbandoned
): boolean =>
  !isMinorsOnly &&
  (guard?.kind === 'approved-wording' || guard?.kind === 'unoffered-machinery');

/**
 * The still open `targets` of a round that `error` abandoned, less those whose
 * fix is known to have overrun: the ones a drop already left `scope-exceeded`,
 * whatever abandoned the round after it, and the ones the budget's own refusal
 * proves. Empty when a rerun would not help: the failure parks, no finding is
 * known to have overrun, or nothing else is left to fix. A target charged only
 * with a path no finding claims is not known to have overrun, so it is taken
 * again.
 */
export const rerunTargets = (
  session: Pick<FixSession, 'isMinorsOnly'>,
  error: FixAbandoned,
  targets: readonly Finding[]
): Finding[] => {
  if (isParkedByGuard(session, error)) return [];

  const {guard} = error;
  const {findingIds = [], unclaimedIds = []} =
    guard?.kind === 'fix-budget' ? guard : {};
  const hasOverrun = ({id, outcome}: Finding): boolean =>
    outcome === 'scope-exceeded' ||
    (findingIds.includes(id) && !unclaimedIds.includes(id));

  return targets.some(hasOverrun) ?
      targets.filter(
        (finding) => finding.outcome === 'open' && !hasOverrun(finding)
      )
    : [];
};
