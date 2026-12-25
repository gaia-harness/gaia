/**
 * The range and scope each review takes: the run's first review covers the
 * planned tier, and a fix review covers only the fix's commits unless the fix
 * touched a protected or enforcement path, which re-reviews the whole branch.
 * A run that holds a security finding does not scope its fix commits, and a
 * whole-branch fix review is handed no finding from a security finding's file.
 */
import {changedPaths} from './path-classes.js';
import {
  heldRunFindings,
  recheckRunFindings,
  writeReviewScope,
  writeWholeRangeScope,
} from './review-scope.js';
import type {PriorFinding, ReviewScope} from './review-scope.js';
import {clearOfSecurity, holdsSecurity} from './run-security.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent, PR_BODY_FILE} from './state.js';
import {fullAuditReasons} from './tier-paths.js';
import {hasDeltaPrompt, widenedPlan} from './tier.js';

export type ScopedRange = {range: string; scope?: ReviewScope};

const wholeBranch = (context: FlowContext): ScopedRange => ({
  range: `${context.base}...HEAD`,
});

/** `scoped`, handed the findings to re-check when there are any. */
const withPriorFindings = (
  context: FlowContext,
  scoped: ScopedRange,
  {
    label,
    priorFindings,
  }: {label: string; priorFindings: readonly PriorFinding[]}
): ScopedRange =>
  priorFindings.length === 0 ?
    scoped
  : {
      ...scoped,
      scope: writeWholeRangeScope(context, {label, priorFindings}),
    };

const widen = (context: FlowContext, reason: string): ScopedRange => {
  // The whole branch is reviewed, so the record must not say delta, nor the
  // comment label rows against an earlier run.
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
    // This reviewer cannot see the PR body; the PR review re-checks those.
    priorFindings: plan.priorFindings.filter(
      (finding) => finding.file !== PR_BODY_FILE
    ),
    to: 'HEAD',
  });

  if (scope === undefined) {
    return widen(context, 'the delta scope could not be read');
  }

  return {range: `${plan.ancestor}..HEAD`, scope};
};

const isParked = (
  {state: {parkedIds = []}}: FlowContext,
  {id}: Finding
): boolean => parkedIds.includes(id);

// Whether the review of a fix's commits is scoped and handed findings.
const isFixReviewScoped = (context: FlowContext): boolean =>
  hasDeltaPrompt(context) && !holdsSecurity(context.state.findings);

/**
 * Whether the review of a fix is sure to be handed `finding` once the fix
 * marks it fixed, whichever range that review reads (`fixReviewRange`).
 */
export const isRecheckedOnceFixed = (
  context: FlowContext,
  finding: Finding
): boolean =>
  !finding.isSecurity &&
  !isParked(context, finding) &&
  isFixReviewScoped(context);

// The findings a review of the fix's commits re-checks. A raise under a carried
// finding's id would change that finding in place, and one later refuted would
// lose it, so a carried one this run marked fixed goes without its id: a fix
// that did not hold comes back as a new finding.
const fixRecheckFindings = (context: FlowContext): PriorFinding[] => {
  const {findings} = context.state;

  return [
    ...recheckRunFindings(
      findings.filter((finding) => !isParked(context, finding))
    ),
    ...recheckRunFindings(
      findings.filter(
        (finding) => isParked(context, finding) && finding.outcome === 'fixed'
      )
    ).map(({id: _id, ...prior}) => prior),
  ];
};

/**
 * A fix review's range: the whole branch when the fix touched a path that is
 * audited in full, handed every finding the run holds that is clear of its
 * security set, else the fix's commits, scoped with the findings still to
 * re-check. While the run holds a security finding that is not refuted, or the
 * merge base has no delta review prompt, the fix's commits are not scoped and
 * are handed no findings; without that prompt the whole branch is handed none
 * either. A scope that cannot be written keeps those findings, and a narrow run
 * also widens to the whole branch. On an accepted park's rerun, the findings
 * carried from the park are handed on only by `fixRecheckFindings`.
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

    const held =
      hasDeltaPrompt(context) ?
        heldRunFindings(
          clearOfSecurity(context.state.findings).filter(
            (finding) => !isParked(context, finding)
          )
        )
      : [];

    return withPriorFindings(context, wholeBranch(context), {
      label: step,
      priorFindings: held,
    });
  }

  if (!isFixReviewScoped(context)) return {range};

  const priorFindings = fixRecheckFindings(context);
  const scope = writeReviewScope(context, {
    from: fix.before,
    label: step,
    paths,
    priorFindings,
    to: fix.after,
  });

  if (scope !== undefined) return {range, scope};

  logEvent(context, {kind: 'scope-unreadable', step});

  const plan = context.state.tier;

  if (plan !== undefined && plan.tier !== 'full') {
    return withPriorFindings(context, wholeBranch(context), {
      label: step,
      priorFindings,
    });
  }

  // A full run keeps the fix range, so the review is told to read the
  // enclosing functions the scope would have carried.
  return {
    range,
    scope: {
      ...writeWholeRangeScope(context, {label: step, priorFindings}),
      isContextMissing: true,
    },
  };
};
