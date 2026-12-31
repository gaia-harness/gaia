/**
 * The test judge beside the first review. Its verdicts wait in the ledger: the
 * run's first fix round takes the weak tests among them (`weak-tests.ts`), and the
 * last pass (`worthiness-pass.ts`) lists what is left. No later step of the run
 * asks a judge. One that gives no verdict costs the review nothing: that pass
 * records its tests as not judged, never as kept.
 */
import {AuditStop} from './audit-stop.js';
import {reviewCallSteps} from './run-review.js';
import {fulfilledOrThrow} from './side-by-side.js';
import type {FlowContext} from './state.js';
import {callFiles} from './step-helpers.js';
import {snapshotTree} from './tree-check.js';
import {testOf} from './worthiness-route.js';
import type {RouteElement} from './worthiness-route.js';
import {
  evaluate,
  EVALUATOR_CHANGED_TREE,
  evaluatorFiles,
  keepJudgedTests,
  recordVerdicts,
  routeFirst,
  routeOnce,
} from './worthiness.js';
import type {Evaluated} from './worthiness.js';

const STEP = 'test-judge';

const isEvaluatorTreeChange = (failure: unknown): boolean =>
  failure instanceof AuditStop && failure.message === EVALUATOR_CHANGED_TREE;

const recordJudgment = (
  context: FlowContext,
  routed: readonly RouteElement[],
  asked: Evaluated | undefined
): void => {
  const recordExit = asked === undefined ? 0 : recordVerdicts(context, asked);
  const stored = asked === undefined ? routed : routeOnce(context);

  if (stored === undefined) return;

  // With no new verdict the ledger still answers with the outdated one, so the
  // test keeps its complaint, and the last pass counts it as not judged again.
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
): Promise<Answer> => {
  const routed =
    context.state.judgedTests === undefined ?
      (context.state.firstRoute ?? routeFirst(context))
    : undefined;

  if (routed === undefined) return review(context);

  if (!routed.some(({route}) => route === 'evaluate')) {
    const answer = await review(context);

    recordJudgment(context, routed, undefined);

    return answer;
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

  if (judged.status === 'fulfilled') {
    recordJudgment(context, routed, judged.value);
  }

  // The review may have read the evaluator's change, so the head does not count
  // as reviewed.
  if (judged.status === 'rejected' && isEvaluatorTreeChange(judged.reason)) {
    context.state.reviewedHead = undefined;
  }

  const [, answer] = fulfilledOrThrow(context, settled);

  return answer;
};
