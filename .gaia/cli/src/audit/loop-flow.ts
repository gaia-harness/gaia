/**
 * The full review-and-fix loop, selected by `--loop` and off by default: the
 * specialist route's stages with no light route, where a Minor on the pull
 * request's own lines is fixed in the round that raised it or deferred under a
 * named criterion, never left as an accepted residual.
 */
import path from 'node:path';
import {authoredLines} from './authored-lines.js';
import {confirmedFindings, publicName} from './challenge.js';
import {firstSentence} from './comment-format.js';
import {flowSteps} from './flow-steps.js';
import type {FlowSteps} from './flow-steps.js';
import {judgeMinors, minorRefutation} from './judge-minors.js';
import type {MinorRuling} from './judge-minors.js';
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
import {carriedDeferral} from './re-report.js';
import {auditRecordSchema, recordDirectory} from './record.js';
import type {RecordFinding} from './record.js';
import {LEFT_STANDING} from './review-scope.js';
import {
  finishFlow,
  fixAndHold,
  prReviewPath,
  reviewFix,
  specialistRounds,
} from './run.js';
import type {Flow} from './run.js';
import {firstReviewRange} from './scoped-review.js';
import type {Finding, FlowContext, LoopContext} from './state.js';
import {isCriticalOrMajor, logEvent, PR_BODY_FILE} from './state.js';
import {parseJson} from './step-helpers.js';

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

// One fix of every redirected Minor and one fix review of it. A redirected one
// whose fix reached past the pull request is deferred, one otherwise left
// unfixed parks the run before the final gate; a Minor that review raises on
// another finding has no fix review left, so it is deferred.
const followMinorRedirects = async (
  flow: Flow,
  redirected: readonly Finding[]
): Promise<void> => {
  const fix = await fixAndHold(flow, REDIRECT_LABEL, redirected);

  deferByDriver(flow.context, redirected, 'round');

  if (!fix.isCommitted) return;

  const found = await reviewFix(flow, `${REDIRECT_LABEL}-fix-review`, fix);
  const [stands] = confirmedFindings(found);

  if (stands !== undefined) {
    throw new AuditStop(
      'parked',
      `a confirmed ${stands.severity} stands after the judge's redirect of the unfixed Minors: ${publicName(stands)}`,
      confirmedFindings(found)
    );
  }

  deferByDriver(
    flow.context,
    authoredOpenMinors(flow.context, found).filter(
      (finding) => !redirected.includes(finding)
    ),
    'last-fix-review'
  );
};

// The fixer declined it (its `cannot_fix` note), disputed it as polish, or
// disputed it in a way the brief did not settle (left `recorded` with its
// `dispute:` note): only then may the judge defer it. One no fixer addressed
// parks the run before the final gate, since a deferral must not stand in for a fix
// nobody attempted, and one the brief requires stays open for it too.
const isFixerDeclined = (finding: Finding): boolean =>
  finding.outcome === 'polish' ||
  (finding.outcome === 'recorded' &&
    finding.notes.some(
      (note) => note.startsWith('cannot_fix:') || note.startsWith('dispute:')
    ));

// The authored Minors the last fix round left standing: one past the pull
// request's reach is the driver's to defer, the ones the fixer declined or
// disputed go to the judge in one call, and a redirect gets one more fix.
const settleUnfixedMinors = async (
  flow: Flow & {steps: LoopSteps},
  loop: LoopContext
): Promise<void> => {
  const {context, steps} = flow;
  const unfixed = authoredStandingMinors(
    context.state.findings,
    loop.isUnacceptedAuthored
  );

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
      finding.direction = approach;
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
  parkOnAuthoredStandingMinors(
    flow.context.state.findings,
    loop.isUnacceptedAuthored
  );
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

// A Minor the parked run's record left standing or deferred, never a PR-body one.
const isCarriedMinor = (
  finding: RecordFinding
): finding is RecordFinding & {id: string} =>
  finding.id !== undefined &&
  !isCriticalOrMajor(finding) &&
  finding.file !== PR_BODY_FILE &&
  (finding.outcome === 'open' ||
    finding.outcome === 'deferred' ||
    (finding.outcome !== undefined && LEFT_STANDING.includes(finding.outcome)));

// A Minor the fixer left or disputed takes the rerun's fix round again; one
// past its scope budget or on a protected path (`scope-exceeded`,
// `protected`), or deferred, keeps its outcome.
// subset of .gaia/cli/src/audit/state.ts#findingOutcomes
const REFIXED: readonly Finding['outcome'][] = ['open', 'polish', 'recorded'];

/**
 * The Minors the parked run left at this head, from its record, as this run's:
 * the rerun starts at the PR review, so nothing else raises them again.
 */
const parkedMinors = (context: FlowContext): Finding[] => {
  const parsed = auditRecordSchema.safeParse(
    parseJson(
      context.effects.readFile(
        path.join(
          recordDirectory(context.mainRoot),
          `record-${context.preAuditHead}.json`
        )
      ) ?? ''
    )
  );

  if (
    !parsed.success ||
    parsed.data.pr !== context.pr ||
    parsed.data.head !== context.preAuditHead
  ) {
    return [];
  }

  return (parsed.data.findings ?? []).filter(isCarriedMinor).map((prior) => ({
    category: 'defect',
    ...carriedDeferral(prior),
    failureScenario: '',
    file: prior.file,
    id: prior.id,
    isSecurity: false,
    ...(prior.sibling === true ? {isSibling: true} : {}),
    ...(prior.line === undefined ? {} : {line: prior.line}),
    notes: ['carried from the parked run at this head'],
    outcome:
      prior.outcome === undefined || REFIXED.includes(prior.outcome) ?
        'open'
      : prior.outcome,
    ...(prior.raised_at === undefined ? {} : {raisedAt: prior.raised_at}),
    severity: prior.severity,
    source: prior.id.slice(0, prior.id.lastIndexOf('#')),
    summary: prior.summary,
  }));
};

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
      // One a person accepted stays settled, never fixed again.
      const carried = parkedMinors(flow.context).filter(
        loop.isUnacceptedAuthored
      );

      flow.context.state.findings.push(...carried);
      await prReviewPath(flow, carried);
      await lastRoundAndFinish(flow, loop);
    }
  );
