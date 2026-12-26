/**
 * Which findings a fix round takes again after one finding's fix went past its
 * scope budget.
 */
import type {FixAbandoned} from './fix-abandoned.js';
import type {Finding} from './state.js';

/**
 * The still open `targets` of a round that `error` abandoned, less those whose
 * fix is known to have overrun. Empty when a rerun would not help: another
 * failure abandoned the round, no finding is known to have overrun, or nothing
 * else is left to fix. A target charged only with a path no finding claims is
 * not known to have overrun, so it is taken again.
 *
 * After a gate failure the known overruns are the `targets` a drop already left
 * `scope-exceeded`: the kept fixes did not pass without theirs.
 */
export const rerunTargets = (
  {guard}: FixAbandoned,
  targets: readonly Finding[]
): Finding[] => {
  const open = targets.filter(({outcome}) => outcome === 'open');

  if (guard?.kind === 'gate-failed') {
    const isAnyDropped = targets.some(
      ({outcome}) => outcome === 'scope-exceeded'
    );

    return isAnyDropped ? open : [];
  }

  if (guard?.kind !== 'fix-budget') return [];

  const {findingIds, unclaimedIds = []} = guard;
  const overran = findingIds.filter((id) => !unclaimedIds.includes(id));

  if (overran.length === 0) return [];

  return open.filter(({id}) => !overran.includes(id));
};
