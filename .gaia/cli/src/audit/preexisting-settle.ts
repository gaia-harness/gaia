/**
 * The last question before the run parks on a security finding: whether the
 * merge base already has the behavior. One that is proven to be there is
 * recorded for a person, since parking this pull request makes nothing safer.
 */
import {settlingAccepts} from './accept-settle.js';
import {isAcceptedFinding} from './accept.js';
import {sandboxRunner} from './check-sandbox.js';
import type {CheckRunner} from './check-sandbox.js';
import {isProtectedCritical} from './leftover-settle.js';
import {provePreexisting} from './preexisting-check.js';
import {isFlagged} from './run-security.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor} from './state.js';

/**
 * Whether the run would park on `finding` only because nothing fixed it. A
 * failing security test parks for what this run's own fix did, and a
 * requirement conflict for a decision a person owes. A finding marked security
 * only for its file or its words is not one its reviewer called a security
 * problem. One whose abandoned fix discarded a failing security test keeps the
 * run from ending clean whatever is proven, and the park on that test alone
 * offers nothing to accept, so the finding stays for a park to name.
 */
const isUnfixedPark = (context: FlowContext, finding: Finding): boolean => {
  if (
    !isFlagged(finding) ||
    !isCriticalOrMajor(finding) ||
    finding.challenger === 'requirement-conflict' ||
    finding.discardedTestTargets !== undefined ||
    context.state.findings.some(({discardedTestTargets}) =>
      discardedTestTargets?.includes(finding.id)
    ) ||
    finding.source.startsWith('security-test-')
  ) {
    return false;
  }

  return (
    finding.outcome === 'open' ||
    isProtectedCritical(finding) ||
    (finding.outcome === 'scope-exceeded' &&
      !isAcceptedFinding(settlingAccepts(context.state), finding))
  );
};

/**
 * Records each of `findings` that is an unfixed security finding the merge base
 * is proven to have already, and returns the others. Call it with what the run
 * is about to park on, right before that park: each proof costs a model call.
 */
export const recordPreexisting = async (
  context: FlowContext,
  findings: readonly Finding[],
  runner: CheckRunner = sandboxRunner
): Promise<Finding[]> => {
  const others: Finding[] = [];

  for (const finding of findings) {
    const proof =
      isUnfixedPark(context, finding) ?
        // eslint-disable-next-line no-await-in-loop -- one check at a time: the sandboxed scripts are timed, and running together would slow each other
        await provePreexisting(context, finding, runner)
      : undefined;

    if (proof === undefined) {
      others.push(finding);
    } else {
      finding.outcome = 'recorded';
      finding.preexisting = proof;
    }
  }

  return others;
};
