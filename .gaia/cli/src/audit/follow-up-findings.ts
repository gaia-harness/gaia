/** The findings a follow-up check raised before it handed the run on. */
import type {Finding, FlowContext} from './state.js';

/**
 * What a follow-up check left open, for the default audit's first fix: its own
 * review may not raise it again. A CI failure is left to that fix's own read of
 * CI. Read it before the first review, which adds findings of its own.
 */
export const openFollowUpFindings = ({
  state,
}: Pick<FlowContext, 'state'>): Finding[] =>
  state.findings.filter(
    ({outcome, source}) => outcome === 'open' && source !== 'ci'
  );
