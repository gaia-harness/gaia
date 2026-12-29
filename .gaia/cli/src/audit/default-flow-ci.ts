/** The default audit's parks on a required check that is still red. */
import {AuditStop} from './audit-stop.js';
import {MAXIMUM_CI_FIXES} from './ci-verdict.js';
import {parkOnFixBreaks} from './leftover-settle.js';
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

/** Parks on a check still red once `ciFixes` fixes took a red check, naming a break left beside it too. */
export const parkOnUnfixableCi = (
  context: FlowContext,
  failures: readonly Finding[],
  ciFixes: number
): void => {
  const [first] = failures;

  if (first === undefined || ciFixes < MAXIMUM_CI_FIXES) return;

  const reason = `CI red: ${first.summary}`;

  parkOnFixBreaks(context, {also: reason});

  throw new AuditStop('parked', reason);
};
