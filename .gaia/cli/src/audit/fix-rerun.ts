/**
 * Which findings a fix round takes again after it was abandoned.
 */
import type {FixAbandoned} from './fix-abandoned.js';
import type {FixSession} from './fix-session.js';
import type {Finding} from './state.js';
import {isCriticalOrMajor, isWeakTest} from './state.js';

/** Whether what an abandoned fix changed parks the run, since only a person may decide it. A fix opened on authored Minors alone (`isMinorsOnly`) never parks on it. */
export const isParkedByGuard = (
  {isMinorsOnly}: Pick<FixSession, 'isMinorsOnly'>,
  {guard}: FixAbandoned
): boolean =>
  !isMinorsOnly &&
  (guard?.kind === 'approved-wording' || guard?.kind === 'unoffered-machinery');

export type Rerun = {reason: RerunReason; targets: readonly Finding[]};

/** What a rerun leaves out, besides any undone fix (`nextRerun`). */
export type RerunReason =
  'over-budget' | 'without-minors' | 'without-undone' | 'without-weak-tests';

const isStrong = (finding: Finding): boolean => !isWeakTest(finding);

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

// `left` less its weak tests; empty when the round held none.
const withoutWeakTests = (
  targets: readonly Finding[],
  left: readonly Finding[]
): Finding[] => (targets.some(isWeakTest) ? left.filter(isStrong) : []);

// The Criticals and Majors, when trying them alone is new; else empty.
const withoutMinors = ({
  left,
  spared,
  targets,
  undone,
}: {
  left: readonly Finding[];
  spared: readonly Finding[];
  targets: readonly Finding[];
  undone: ReadonlySet<string>;
}): Finding[] => {
  const major = (spared.some(isCriticalOrMajor) ? spared : left).filter(
    isCriticalOrMajor
  );
  // Leaving out a smaller or an undone finding gives the last resort something
  // new to try; leaving out only one past its budget does not.
  const isNewAttempt = targets.some(
    (target) =>
      isStrong(target) &&
      !major.includes(target) &&
      (!isCriticalOrMajor(target) || undone.has(target.id))
  );

  return isNewAttempt ? major : [];
};

/**
 * The next attempt at a round that `error` abandoned, each reason once a round
 * (`used`): first without the findings whose fix is known to have overrun, the
 * ones a drop already left `scope-exceeded` or the ones the budget's own
 * refusal proves; then without the findings an `undone-fix` guard names, whatever
 * the others' severity; then without its weak tests, so none costs another
 * finding its fix; then with its Criticals and Majors alone, so nothing
 * smaller costs them theirs. None takes back a finding whose fix was undone
 * unless it has no other it may take. Undefined when none would leave anything
 * new to try, or anything but weak tests. What only a person may decide
 * (`isParkedByGuard`) skips the first: it parks when a Critical's or
 * Major's own fix does it again.
 */
export const nextRerun = (
  session: Pick<FixSession, 'isMinorsOnly' | 'undoneIds'>,
  error: FixAbandoned,
  {targets, used}: {targets: readonly Finding[]; used: ReadonlySet<RerunReason>}
): Rerun | undefined => {
  const {hasOverrun, left} = withoutOverrun(error, targets);
  const named =
    error.guard?.kind === 'undone-fix' ? error.guard.findingIds : [];
  const undone = new Set([...named, ...(session.undoneIds ?? [])]);
  const notUndone = left.filter(({id}) => !undone.has(id));
  // Weak tests start no round, so with nothing else beside them none is spared.
  const spared = notUndone.some(isStrong) ? notUndone : [];

  if (
    hasOverrun &&
    left.some(isStrong) &&
    !used.has('over-budget') &&
    !isParkedByGuard(session, error)
  ) {
    return {
      reason: 'over-budget',
      targets: spared.length > 0 ? spared : left,
    };
  }

  const others = left.filter(({id}) => !named.includes(id));

  if (
    named.length > 0 &&
    others.some(isStrong) &&
    !used.has('without-undone')
  ) {
    return {
      reason: 'without-undone',
      targets: spared.length > 0 ? spared : others,
    };
  }

  const strong = withoutWeakTests(targets, spared.length > 0 ? spared : left);

  // With only what the guard names left, a weak test is not what failed.
  if (
    strong.some(({id}) => !named.includes(id)) &&
    !used.has('without-weak-tests')
  ) {
    return {reason: 'without-weak-tests', targets: strong};
  }

  const major = withoutMinors({left, spared, targets, undone});

  return major.length > 0 && !used.has('without-minors') ?
      {reason: 'without-minors', targets: major}
    : undefined;
};
