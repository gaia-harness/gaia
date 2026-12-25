/**
 * The check of the audit's own new wording that runs beside each fix review of
 * the specialist rounds, so what it finds joins the next fix round. The final
 * check still reads all of that wording, on a limit of its own.
 */
import type {FixOutcome} from './fix.js';
import type {FlowSteps} from './flow-steps.js';
import {proseBudget, recordProse} from './prose-check.js';
import type {ProseAnswer, ProseBudget} from './prose-check.js';
import type {Finding, FlowContext} from './state.js';

/** What the rounds know of these checks. Its object is shared by every copy of the flow context. */
export type WordingState = {
  budget: ProseBudget;
  /** The head the last check read to. */
  checkedTo: string;
  raised: Finding[];
};

/** `since` is the head the audit's own commits start after. */
export const newWordingState = (since: string): WordingState => ({
  budget: proseBudget(),
  checkedTo: since,
  raised: [],
});

type WordingStart = {
  beside: Promise<unknown> | undefined;
  fix: FixOutcome;
  /** The step of the fix review it runs beside. */
  step: string;
};

/**
 * Starts the check of what the audit committed since the last one; undefined
 * where the flow runs none or its checks are spent.
 */
export const startWordingCheck = (
  context: FlowContext,
  readProse: FlowSteps['readProse'],
  {beside, fix, step}: WordingStart
): Promise<ProseAnswer> | undefined => {
  const {wording} = context;

  if (wording === undefined || wording.budget.checksLeft === 0) {
    return undefined;
  }

  wording.budget.checksLeft -= 1;

  return readProse(context, {
    ...(beside === undefined ? {} : {beside}),
    range: `${wording.checkedTo}..${fix.after}`,
    step: `${step}-wording`,
  });
};

/** Records what a check beside the review of `fix` found, once every call beside it has settled. */
export const recordWordingCheck = (
  context: FlowContext,
  answer: ProseAnswer,
  {after}: FixOutcome
): Finding[] => {
  const found = recordProse(context, answer);

  if (context.wording !== undefined) {
    context.wording.checkedTo = after;
    context.wording.raised.push(...found);
  }

  return found;
};

/** The findings of these checks that are still to be fixed; one joined with a review's is that entry now. */
export const openWording = (
  {state}: Pick<FlowContext, 'state'>,
  wording: undefined | WordingState
): Finding[] =>
  (wording?.raised ?? []).filter(
    (finding) => finding.outcome === 'open' && state.findings.includes(finding)
  );
