import {
  settleAcceptedConflicts,
  settleAcceptedOverBudget,
  settlingAccepts,
} from './accept-settle.js';
import {AuditStop} from './audit-stop.js';
import {confirmedFindings} from './challenge.js';
import type {EarlierPathsOf} from './fix-session.js';
import {
  recordUnchangedSiblings,
  withoutReportedSiblings,
} from './fix-siblings.js';
import type {FixOutcome} from './fix.js';
import type {FlowSteps} from './flow-steps.js';
import {settleConflicts} from './judge.js';
import {
  authoredOpenMinors,
  isLoopAuthoredMinor,
  PAST_REACH_NOTE,
} from './minor-rubric.js';
import {changedPaths} from './path-classes.js';
import {dropRecordedReRaised} from './preexisting-settle.js';
import {recordLeft} from './prose-check.js';
import {NO_FIX_LANDED} from './prose-repeats.js';
import {foldTriedMinors} from './re-raised-minors.js';
import {isCarriedJudged} from './re-report.js';
import {fixReviewRange, isRecheckedOnceFixed} from './scoped-review.js';
import {isRecordedPreexisting} from './security-record.js';
import {fulfilledOrThrow} from './side-by-side.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, PROSE_SOURCE} from './state.js';
import {
  isSuiteDue,
  isSuiteTreeChange,
  recordSuite,
  settleTimeout,
} from './suite.js';
import {snapshotTree} from './tree-check.js';
import {recordWordingCheck, startWordingCheck} from './wording-beside.js';

export const park = (
  reason: string,
  stopping: readonly Finding[] = []
): AuditStop => new AuditStop('parked', reason, stopping);

export const openFindings = (findings: readonly Finding[]): Finding[] =>
  findings.filter((finding) => finding.outcome === 'open');

/** One flow's context, held-out findings and steps. */
export type Flow = {
  context: FlowContext;
  heldOut: Finding[];
  /** Set for the last round: no later one takes a Minor its first fix leaves. */
  isLastRound?: boolean;
  /** Set for a bound whose discarded security test a later fix round retries. */
  isParkHeld?: boolean;
  steps: FlowSteps;
};

/** The part of a flow one fix needs, which the default flow has too. */
type FixFlow = Pick<Flow, 'context' | 'heldOut' | 'isLastRound'> & {
  earlierPathsOf?: EarlierPathsOf;
  /** Set where a fix review follows the round, whenever the round commits. */
  isFixReviewed?: boolean;
  steps: Pick<FlowSteps, 'checkDirection' | 'runFix'>;
};

// Every fix of a reviewed finding passes here, so each judge's direction is
// checked once, before any fixer is paid to follow it, and only for a finding
// a fixer will get.
const parkOnBadDirection = async (
  {context, steps}: FixFlow,
  findings: readonly Finding[]
): Promise<void> => {
  for (const finding of findings) {
    if (finding.isDirectionUnchecked === true) {
      const isConflict = finding.isConflictDirection === true;

      delete finding.isDirectionUnchecked;
      delete finding.isConflictDirection;

      // eslint-disable-next-line no-await-in-loop -- the first direction that cannot land parks the run, so no later check is paid for
      const bad = await steps.checkDirection(context, finding);

      if (bad !== undefined) {
        // As the judge's own conflict park: only the conflict is offered, and
        // accepting it reruns the whole flow.
        if (isConflict && bad.stopping.length > 0) {
          context.state.isConflictPark = true;
        }

        throw park(bad.reason, bad.stopping);
      }
    }
  }
};

// A loop's authored Minor whose direction needs an enforcement path is past the
// pull request's reach once its fixer declines it or its fix is abandoned, so
// the driver defers it. `noteCounts` is each finding's note count before the fix.
const notePastReach = (
  context: FlowContext,
  noteCounts: ReadonlyMap<Finding, number>,
  {abandoned}: Pick<FixOutcome, 'abandoned'>
): void => {
  for (const [finding, count] of noteCounts) {
    const isDeclined =
      finding.outcome === 'recorded' &&
      finding.notes.slice(count).some((note) => note.startsWith('cannot_fix:'));
    const isAbandoned = abandoned !== undefined && finding.outcome === 'open';

    if (
      finding.isDirectionPastReach === true &&
      (isDeclined || isAbandoned) &&
      isLoopAuthoredMinor(context, finding)
    ) {
      finding.notes.push(PAST_REACH_NOTE);
    }

    delete finding.isDirectionPastReach;
  }
};

/** Runs one fix of `findings` and holds out the security tests it could not pass. */
export const fixAndHold = async (
  flow: FixFlow,
  label: string,
  findings: readonly Finding[]
): Promise<FixOutcome> => {
  const noteCounts = new Map(
    findings.map((finding) => [finding, finding.notes.length])
  );
  const fix = await flow.steps.runFix(flow.context, label, findings, {
    beforeFixer: async (targets) => parkOnBadDirection(flow, targets),
    earlierPathsOf: flow.earlierPathsOf,
  });

  notePastReach(flow.context, noteCounts, fix);
  flow.heldOut.push(...fix.heldOut);

  // As in the prose loop: a prose finding gets one fix. An abandoned round
  // tried none, so there it stays open. One whose fix was dropped had none land,
  // so a later check that raises it again still gets it fixed.
  if (fix.isCommitted) {
    const prose = findings.filter(({source}) => source === PROSE_SOURCE);

    recordLeft(
      flow.context,
      prose.filter((finding) => fix.dropped?.includes(finding) === true),
      NO_FIX_LANDED
    );
    recordLeft(flow.context, prose, 'its fix left it');
  }

  return fix;
};

// Whether `rest` holds a finding that could park a fix it shares with authored
// Minors: outside the full loop, a prose-check one too.
const needsOwnFix = ({loop}: FlowContext, rest: readonly Finding[]): boolean =>
  loop === undefined ?
    openFindings(rest).some(
      (finding) => isCriticalOrMajor(finding) || finding.source === PROSE_SOURCE
    )
  : confirmedFindings(rest).length > 0;

// A fix abandoned over a budget parks unless the proof that the merge base has
// the finding lets the run go on. In the default flow nothing later retries the
// findings that abandon left open, so they are fixed again here. Each retry
// follows at least one more finding being recorded, so it ends.
const fixPastProven = async (
  flow: FixFlow,
  label: string,
  findings: readonly Finding[]
): Promise<FixOutcome> => {
  const open = openFindings(findings);
  const fix = await fixAndHold(flow, label, findings);

  if (fix.abandoned === undefined || !open.some(isRecordedPreexisting)) {
    return fix;
  }

  // Without `abandoned`: the run goes past this one.
  const settled: FixOutcome = {
    after: fix.after,
    before: fix.before,
    heldOut: fix.heldOut,
    isCommitted: fix.isCommitted,
  };
  const left = openFindings(open);

  if (left.length === 0) return settled;

  const retry = await fixPastProven(flow, `${label}-retry`, left);

  return {...retry, heldOut: [...fix.heldOut, ...retry.heldOut]};
};

// Two reviews can raise one defect as a Major and as a Minor, and the Major's
// fix repairs both. The Minor's fixer then has nothing to commit, so its claim
// counts on what `first` committed, but only where the fix review re-checks it.
export const repairedBy = (
  {context, isFixReviewed}: FixFlow,
  first: FixOutcome
): EarlierPathsOf | undefined => {
  if (isFixReviewed !== true || !first.isCommitted) return undefined;

  const paths = changedPaths(context, `${first.before}..${first.after}`) ?? [];

  return (finding) => (isRecheckedOnceFixed(context, finding) ? paths : []);
};

/** Two fixes made in turn, as the one span a single fix review reads. */
export const joinFixes = (
  first: FixOutcome,
  second: FixOutcome
): FixOutcome => {
  if (!first.isCommitted) return second;

  const heldOut = [...first.heldOut, ...second.heldOut];

  return second.isCommitted ?
      {...second, before: first.before, heldOut}
    : {...first, heldOut};
};

/**
 * One round's fix. An authored Minor goes in its own fix after the round's
 * other one (`needsOwnFix`), so an overrun of a Minor's scope budget that does
 * not separate abandons only the Minors' fix. When the first fix is
 * abandoned the bound stops on that abandon as it would with no Minors in the
 * round: the last round, in the flows that have one, retries them, and there
 * their own fix runs whatever came of the first. An abandon the run goes past
 * on a proof is not one (`fixPastProven`). A Minor the first fix already
 * repaired is settled by it (`repairedBy`).
 */
export const fixRound = async (
  flow: FixFlow,
  label: string,
  findings: readonly Finding[]
): Promise<FixOutcome> => {
  const minors = authoredOpenMinors(flow.context, findings);
  const rest = findings.filter((finding) => !minors.includes(finding));

  if (minors.length === 0 || !needsOwnFix(flow.context, rest)) {
    return fixPastProven(flow, label, findings);
  }

  const first = await fixPastProven(flow, label, rest);

  if (first.abandoned !== undefined && flow.isLastRound !== true) return first;

  const repair = repairedBy(flow, first);
  const second = await fixAndHold(
    {
      ...flow,
      earlierPathsOf: (finding) => [
        ...new Set([
          ...(flow.earlierPathsOf?.(finding) ?? []),
          ...(repair?.(finding) ?? []),
        ]),
      ],
    },
    `${label}-minors`,
    minors
  );

  return joinFixes(first, second);
};

// The findings no earlier run already judged worth fixing.
export const unjudged = (
  context: FlowContext,
  findings: readonly Finding[]
): Finding[] =>
  findings.filter((finding) => !isCarriedJudged(context, finding));

// The findings this run may spend a fix or a ruling on.
export const confirmedForRepair = (
  context: FlowContext,
  findings: readonly Finding[]
): Finding[] => confirmedFindings(withoutReportedSiblings(context, findings));

// Settles what needs no ruling before the challengers, so none rules on a
// sibling left alone or on a finding a person already accepted as over budget
// or as a requirement conflict.
export const challenge = async (
  {context, steps}: Flow,
  findings: readonly Finding[]
): Promise<void> => {
  recordUnchangedSiblings(context, findings);
  settleAcceptedOverBudget(settlingAccepts(context.state), findings);
  settleAcceptedConflicts(context.state.headAccepts ?? [], findings);

  // Here a step's findings have their severity and no fix has begun, so they are
  // shown, one that stops the run included.
  try {
    await steps.challengeFindings(context, findings, {settleConflicts});
  } finally {
    await context.syncThreads?.();
  }
};

// `found` adds to a review's findings the ones its re-reports reopened (that fix
// did not hold) or raised to Critical or Major. A reopened one that this run
// sent to a fix, or that an earlier run challenged and sent to a fix, is not
// challenged again, so
// only the new and the raised are; a Minor was never challenged, so a reopened
// one that is raised is too, as is a settled one the raise reopened.
export const withReopened = async (
  context: FlowContext,
  review: () => Promise<Finding[]>
): Promise<{found: Finding[]; unchallenged: Finding[]}> => {
  const {findings} = context.state;
  const fixed = findings.filter((finding) => finding.outcome === 'fixed');
  const openMinors = openFindings(findings).filter(
    (finding) => !isCriticalOrMajor(finding)
  );
  const fixedMinors = fixed.filter((finding) => !isCriticalOrMajor(finding));
  const settled = findings.filter(
    (finding) => finding.outcome !== 'open' && finding.outcome !== 'fixed'
  );
  const raised = await review();
  const isUnrecorded = dropRecordedReRaised(context, raised);
  const added = foldTriedMinors(context, raised.filter(isUnrecorded));
  const unchallenged = [
    ...[...openMinors, ...openFindings(fixedMinors)].filter(isCriticalOrMajor),
    ...openFindings(settled),
    ...added,
  ];

  return {
    found: [...new Set([...openFindings(fixed), ...unchallenged])],
    unchallenged: unjudged(context, unchallenged),
  };
};

/**
 * Reviews what `fix` committed and challenges what the review raised. A full
 * test suite the fix owes runs beside the review, as does a check of the
 * audit's new wording where the flow has one. What those two find is open in
 * the run, not among the findings returned.
 */
export const reviewFix = async (
  flow: Flow,
  step: string,
  fix: FixOutcome
): Promise<Finding[]> => {
  const {context, steps} = flow;
  const {range, scope} = fixReviewRange(context, step, fix);
  // One for both reading calls: either can start while a file of the suite, or
  // one the other call left, is there.
  const treeBefore = snapshotTree(context.effects, context.root);
  const testing =
    isSuiteDue(context) ? steps.runSuite(context, step) : undefined;
  const reading = {
    ...context,
    beside: {
      isOwnTreeChange: isSuiteTreeChange,
      settled: Promise.resolve(testing),
      treeBefore,
    },
  };
  const checking = startWordingCheck(reading, steps.readProse, {fix, step});
  const settled = await Promise.allSettled([
    testing,
    withReopened(context, async () =>
      steps.runReview(reading, {label: 'Fix review', scope, step}, range)
    ),
    checking,
  ]);
  const [suite, , checked] = settled;
  const suiteRun = suite.status === 'fulfilled' ? suite.value : undefined;

  if (suiteRun?.isTimedOut === false) recordSuite(context, suiteRun);

  if (checked.status === 'fulfilled' && checked.value !== undefined) {
    recordWordingCheck(context, checked.value);
  }

  // The suite's first: when it changed the tree, the review's own complaint
  // about that is only the consequence.
  const [, {found, unchallenged}] = fulfilledOrThrow(context, settled);

  if (suiteRun?.isTimedOut === true) {
    recordSuite(
      context,
      await settleTimeout(context, step, {first: suiteRun, run: steps.runSuite})
    );
  }

  await challenge(flow, unchallenged);

  return found;
};
