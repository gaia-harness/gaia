/** The default audit's parks on a required check that is still red. */
import {AuditStop} from './audit-stop.js';
import {MAXIMUM_CI_FIXES} from './ci-verdict.js';
import {parkOnFixBreaks, parkOnStanding} from './leftover-settle.js';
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

// Parks on a standing finding that is not from CI, which no fix takes once the
// reviews are spent, before a CI fix is paid for.
const parkBeforeCiFix = (
  context: FlowContext,
  failures: readonly Finding[]
): void => {
  const [first] = failures;

  if (first === undefined) return;

  const findings = context.state.findings.filter(({source}) => source !== 'ci');

  try {
    parkOnStanding({...context, state: {...context.state, findings}});
  } catch (error) {
    if (!(error instanceof AuditStop)) throw error;

    context.state.isEveryStageRun = true;

    throw new AuditStop(
      error.verdict,
      `${error.message}; CI red: ${first.summary}`,
      error.stopping
    );
  }
};

/**
 * The parks of a head whose reviews are spent, each naming the red check: on a
 * break of the audit's own fix, then on any other standing finding when a CI
 * fix would follow.
 */
export const parkOnSpentReviews = (
  context: FlowContext,
  failures: readonly Finding[],
  isCiSkipped: boolean
): void => {
  // A skipped wait read nothing, so an open CI finding is what is known red.
  const red =
    failures[0] ?? (isCiSkipped ? openCiFindings(context)[0] : undefined);

  parkOnFixBreaks(context, {
    ...(red === undefined ? {} : {also: `CI red: ${red.summary}`}),
    isEveryStageRun: true,
  });
  parkBeforeCiFix(context, failures);
};

/** What a CI fix takes: a new failure brings a finding a review reopened. */
export const ciTargetsOf = (
  context: FlowContext,
  failures: readonly Finding[]
): readonly Finding[] =>
  failures.length === 0 ?
    failures
  : [...new Set([...openCiFindings(context), ...failures])];

/** Parks on a red check once `MAXIMUM_CI_FIXES` is spent, naming a break left beside it too. */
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
