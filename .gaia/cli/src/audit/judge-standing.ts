/**
 * The judge's turn at the end of a bound: every confirmed Critical or Major
 * still standing is refuted, redirected to one more fix, recorded as already on the
 * merge base (`recordPreexisting`), or parks the run.
 */
import {explainedPark} from './audit-stop.js';
import {confirmedFindings, publicName, publicStem} from './challenge.js';
import {MAXIMUM_CI_FIXES} from './ci-verdict.js';
import {firstSentence} from './comment-format.js';
import {redirectFinding} from './direction-check.js';
import {findingsPark, parkOnDiscardedTest} from './discarded-test.js';
import {releasedBreaksToCheck, settleHeldBreaks} from './fix-breaks.js';
import type {JudgeRuling} from './judge.js';
import {isProtectedCritical, parkProtectedCritical} from './leftover-settle.js';
import {isRedirectLeft} from './own-fix-review.js';
import {admitRequirementBreaks} from './requirement-admit.js';
import {confirmedForRepair, fixAndHold, park, reviewFix} from './run-repair.js';
import type {Flow} from './run-repair.js';
import {isRecordedPreexisting} from './security-record.js';
import type {Finding, FlowContext} from './state.js';
import {isSettledByCheck} from './state.js';

// A check that stops the run still leaves each ended hold's break marked.
const checkAndSettleHeldBreaks = async (
  context: FlowContext
): Promise<void> => {
  try {
    await admitRequirementBreaks(context, releasedBreaksToCheck(context), {
      isOwnFixReview: true,
    });
  } finally {
    settleHeldBreaks(context);
  }
};

// The findings that each stand for a failing security test: held out, or
// discarded with an abandoned fix.
const standingSecurityTests = ({state}: FlowContext): Finding[] =>
  state.findings.filter(
    (finding) =>
      finding.discardedTestTargets !== undefined ||
      (finding.outcome === 'open' &&
        finding.source.startsWith('security-test-'))
  );

// What a park on `finding` alone offers for an accept. Its list takes in every
// finding still standing (`acceptableStopping`), so it offers nothing when that
// takes in a failing security test the judge's own park would not have offered
// (`offeredByJudge` holds those it would): accepting the list would waive it.
const offeredAlone = (
  context: FlowContext,
  finding: Finding,
  offeredByJudge: ReadonlySet<Finding>
): readonly Finding[] =>
  (
    standingSecurityTests(context).every(
      (test) => test === finding || offeredByJudge.has(test)
    )
  ) ?
    [finding]
  : [];

// A redirect buys one fix and one fix review; a confirmed Critical or Major
// after it parks, with no second judging, unless `recordPreexisting` records
// it. It fixes none of its Minors. With the last round still to come an
// authored one stays open for it; in the specialist flow it is recorded once
// that round has run.
const followRedirect = async (
  flow: Flow,
  {finding, ruling}: {finding: Finding; ruling: JudgeRuling}
): Promise<void> => {
  const label = `judge-redirect-${publicStem(flow.context, finding)}`;

  redirectFinding(finding, ruling);

  // Those the judge's park would have offered: this fix's own are not.
  const judged = new Set(standingSecurityTests(flow.context));
  const fix = await fixAndHold(flow, label, [finding]);

  if (!fix.isCommitted) {
    // An abandoned fix that ran past its scope budget is checked as it is
    // settled, so the proof may already be on the finding.
    if (isRecordedPreexisting(finding)) return;

    const unproven = await flow.steps.recordPreexisting(flow.context, [
      finding,
    ]);

    if (unproven.length === 0) return;

    const offered = offeredAlone(flow.context, finding, judged);

    if (isProtectedCritical(finding)) parkProtectedCritical(offered);

    const stop = park(
      `the judge's redirect for ${publicName(finding)} committed nothing`,
      offered
    );

    // It offers nothing only while a failing security test still stands.
    throw offered.length === 0 ? findingsPark(stop) : stop;
  }

  if (isProtectedCritical(finding)) {
    parkProtectedCritical(
      await flow.steps.recordPreexisting(flow.context, [finding])
    );
  }

  const found = await reviewFix(flow, `${label}-fix-review`, fix);

  if (flow.ownFixReviews !== undefined) flow.ownFixReviews.spent += 1;

  // A re-report that reopens `finding` puts it in `found` too.
  const standing = await flow.steps.recordPreexisting(
    flow.context,
    confirmedFindings([...new Set([...found, finding])])
  );
  const [stands] = standing;

  if (stands !== undefined) {
    throw park(
      `a confirmed ${stands.severity} stands after the judge's redirect: ${publicName(stands)}`,
      standing
    );
  }
};

// `secured` is published in place of the reason for a security finding, whose
// reasoning describes the open hole.
const parkOnRuling = async (
  {context, steps}: Flow,
  finding: Finding,
  {
    isQuestion = false,
    reason,
    secured = 'the judge parked a security finding (reasoning recorded locally)',
  }: {isQuestion?: boolean; reason: string; secured?: string}
): Promise<void> => {
  const unproven = await steps.recordPreexisting(context, [finding]);

  if (unproven.length === 0) return;

  if (isQuestion) context.state.isQuestionPark = true;

  const stop = explainedPark(
    finding.isSecurity ? secured : reason.slice(0, 300),
    unproven
  );

  // With no question the run had no fix left, which counts toward the stop
  // whatever raised the finding.
  throw isQuestion ? stop : findingsPark(stop);
};

// A redirect is a repair: one of a check red on a commit the audit pushed takes
// one of the run's CI fixes, and any other takes the light route's one. The
// reviews of a later CI fix exist for CI alone, so they buy no other finding a fix.
const redirectIfLeft = async (
  flow: Flow,
  redirected: {finding: Finding; ruling: JudgeRuling}
): Promise<void> => {
  const {ciFixes, ownFixReviews} = flow;
  const countedCiFixes =
    redirected.finding.source === 'ci' && ciFixes?.isRedPushed === true ?
      ciFixes
    : undefined;

  const boundReviews = countedCiFixes === undefined ? ownFixReviews : undefined;

  if (
    (boundReviews !== undefined && !isRedirectLeft(boundReviews)) ||
    (countedCiFixes !== undefined &&
      countedCiFixes.spent >= MAXIMUM_CI_FIXES) ||
    (ciFixes?.isLaterRound === true && redirected.finding.source !== 'ci')
  ) {
    await parkOnRuling(flow, redirected.finding, {
      reason: `the judge asked for another fix of ${redirected.finding.id} and the run has none left`,
      secured:
        'the judge asked for another fix of a security finding and the run has none left',
    });

    return;
  }

  if (boundReviews !== undefined) boundReviews.isRepairSpent = true;

  if (countedCiFixes !== undefined) countedCiFixes.spent += 1;

  await followRedirect(flow, redirected);
};

// Every confirmed Critical or Major left at the cap goes to the judge, who
// can refute it with evidence, redirect the repair once, or park; never accept
// it. A flow with `isSecurityTestsOnly` has it rule on failing security tests
// alone and leaves any other finding to park.
export const judgeStanding = async (flow: Flow, why: string): Promise<void> => {
  const {context, heldOut, isParkHeld, isSecurityTestsOnly, steps} = flow;
  const inScope =
    isSecurityTestsOnly === true ?
      standingSecurityTests(context)
    : context.state.findings;
  const candidates = [...new Set([...inScope, ...heldOut])];

  heldOut.length = 0;
  parkProtectedCritical(
    await steps.recordPreexisting(
      context,
      candidates.filter(isProtectedCritical)
    )
  );

  const standing = confirmedForRepair(context, candidates).filter(
    (finding) => !isSettledByCheck(finding)
  );

  for (const finding of standing) {
    // A redirect edits the tree the next ruling reads, and an earlier
    // redirect may already have settled this finding.
    if (finding.outcome === 'open') {
      // eslint-disable-next-line no-await-in-loop -- each ruling reads the tree the previous redirect left
      const ruling = await steps.judgeFinding(context, finding, why);

      if (ruling.decision === 'park') {
        // eslint-disable-next-line no-await-in-loop -- the first ruling that parks ends the run, so no later check is paid for
        await parkOnRuling(flow, finding, {
          isQuestion: true,
          reason: `the judge parked ${finding.id}: ${ruling.reasoning}`,
        });
      } else if (ruling.decision === 'refute') {
        finding.outcome = 'refuted';
        const reason = firstSentence(ruling.reasoning);

        finding.refutation = {by: 'Judge', reason};
        // Here, so a later ruling that parks leaves the marks in the record.
        // eslint-disable-next-line no-await-in-loop -- as above
        await checkAndSettleHeldBreaks(context);
      } else {
        // eslint-disable-next-line no-await-in-loop -- a redirect's fix and review must finish before the next ruling
        await redirectIfLeft(flow, {finding, ruling});
      }
    }
  }

  // A challenger of a redirect's review can end a hold too.
  await checkAndSettleHeldBreaks(context);
  await context.syncThreads?.();

  // The redirects above are the last retry of anything this bound fixed,
  // unless the caller holds the park for a later fix round that retries it.
  if (isParkHeld !== true) parkOnDiscardedTest(context);
};
