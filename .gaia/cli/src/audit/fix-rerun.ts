/** Which findings a fix round takes again after one finding's fix went past its scope budget. */
import type {FixAbandoned} from './fix-abandoned.js';
import type {Finding} from './state.js';

/**
 * The still open `targets` of a round that `error` abandoned, less those whose
 * fix is known to have overrun. Empty when a rerun would not help: another
 * failure abandoned the round, no finding is known to have overrun, or nothing
 * else is left to fix. A target charged only with a path no finding claims is
 * not known to have overrun, so it is taken again.
 */
export const rerunTargets = (
  {guard}: FixAbandoned,
  targets: readonly Finding[]
): Finding[] => {
  if (guard?.kind !== 'fix-budget') return [];

  const {findingIds, unclaimedIds = []} = guard;
  const overran = findingIds.filter((id) => !unclaimedIds.includes(id));

  if (overran.length === 0) return [];

  return targets.filter(
    ({id, outcome}) => outcome === 'open' && !overran.includes(id)
  );
};
