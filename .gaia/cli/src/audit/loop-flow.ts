/**
 * The full review-and-fix loop, selected by `--loop` and off by default: the
 * specialist route's stages with no light route, where a Minor on the pull
 * request's own lines is fixed in the round that raised it or deferred under a
 * named criterion, never left untracked.
 */
import {authoredLines} from './authored-lines.js';
import {confirmedFindings, publicName} from './challenge.js';
import {firstSentence} from './comment-format.js';
import {redirectFinding} from './direction-check.js';
import {parkOnDiscardedTest} from './discarded-test.js';
import {thisRunNotes} from './finding-notes.js';
import {flowSteps} from './flow-steps.js';
import type {FlowSteps} from './flow-steps.js';
import {judgeMinors, minorRefutation} from './judge-minors.js';
import type {MinorRuling} from './judge-minors.js';
import {parkOnStanding} from './leftover-settle.js';
import {
  authoredOpenMinors,
  authoredStandingMinors,
  deferByDriver,
  deferFinding,
  parkOnAuthoredStandingMinors,
  unacceptedAuthored,
} from './minor-rubric.js';
import type {DeferralCriterion} from './minor-rubric.js';
import {AuditStop} from './model.js';
import {
  carryWithheldDeferred,
  isKeptDeferred,
  parkedMinors,
} from './parked-minors.js';
import {fixAndHold, reviewFix} from './run-repair.js';
import type {Flow} from './run-repair.js';
import {finishFlow, prReviewPath, specialistRounds} from './run.js';
import {firstReviewRange} from './scoped-review.js';
import type {Finding, FlowContext, LoopContext} from './state.js';
import {isFixerNote, logEvent, PROSE_SOURCE} from './state.js';

/** The steps the loop orders; vitest swaps in fakes. */
export type LoopSteps = FlowSteps & {
  authoredLines: typeof authoredLines;
  judgeMinors: typeof judgeMinors;
};

const loopSteps: LoopSteps = {...flowSteps, authoredLines, judgeMinors};

const JUDGE_DEFERRALS = {
  'defer-design': 2,
  'defer-edge': 1,
} as const satisfies Partial<
  Record<MinorRuling['decision'], DeferralCriterion>
>;

const REDIRECT_LABEL = 'judge-redirect-minors';

const recordStanding = async ({context, steps}: Flow): Promise<void> => {
  await steps.recordPreexisting(context, context.state.findings);
};

// One fix of every redirected Minor and one fix review of it. A redirected one
// whose fix reached past the pull request is deferred; one otherwise left
// unfixed (an overrun on a path no finding claims leaves it open) parks the
// run before the final gate; a Minor that review raises on another finding has
// no fix review left, so it is deferred. A security test the fix leaves failing,
// or anything else `parkOnStanding` parks on, parks here, before the final gate
// and the stages after it are paid for.
const followMinorRedirects = async (
  flow: Flow,
  redirected: readonly Finding[]
): Promise<void> => {
  const fix = await fixAndHold(flow, REDIRECT_LABEL, redirected);

  deferByDriver(flow.context, redirected, 'round');

  if (!fix.isCommitted) {
    // First, so no other finding's accept can waive the discarded test.
    parkOnDiscardedTest(flow.context);
    await recordStanding(flow);
    parkOnStanding(flow.context);

    return;
  }

  const found = await reviewFix(flow, `${REDIRECT_LABEL}-fix-review`, fix);
  const standing = await flow.steps.recordPreexisting(
    flow.context,
    confirmedFindings(found)
  );
  const [stands] = standing;

  if (stands !== undefined) {
    throw new AuditStop(
      'parked',
      `a confirmed ${stands.severity} stands after the judge's redirect of the unfixed Minors: ${publicName(stands)}`,
      standing
    );
  }

  deferByDriver(
    flow.context,
    authoredOpenMinors(flow.context, found).filter(
      (finding) => !redirected.includes(finding)
    ),
    'last-fix-review'
  );
  await recordStanding(flow);
  parkOnStanding(flow.context);
};

// The fixer declined it (its `cannot_fix` note), disputed it as polish, or
// disputed it in a way the brief did not settle (left `recorded` with its
// `dispute:` note), in this run: only then may the judge defer it. A note
// carried from an earlier run is that run's fixer's, not this one's. One no
// fixer addressed parks the run before the final gate, since a deferral must
// not stand in for a fix nobody attempted. One this run's brief ruling requires
// parks too, however a later fixer declined it.
const isBriefRequired = (finding: Finding): boolean =>
  thisRunNotes(finding).some(
    (note) =>
      note.startsWith('dispute:') && note.includes('; brief: BRIEF-REQUIRES')
  );

const isFixerDeclined = (finding: Finding): boolean =>
  !isBriefRequired(finding) &&
  (finding.outcome === 'polish' ||
    (finding.outcome === 'recorded' &&
      thisRunNotes(finding).some(isFixerNote)));

// The authored findings the loop's fix rounds own. A prose-check one, carried
// from a parked run, is settled after the last round instead, as one the
// prose check raised then.
const isRoundAuthored =
  (loop: LoopContext) =>
  (finding: Finding): boolean =>
    finding.source !== PROSE_SOURCE && loop.isUnacceptedAuthored(finding);

// The authored Minors the last fix round left standing: one past the pull
// request's reach is the driver's to defer, the ones the fixer declined or
// disputed go to the judge in one call, and a redirect gets one more fix.
const settleUnfixedMinors = async (
  flow: Flow & {steps: LoopSteps},
  loop: LoopContext
): Promise<void> => {
  const {context, steps} = flow;
  const unfixed = authoredStandingMinors(context, isRoundAuthored(loop));

  deferByDriver(context, unfixed, 'round');

  const rulings = await steps.judgeMinors(
    context,
    unfixed.filter(isFixerDeclined)
  );
  const redirected: Finding[] = [];

  for (const ruling of rulings) {
    const {approach, decision, finding, reasoning} = ruling;
    const reason = firstSentence(reasoning);

    if (decision === 'out-of-model') {
      finding.outcome = 'refuted';
      finding.refutation = {
        by: 'Judge',
        reason: minorRefutation(context, ruling),
      };
    } else if (decision === 'redirect') {
      redirectFinding(finding, approach);
      finding.outcome = 'open';
      redirected.push(finding);
    } else {
      deferFinding(context, finding, {
        by: 'judge',
        criterion: JUDGE_DEFERRALS[decision],
        reason,
      });
    }
  }

  if (redirected.length > 0) await followMinorRedirects(flow, redirected);
};

// Records whether each non-security finding is on the pull request's own lines,
// for the comment.
const markAuthorship = (context: FlowContext, loop: LoopContext): void => {
  for (const finding of context.state.findings) {
    if (!finding.isSecurity) finding.isAuthored = loop.isAuthored(finding);
  }
};

// The last fix round, then the stages after it. A finding raised or reopened
// after this point has no fix round left (deferral criterion 4). An authored
// Minor the round left standing parks here, since no later stage fixes it:
// the final gate, the prose check and CI would be paid for nothing, and an
// accept of it reruns them.
const lastRoundAndFinish = async (
  flow: Flow & {steps: LoopSteps},
  loop: LoopContext
): Promise<void> => {
  await settleUnfixedMinors(flow, loop);
  parkOnAuthoredStandingMinors(flow.context, isRoundAuthored(loop));
  loop.lastRoundFindings = new Set(flow.context.state.findings);
  await finishFlow(flow);
};

// The loop's lifecycle: route it, run `body`, then mark authorship for the
// comment whether the run finished or stopped.
const withLoop = async (
  context: FlowContext,
  {reason, steps}: {reason: string; steps: LoopSteps},
  body: (flow: Flow & {steps: LoopSteps}, loop: LoopContext) => Promise<void>
): Promise<void> => {
  const isAuthored = steps.authoredLines(context);
  const loop: LoopContext = {
    isAuthored,
    isUnacceptedAuthored: unacceptedAuthored(context, isAuthored),
  };

  context.state.route = 'loop';
  context.state.routeReason = reason;
  logEvent(context, {kind: 'route', reason, route: 'loop'});

  try {
    await body({context: {...context, loop}, heldOut: [], steps}, loop);
  } finally {
    markAuthorship(context, loop);
  }
};

/** Runs the full loop after the brief: review, the bounded fix, the PR review, the gates, CI. */
export const runLoopFlow = async (
  context: FlowContext,
  steps: LoopSteps = loopSteps
): Promise<void> =>
  withLoop(
    context,
    {reason: 'the full review-and-fix loop was asked for (--loop)', steps},
    async (flow, loop) => {
      const {range, scope} = firstReviewRange(flow.context, {
        isSpecialist: true,
      });
      const findings = await steps.runReview(
        flow.context,
        {label: 'Review', scope, step: 'review'},
        range
      );

      context.state.reviewedHead = context.preAuditHead;
      await specialistRounds(flow, findings);
      await lastRoundAndFinish(flow, loop);
    }
  );

/** The full loop's rerun after a person accepted every finding of a park: the PR review and everything after it. */
export const runLoopStagesAfterAcceptedPark = async (
  context: FlowContext,
  steps: LoopSteps = loopSteps
): Promise<void> =>
  withLoop(
    context,
    {
      reason:
        'a person accepted every finding the last park stopped on; the stages it cut short run now in the full loop',
      steps,
    },
    async (flow, loop) => {
      // One a person's accept settles at this head is never fixed again. A deferred one
      // is tracked work whatever its authorship reads at this head.
      const isKept = isKeptDeferred(flow.context.state);
      const carried = parkedMinors(flow.context).filter((finding) =>
        finding.outcome === 'deferred' ?
          isKept(finding)
        : loop.isUnacceptedAuthored(finding)
      );

      flow.context.state.findings.push(...carried);
      await carryWithheldDeferred(context, async () => {
        await prReviewPath(flow, carried);
        await lastRoundAndFinish(flow, loop);
      });
    }
  );
