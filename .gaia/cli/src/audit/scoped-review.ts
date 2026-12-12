/**
 * The range and scope each review takes: the run's first review covers the
 * planned tier, and a fix review covers only the fix's commits unless the fix
 * touched a protected or enforcement path, which re-reviews the whole branch.
 * A run that holds a security finding hands its fix reviews no scope, so none
 * is given findings to re-check beside one.
 */
import {changedPaths} from './path-classes.js';
import {
  recheckRunFindings,
  writeReviewScope,
  writeWholeRangeScope,
} from './review-scope.js';
import type {ReviewScope} from './review-scope.js';
import {holdsSecurity} from './run-security.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {fullAuditReasons} from './tier-paths.js';
import {hasDeltaPrompt, widenedPlan} from './tier.js';

export type ScopedRange = {range: string; scope?: ReviewScope};

const wholeBranch = (context: FlowContext): ScopedRange => ({
  range: `${context.base}...HEAD`,
});

const widen = (context: FlowContext, reason: string): ScopedRange => {
  // The whole branch is reviewed, so the record and comment must not say
  // delta.
  context.state.tier = widenedPlan(reason);
  logEvent(context, {kind: 'tier-widened', reason});

  return wholeBranch(context);
};

/**
 * The first review's range: the whole branch, or the planned tier's delta. A
 * specialist reads what a default run did not, so a default seed's delta (the
 * default flow escalating) is widened.
 */
export const firstReviewRange = (
  context: FlowContext,
  {isSpecialist}: {isSpecialist: boolean}
): ScopedRange => {
  const plan = context.state.tier;

  if (plan === undefined || plan.tier === 'full') return wholeBranch(context);

  if (isSpecialist && !plan.isSpecialistSeed) {
    return widen(context, 'the earlier record was not a specialist audit');
  }

  const scope = writeReviewScope(context, {
    from: plan.ancestor,
    label: 'review',
    paths: plan.paths,
    priorFindings: plan.priorFindings,
    to: 'HEAD',
  });

  if (scope === undefined) {
    return widen(context, 'the delta scope could not be read');
  }

  return {range: `${plan.ancestor}..HEAD`, scope};
};

/**
 * A fix review's range: the whole branch when the fix touched a path that is
 * audited in full, else the fix's commits, scoped with the findings raised so
 * far when a scope applies; a scope that cannot be written widens to the whole
 * branch, still re-checking those findings.
 */
export const fixReviewRange = (
  context: FlowContext,
  step: string,
  fix: {after: string; before: string}
): ScopedRange => {
  const range = `${fix.before}...${fix.after}`;

  const paths = changedPaths(context, `${fix.before}..${fix.after}`);
  const reasons =
    paths === undefined ?
      ['the fix paths could not be read']
    : fullAuditReasons(context, paths);

  if (paths === undefined || reasons.length > 0) {
    logEvent(context, {kind: 'fix-review-full', reasons, step});

    return wholeBranch(context);
  }

  if (!hasDeltaPrompt(context) || holdsSecurity(context.state.findings)) {
    return {range};
  }

  const priorFindings = recheckRunFindings(context.state.findings);
  const scope = writeReviewScope(context, {
    from: fix.before,
    label: step,
    paths,
    priorFindings,
    to: fix.after,
  });

  if (scope !== undefined) return {range, scope};

  // The plain fix range would re-check none of the earlier findings.
  logEvent(context, {kind: 'scope-unreadable', step});

  return priorFindings.length === 0 ?
      wholeBranch(context)
    : {
        ...wholeBranch(context),
        scope: writeWholeRangeScope(context, {label: step, priorFindings}),
      };
};
