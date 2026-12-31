/**
 * The weak tests the test judge found on this pull request's changes. The run's
 * first fix round takes them beside what it was opened for, so none starts a
 * round. One that round does not fix leaves the findings again, and the last
 * worthiness pass lists it from the ledger, so none can park a run.
 */
import path from 'node:path';
import {isFixableMinor} from './minor-rubric.js';
import {addFindings} from './review.js';
import type {Finding, FlowContext} from './state.js';
import {isWeakTest, TEST_VALUE_SOURCE} from './state.js';
import type {JudgedTest} from './worthiness-route.js';

// The verifier comes from the merge base. One without this check lets a fix for
// a weak test delete it.
const canGuardWeakTests = ({effects, machineryRoot}: FlowContext): boolean =>
  effects
    .readFile(
      path.join(machineryRoot, '.gaia/scripts/audit-fix-verify-tests-lib.sh')
    )
    ?.includes('weak-test-lost') === true;

// By the stored verdict, not the route: one an earlier run listed routes
// `settled`. A verdict asked about again with no answer is outdated.
export const isWeak = ({authored, complaint, verdict}: JudgedTest): boolean =>
  authored === true && verdict === 'fix' && complaint === undefined;

/** Takes `isGone` weak tests out of the run's findings. */
export const dropWeakTests = (
  {state}: Pick<FlowContext, 'state'>,
  isGone: (finding: Finding) => boolean
): void => {
  // In place, since a step beside this one may hold the list.
  for (let index = state.findings.length - 1; index >= 0; index -= 1) {
    const finding = state.findings[index];

    if (finding !== undefined && isWeakTest(finding) && isGone(finding)) {
      state.findings.splice(index, 1);
    }
  }
};

/** Whether `finding` is the weak-test finding of that test. */
export const isWeakTestOf = (
  finding: Finding,
  {file, fullName}: Pick<JudgedTest, 'file' | 'fullName'>
): boolean =>
  isWeakTest(finding) && file === finding.file && fullName === finding.testName;

/**
 * Takes out the weak tests a fix round did not fix, but not one an earlier
 * round fixed and a review then recorded as still weak.
 */
export const dropUnfixedWeakTests = (
  context: Pick<FlowContext, 'state'>
): void => {
  dropWeakTests(
    context,
    ({outcome, recordedTag}) => outcome !== 'fixed' && recordedTag === undefined
  );
};

/**
 * The weak tests for the fix round about to start, as findings. Only the run's
 * first round gets any: a later one may have no repair left for what their fix
 * breaks. A flow with no test judge before that round takes the verdicts the
 * run's first route read from the ledger.
 */
export const weakTestTargets = (context: FlowContext): Finding[] => {
  const {findings, firstRoute, fixes, judgedTests} = context.state;
  const known: readonly JudgedTest[] = judgedTests ?? firstRoute ?? [];
  const weak = fixes.length > 0 ? [] : known.filter(isWeak);

  if (weak.length === 0 || !canGuardWeakTests(context)) return [];

  const added = addFindings(
    context,
    TEST_VALUE_SOURCE,
    weak.map(({artifact, file, firstLine = 1, fullName}) => ({
      category: 'worthiness/fix',
      failure_scenario: artifact ?? '',
      file,
      line: Math.max(firstLine, 1),
      severity: 'Minor',
      summary: `Weak test: ${fullName}`,
    }))
  );

  for (const [index, finding] of added.entries()) {
    finding.admittedAs = 'weak-test';
    finding.testName = weak[index]?.fullName;
  }

  // One a security finding covers, or a person accepted, is left as it is.
  dropWeakTests(context, (finding) => !isFixableMinor(context, finding));

  return findings.filter(isWeakTest);
};
