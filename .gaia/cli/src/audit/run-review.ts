/** One review call over a range, apart from recording what it found, so two reviews can run at once. */
import {unfinishedPark} from './audit-stop.js';
import {rerunStep} from './call-retry.js';
import {cappedClaims} from './description-review.js';
import {isCarried} from './re-report.js';
import type {ReviewScope} from './review-scope.js';
import {addFindings, lastJsonArray, reviewPrompt} from './review.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent, severities} from './state.js';
import {callStep} from './step-helpers.js';

/** What a review answered, before any of it is recorded. */
export type ReviewAnswer = {
  range: string;
  raw: readonly unknown[];
  step: string;
};

/** One review call: its label, step and scope. */
export type ReviewCall = {
  /** The PR description, for the first review (`description-review.ts`). */
  descriptionFile?: string;
  /** The commits of the fix under review, when a review `isOwnFix` marks reads more than those. */
  fixRange?: string;
  /** It asks what an audit's fix broke (`fix-breaks.ts`). */
  isOwnFix?: boolean;
  label: string;
  scope?: ReviewScope;
  step: string;
};

/** Every call step a review of `step` may run: the first try, then one of its two retries. */
export const reviewCallSteps = (step: string): [string, string, string] => [
  step,
  `${step}-retry`,
  rerunStep(step),
];

/**
 * Reviews `range` once, as any scope directs, retrying an unreadable answer
 * once before parking, unless the call's own retry is already spent. Records
 * nothing.
 */
export const readReview = async (
  context: FlowContext,
  {descriptionFile, fixRange, isOwnFix, label, scope, step}: ReviewCall,
  range: string
): Promise<ReviewAnswer> => {
  const prompt = reviewPrompt(context, {
    descriptionFile,
    fixRange,
    isOwnFix,
    range,
    scope,
    step,
  });
  const [firstStep, retryStep] = reviewCallSteps(step);
  const attempts = [
    {isFinalTry: false, label, step: firstStep},
    {isFinalTry: true, label: `${label} (retry)`, step: retryStep},
  ];

  for (const attempt of attempts) {
    // eslint-disable-next-line no-await-in-loop -- the retry runs only after the first answer proves unreadable
    const result = await callStep(context, {
      isFinalTry: attempt.isFinalTry,
      kind: 'review',
      label: attempt.label,
      model: 'opus',
      prompt,
      shape: 'readOnly',
      step: attempt.step,
    });

    const raw = result.isOk ? lastJsonArray(result.result) : undefined;

    if (raw !== undefined) {
      return {
        range,
        raw: descriptionFile === undefined ? raw : cappedClaims(raw),
        step,
      };
    }

    logEvent(context, {kind: 'review-unreadable', step: attempt.step});

    if (result.isRetried === true) {
      throw unfinishedPark(
        result.isTimedOut === true ?
          `${step}: the review ran out of time`
        : `${step}: the review returned no findings list after a retry`
      );
    }
  }

  throw unfinishedPark(`${step}: the review returned no findings list twice`);
};

/** Adds a review's findings to the audit's state and logs their count. */
export const recordReview = (
  context: FlowContext,
  {range, raw, step}: ReviewAnswer
): Finding[] => {
  const findings = addFindings(context, step, raw);
  const raised = findings.filter((finding) => !isCarried(context, finding));

  logEvent(context, {
    bySeverity: Object.fromEntries(
      severities.map((tier) => [
        tier,
        raised.filter((finding) => finding.severity === tier).length,
      ])
    ),
    findings: raised.length,
    kind: 'review',
    range,
    step,
  });

  return findings;
};

/** `readReview`, then `recordReview`. */
export const runReview = async (
  context: FlowContext,
  call: ReviewCall,
  range: string
): Promise<Finding[]> =>
  recordReview(context, await readReview(context, call, range));
