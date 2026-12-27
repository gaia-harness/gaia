/** The parts more than one stage's prompt carries, each kept in one prompt file. */
import path from 'node:path';
import {readPrompt} from './model.js';
import type {FlowContext} from './state.js';

type PartContext = Pick<FlowContext, 'effects' | 'machineryRoot'>;

// Prompts come from the merge base, and a branch cut before a part shipped has
// none: its calls run without that part.
const promptPart = (
  context: PartContext,
  name: string,
  values: Readonly<Record<string, string>>
): string[] => {
  const file = path.join(
    context.machineryRoot,
    '.gaia/audit/prompts',
    `${name}.md`
  );

  return context.effects.readFile(file) === undefined ?
      []
    : [readPrompt(context, name, values).trim()];
};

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

/** `prompt` with the wording rule after it. */
export const withWordingRepair = (
  context: PartContext,
  prompt: string
): string => [prompt.trimEnd(), ...wordingRepair(context)].join('\n\n');
