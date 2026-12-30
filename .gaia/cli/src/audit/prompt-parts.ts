/** The parts more than one stage's prompt carries, each kept in one prompt file. */
import path from 'node:path';
import {readPrompt} from './model.js';
import type {FlowContext} from './state.js';

type PartContext = Pick<FlowContext, 'effects' | 'machineryRoot'>;

/** Whether the merge base, which the prompts come from, has this one: a branch cut before it shipped does not. */
export const hasPrompt = (
  {effects, machineryRoot}: PartContext,
  name: string
): boolean =>
  effects.readFile(
    path.join(machineryRoot, '.gaia/audit/prompts', `${name}.md`)
  ) !== undefined;

// A branch cut before a part shipped has its calls run without that part.
const promptPart = (
  context: PartContext,
  name: string,
  values: Readonly<Record<string, string>>
): string[] =>
  hasPrompt(context, name) ? [readPrompt(context, name, values).trim()] : [];

/**
 * The limits on the Minors a review reports: a Minor against a stated design
 * choice, or about prose that is only unclear.
 */
export const minorLimits = (
  context: FlowContext,
  designChoicesFile = context.designChoicesFile ?? ''
): string[] =>
  promptPart(context, 'minor-limits', {DESIGN_CHOICES_FILE: designChoicesFile});

/** How wording is repaired, for every stage that proposes or makes a repair. */
export const wordingRepair = (context: PartContext): string[] =>
  promptPart(context, 'wording-repair', {});

const OWN_FIX_PROMPT = 'review-own-fix';
const OWN_FIX_SPAN_PROMPT = 'review-own-fix-span';

/**
 * Whether the merge base can ask what the review of an audit's own fix must
 * answer; `isWider` when the review reads more than that fix's commits.
 */
export const hasOwnFixPrompt = (
  context: PartContext,
  {isWider = false}: {isWider?: boolean} = {}
): boolean =>
  hasPrompt(context, OWN_FIX_PROMPT) &&
  (!isWider || hasPrompt(context, OWN_FIX_SPAN_PROMPT));

/**
 * What the review of an audit's own fix looks for, and the fields it adds to
 * each finding. `fixRange` names the fix's commits to a review that reads more.
 */
export const ownFixPart = (
  context: PartContext,
  fixRange?: string
): string[] => [
  ...(fixRange === undefined ?
    []
  : promptPart(context, OWN_FIX_SPAN_PROMPT, {FIX_RANGE: fixRange})),
  ...promptPart(context, OWN_FIX_PROMPT, {}),
];

// The one place that says what rare and harmless means: the sentence of the
// own-fix prompt that defines `rare_and_harmless`.
const RARE_AND_HARMLESS =
  /^Give a finding "rare_and_harmless": `true` only when both hold: (.+?)\. Leave /m;

/**
 * What a review may report below a Minor (`note-finding.ts`). A merge base that
 * lacks the prompt, or the definition it takes, has its reviews offer no note.
 */
export const notePart = (context: PartContext): string[] => {
  const meaning =
    hasOwnFixPrompt(context) ?
      RARE_AND_HARMLESS.exec(readPrompt(context, OWN_FIX_PROMPT, {}))?.[1]
    : undefined;

  return meaning === undefined ?
      []
    : promptPart(context, 'note', {RARE_AND_HARMLESS: meaning});
};

/** When a review may have a Minor listed instead of fixed (`unnoticed-minor.ts`). */
export const recordOnlyPart = (context: PartContext): string[] =>
  promptPart(context, 'record-only', {});

/**
 * What every review is told after its severity request; `descriptionFile` is
 * the PR description, for the first review (`description-review.ts`).
 */
export const reviewParts = (
  context: FlowContext,
  descriptionFile?: string
): string[] => [
  ...minorLimits(context),
  ...notePart(context),
  ...recordOnlyPart(context),
  ...wordingRepair(context),
  ...(descriptionFile === undefined ?
    []
  : promptPart(context, 'review-description', {
      DESCRIPTION_FILE: descriptionFile,
    })),
];

/** `prompt` with the wording rule after it. */
export const withWordingRepair = (
  context: PartContext,
  prompt: string
): string => [prompt.trimEnd(), ...wordingRepair(context)].join('\n\n');
