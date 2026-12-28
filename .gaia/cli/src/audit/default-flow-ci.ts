/** The default audit's parks on a required check that is still red. */
import {AuditStop} from './audit-stop.js';
import type {Finding, FlowContext} from './state.js';

export const openCiFindings = ({state}: FlowContext): Finding[] =>
  state.findings.filter(
    ({outcome, source}) => source === 'ci' && outcome === 'open'
  );

// A CI failure the fix left open skipped the wait, so name its check here.
export const parkOnOpenCi = (context: FlowContext): void => {
  const [red] = openCiFindings(context);

  if (red !== undefined) {
    throw new AuditStop('parked', `CI red: ${red.summary}`);
  }
};

export const parkOnUnfixableCi = (
  failures: readonly Finding[],
  {
    isCiFixSpent,
    isLast,
    toRepair,
  }: {isCiFixSpent: boolean; isLast: boolean; toRepair: readonly Finding[]}
): void => {
  const [first] = failures;

  if (first === undefined) return;

  if (isLast || (isCiFixSpent && toRepair.length === 0)) {
    throw new AuditStop('parked', `CI red: ${first.summary}`);
  }
};
