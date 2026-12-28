/**
 * The range and scope each review takes: `firstReviewRange`, `fixReviewRange`
 * and `ownFixRange`. A run that holds a security finding does not scope its fix
 * commits, and no fix review is handed a finding from a security finding's file.
 */
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {CLI_BUNDLES} from './bundle-check.js';
import {changedByFixes} from './fix-siblings.js';
import {changedPaths} from './path-classes.js';
import {
  fixedWeakTests,
  heldRunFindings,
  recheckRunFindings,
  writeReviewScope,
  writeWholeRangeScope,
} from './review-scope.js';
import type {PriorFinding, ReviewScope} from './review-scope.js';
import {clearOfSecurity, findingFile, holdsSecurity} from './run-security.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent, PR_BODY_FILE} from './state.js';
import {git} from './step-helpers.js';
import {fullAuditNeeds, whyFixNeedsFullReview} from './tier-paths.js';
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

// The whole branch for a first review, which also re-checks what an audit's own
// fix broke and an earlier run left: nothing else in a full run would.
const wholeFirstReview = (context: FlowContext): ScopedRange =>
  withPriorFindings(context, wholeBranch(context), {
    label: 'review',
    priorFindings:
      hasDeltaPrompt(context) ? (context.state.carriedBreaks ?? []) : [],
  });

const widen = (context: FlowContext, reason: string): ScopedRange => {
  // The whole branch is reviewed, so the record must not say delta, nor the
  // comment label rows against an earlier run.
  context.state.tier = widenedPlan(reason);
  logEvent(context, {kind: 'tier-widened', reason});

  return wholeFirstReview(context);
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

  if (plan === undefined || plan.tier === 'full') {
    return wholeFirstReview(context);
  }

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

// Whether the review of a fix's commits is scoped, and so handed every finding
// still to re-check.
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
 * The findings the run holds that are clear of its security set, settled ones
 * included, for a review that reads their code again: none of a failing test
 * suite's (`heldRunFindings`), and none carried from an accepted park.
 */
const heldFindings = (
  context: FlowContext,
  isWanted: (finding: Finding) => boolean = () => true
): PriorFinding[] =>
  heldRunFindings(
    clearOfSecurity(context.state.findings).filter(
      (finding) => !isParked(context, finding) && isWanted(finding)
    )
  );

type FixSpan = {after: string; before: string};

/**
 * The files this run's fixes edited that `head` still holds, the CLI bundles
 * aside. Undefined when git cannot list them.
 */
const editedFiles = (
  context: FlowContext,
  head: string
): string[] | undefined => {
  const edited = changedByFixes(context);

  if (edited === undefined) return undefined;

  const sources = [...new Set(edited)].filter(
    (file) => !CLI_BUNDLES.includes(file)
  );

  // With no path, git would list the whole tree.
  if (sources.length === 0) return [];

  const held = git(
    context,
    ...gitZArgs('ls-tree', [
      '-r',
      '--name-only',
      '--full-tree',
      head,
      '--',
      ...sources,
    ])
  );

  return held.exitCode === 0 ? splitZStream(held.stdout) : undefined;
};

type FixReviewPlan =
  | {fullFiles: string[]; paths: string[]; reasons?: undefined}
  | {reasons: string[]};

/**
 * What a review of `fix` reads: the reasons it needs the whole branch, else the
 * paths the fix changed and the files to read in full, which only a fix that
 * changed a CLI bundle has.
 */
const planFixReview = (context: FlowContext, fix: FixSpan): FixReviewPlan => {
  const range = `${fix.before}..${fix.after}`;
  const paths = changedPaths(context, range);

  if (paths === undefined)
    return {reasons: ['the fix paths could not be read']};

  const needs = fullAuditNeeds(context, paths);

  if (needs.length === 0) return {fullFiles: [], paths};

  const why = whyFixNeedsFullReview(context, {needs, range});

  if (why !== undefined) {
    return {reasons: [...new Set([...needs.map(({reason}) => reason), why])]};
  }

  const fullFiles = editedFiles(context, fix.after);

  return fullFiles === undefined ?
      {reasons: ['the files the fixes edited could not be read']}
    : {fullFiles, paths};
};

/**
 * The range and scope of a review that reads only `fix`: its commits, scoped
 * with the findings still to re-check and every other one held in `fullFiles`.
 * While the run holds a security finding that is not refuted, they are not
 * scoped, and only the findings held in `fullFiles` that are clear of its
 * security set are handed on. With no delta review prompt at the merge base they
 * are not scoped and none are. A scope that cannot be written keeps its
 * findings, and a narrow run also widens to the whole branch, unless the caller
 * never wants it widened.
 */
const narrowFixRange = (
  context: FlowContext,
  step: string,
  {
    fix,
    fullFiles,
    isOwnFix = false,
    paths,
  }: {
    fix: FixSpan;
    fullFiles: readonly string[];
    /** A review of the audit's own fix, which is never widened. */
    isOwnFix?: boolean;
    paths: readonly string[] | undefined;
  }
): ScopedRange => {
  const range = `${fix.before}...${fix.after}`;

  if (!hasDeltaPrompt(context)) return {range};

  const heldInFullFiles = heldFindings(context, (finding) =>
    fullFiles.includes(findingFile(finding))
  );

  if (holdsSecurity(context.state.findings)) {
    return withPriorFindings(
      context,
      {range},
      {label: step, priorFindings: heldInFullFiles}
    );
  }

  const recheck = [
    ...fixRecheckFindings(context),
    ...(isOwnFix ? fixedWeakTests(context.state.findings) : []),
  ];
  const recheckIds = new Set(recheck.map(({id}) => id));
  const priorFindings = [
    ...recheck,
    ...heldInFullFiles.filter(({id}) => !recheckIds.has(id)),
  ];
  const scope =
    paths === undefined ? undefined : (
      writeReviewScope(context, {
        from: fix.before,
        label: step,
        paths,
        priorFindings,
        to: fix.after,
      })
    );

  if (scope !== undefined) return {range, scope};

  logEvent(context, {kind: 'scope-unreadable', step});

  const plan = context.state.tier;

  if (!isOwnFix && plan !== undefined && plan.tier !== 'full') {
    return withPriorFindings(context, wholeBranch(context), {
      label: step,
      priorFindings,
    });
  }

  // Any other keeps the fix range, so the review is told to read the
  // enclosing functions the scope would have carried.
  return {
    range,
    scope: {
      ...writeWholeRangeScope(context, {label: step, priorFindings}),
      isContextMissing: true,
    },
  };
};

/**
 * A fix review's range: the whole branch when the fix touched a path that is
 * audited in full, a CLI bundle proven to be a rebuild of its source aside,
 * handed what `heldFindings` gives, or nothing when the merge base has no delta
 * review prompt; else the fix's commits
 * (`narrowFixRange`), with the files to read in full, whatever else the review
 * is handed. On an accepted park's rerun, the findings carried from the park
 * are handed on only by `fixRecheckFindings`.
 */
export const fixReviewRange = (
  context: FlowContext,
  step: string,
  fix: FixSpan
): ScopedRange => {
  const planned = planFixReview(context, fix);

  if (planned.reasons !== undefined) {
    logEvent(context, {
      kind: 'fix-review-full',
      reasons: planned.reasons,
      step,
    });

    return withPriorFindings(context, wholeBranch(context), {
      label: step,
      priorFindings: hasDeltaPrompt(context) ? heldFindings(context) : [],
    });
  }

  const {fullFiles, paths} = planned;
  const narrowed = narrowFixRange(context, step, {fix, fullFiles, paths});

  if (fullFiles.length === 0) return narrowed;

  logEvent(context, {fullFiles, kind: 'fix-review-full-files', step});

  return {...narrowed, scope: {...narrowed.scope, fullFiles}};
};

/**
 * The range and scope of a review that reads only what the audit's own fix
 * committed: never the whole branch, also when the fix touched a protected path
 * or its scope cannot be written.
 */
export const ownFixRange = (
  context: FlowContext,
  step: string,
  fix: FixSpan
): ScopedRange =>
  narrowFixRange(context, step, {
    fix,
    fullFiles: [],
    isOwnFix: true,
    paths: changedPaths(context, `${fix.before}..${fix.after}`),
  });
