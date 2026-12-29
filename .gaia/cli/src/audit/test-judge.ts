/**
 * The test judge beside the first review: a weak test the pull request wrote
 * joins that review's findings as a Minor, so the one fix round tightens it.
 * Every other verdict waits in the ledger for the last pass (`worthiness-pass.ts`),
 * which records it. A judge that gives no verdict costs the review nothing: its
 * tests stay unjudged, never kept.
 */
import path from 'node:path';
import {AuditStop} from './audit-stop.js';
import {weakTestSummary} from './comment-format.js';
import {addFindings} from './review.js';
import {reviewCallSteps} from './run-review.js';
import {fulfilledOrThrow} from './side-by-side.js';
import type {Finding, FlowContext} from './state.js';
import {TEST_VALUE_SOURCE} from './state.js';
import {callFiles} from './step-helpers.js';
import {snapshotTree} from './tree-check.js';
import {
  evaluate,
  EVALUATOR_CHANGED_TREE,
  evaluatorFiles,
  keepJudgedTests,
  recordVerdicts,
  routeFirst,
  routeOnce,
  testOf,
} from './worthiness.js';
import type {Evaluated, RouteElement} from './worthiness.js';

const STEP = 'test-judge';

export const isEvaluatorTreeChange = (failure: unknown): boolean =>
  failure instanceof AuditStop && failure.message === EVALUATOR_CHANGED_TREE;

// The verifier comes from the merge base. One without this check lets a fix
// for a weak test delete it, so such a branch raises none and the last pass
// records the verdict.
const canGuardWeakTests = ({effects, machineryRoot}: FlowContext): boolean =>
  effects
    .readFile(
      path.join(machineryRoot, '.gaia/scripts/audit-fix-verify-tests-lib.sh')
    )
    ?.includes('weak-test-lost') === true;

const weakTestFindings = (
  context: FlowContext,
  elements: readonly RouteElement[]
): Finding[] => {
  // The step routes `fix` only to a test the pull request wrote.
  const weak = elements.filter(({route}) => route === 'fix');

  if (weak.length === 0 || !canGuardWeakTests(context)) return [];

  const added = addFindings(
    context,
    TEST_VALUE_SOURCE,
    weak.map(({artifact, file, firstLine, fullName}) => ({
      category: 'worthiness/fix',
      failure_scenario: artifact ?? '',
      file,
      line: Math.max(firstLine, 1),
      severity: 'Minor',
      summary: weakTestSummary(fullName),
    }))
  );

  for (const [index, finding] of added.entries()) {
    finding.admittedAs = 'weak-test';
    finding.testName = weak[index]?.fullName;
  }

  return added;
};

const recordJudgment = (
  context: FlowContext,
  routed: readonly RouteElement[],
  asked: Evaluated | undefined
): Finding[] => {
  const recordExit = asked === undefined ? 0 : recordVerdicts(context, asked);
  const stored = asked === undefined ? routed : routeOnce(context);

  if (stored === undefined) return [];

  // With no new verdict the ledger still answers with the outdated one, so the
  // test stays to be judged, and the last pass asks once more.
  const unanswered = new Map(
    routed
      .filter(({complaint}) => recordExit !== 0 && complaint !== undefined)
      .map((element) => [testOf(element), element])
  );
  const elements = stored.map(
    (element) => unanswered.get(testOf(element)) ?? element
  );

  keepJudgedTests(
    context,
    elements,
    new Set(routed.filter(({route}) => route === 'evaluate').map(testOf))
  );

  return weakTestFindings(context, elements);
};

/**
 * Runs `review` with the test judge beside it, and records what the judge found
 * once both have ended. `review` gets the context its calls need to run beside
 * the judge. A run judges once, so a default audit that escalated does not ask
 * again.
 */
export const reviewWithTestJudge = async <Answer>(
  context: FlowContext,
  review: (reading: FlowContext) => Promise<Answer>
): Promise<{answer: Answer; weakTests: Finding[]}> => {
  const routed =
    context.state.judgedTests === undefined ? routeFirst(context) : undefined;

  if (routed === undefined) {
    return {answer: await review(context), weakTests: []};
  }

  if (!routed.some(({route}) => route === 'evaluate')) {
    const answer = await review(context);

    return {answer, weakTests: recordJudgment(context, routed, undefined)};
  }

  const treeBefore = snapshotTree(context.effects, context.root);
  const judging = evaluate(context, routed, STEP);
  const {routeFile, verdictFile} = evaluatorFiles(context.auditFolder, STEP);
  const settled = await Promise.allSettled([
    judging,
    review({
      ...context,
      beside: {
        files: [
          ...callFiles(context.auditFolder, reviewCallSteps(STEP)),
          routeFile,
          verdictFile,
        ],
        isOwnTreeChange: isEvaluatorTreeChange,
        settled: judging,
        treeBefore,
      },
    }),
  ]);
  const [judged] = settled;
  const weakTests =
    judged.status === 'fulfilled' ?
      recordJudgment(context, routed, judged.value)
    : [];

  // The review may have read the evaluator's change, so the head does not count
  // as reviewed.
  if (judged.status === 'rejected' && isEvaluatorTreeChange(judged.reason)) {
    context.state.reviewedHead = undefined;
  }

  const [, answer] = fulfilledOrThrow(context, settled);

  return {answer, weakTests};
};
