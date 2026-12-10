/**
 * The range and scope each review takes: the run's first review covers the
 * planned tier, and a fix review covers only the fix's commits unless the fix
 * touched a protected or enforcement path, which re-reviews the whole branch.
 */
import {changedPaths, fullAuditReasons} from './path-classes.js';
import {fixReviewFindings, writeReviewScope} from './review-scope.js';
import type {ReviewScope} from './review-scope.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {hasDeltaPrompt} from './tier.js';

export type ScopedRange = {range: string; scope?: ReviewScope};

const wholeBranch = (context: FlowContext): ScopedRange => ({
  range: `${context.base}...HEAD`,
});

/** The first review's range: the whole branch, or the planned tier's delta. */
export const firstReviewRange = (context: FlowContext): ScopedRange => {
  const plan = context.state.tier;

  if (plan === undefined || plan.tier === 'full') return wholeBranch(context);

  const scope = writeReviewScope(context, {
    from: plan.ancestor,
    label: 'review',
    paths: plan.paths,
    priorFindings: plan.priorFindings,
    to: 'HEAD',
  });

  if (scope === undefined) {
    logEvent(context, {kind: 'scope-unreadable', step: 'review'});
    // The whole branch is reviewed, so the record and comment must not say
    // delta.
    context.state.tier = {
      ...(plan.prReviewSince === undefined ?
        {}
      : {prReviewSince: plan.prReviewSince}),
      reason: 'the delta scope could not be read',
      tier: 'full',
    };

    return wholeBranch(context);
  }

  return {range: `${plan.ancestor}..HEAD`, scope};
};

/**
 * A fix review's range: the fix's commits with the findings raised so far,
 * or the whole branch when the fix touched a path the plan audits in full.
 */
export const fixReviewRange = (
  context: FlowContext,
  step: string,
  fix: {after: string; before: string}
): ScopedRange => {
  const range = `${fix.before}...${fix.after}`;

  // A merge base without the scoped prompt reviews the fix as it always did.
  if (!hasDeltaPrompt(context)) return {range};

  const paths = changedPaths(context, `${fix.before}..${fix.after}`);
  const reasons =
    paths === undefined ?
      ['the fix paths could not be read']
    : fullAuditReasons(context, paths);

  if (paths === undefined || reasons.length > 0) {
    logEvent(context, {kind: 'fix-review-full', reasons, step});

    return wholeBranch(context);
  }

  const scope = writeReviewScope(context, {
    from: fix.before,
    label: step,
    paths,
    priorFindings: fixReviewFindings(context.state.findings),
    to: fix.after,
  });

  // A fix review without its hunks and prior findings would re-check nothing.
  if (scope === undefined) {
    logEvent(context, {kind: 'scope-unreadable', step});

    return wholeBranch(context);
  }

  return {range, scope};
};
