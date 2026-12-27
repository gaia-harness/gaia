/** The count of security findings a cut-short park withheld, carried through the stages its accepts start. */
import {settlingAccepts} from './accept-settle.js';
import {parkedWithheldDeferred} from './parked-minors.js';
import {comparableFile, statedProblem} from './run-security.js';
import {
  isStandingSecurity,
  problemKey,
  readWithheldProblems,
} from './security-record.js';
import type {AuditState, Finding, FlowContext} from './state.js';

// Whether an accepted finding may be `raised`: the park never counted that one.
// Compared more loosely than `problemKey`, since a match keeps the count.
const mayBeAccepted = (state: AuditState, raised: Finding): boolean =>
  settlingAccepts(state).some(
    ({finding}) =>
      comparableFile(finding.file) === comparableFile(raised.file) &&
      statedProblem(finding.summary) === statedProblem(raised.summary)
  );

// The `problemKey` of each security finding in `raised` this run fixed or counts
// as its own, less any that `mayBeAccepted`.
const problemsRaised = (
  {state}: FlowContext,
  raised: readonly Finding[]
): ReadonlySet<string | undefined> =>
  new Set(
    raised
      .filter(
        (finding) =>
          finding.isSecurity &&
          (finding.outcome === 'fixed' || isStandingSecurity(finding)) &&
          !mayBeAccepted(state, finding)
      )
      .map(problemKey)
  );

/**
 * Runs the stages a cut-short park owes with the park's count of withheld
 * security findings in the state, then takes off one for each file and stated
 * problem those stages raised again, which this run counts as its own. It takes
 * off only what the park recorded its count to cover. One worded another way
 * matches none, and one raised twice takes off one: a public count too high
 * beats one too low.
 */
export const carryWithheldDeferred = async (
  context: FlowContext,
  runStages: () => Promise<void>
): Promise<void> => {
  const {preAuditHead, state} = context;
  const carried = new Set(state.findings);
  const count = parkedWithheldDeferred(context);
  const covered = readWithheldProblems(context, preAuditHead);

  state.withheldDeferred = count;
  state.withheldProblems = covered;

  try {
    await runStages();
  } finally {
    const raised = problemsRaised(
      context,
      state.findings.filter((finding) => !carried.has(finding))
    );
    const left = covered.filter(
      (key, index) => !raised.has(key) || covered.indexOf(key) !== index
    );
    const remaining = count - (covered.length - left.length);

    state.withheldProblems = left;

    if (remaining > 0) {
      state.withheldDeferred = remaining;
    } else {
      delete state.withheldDeferred;
    }
  }
};
