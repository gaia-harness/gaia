/** The limits on the Minors a review reports, which every review's prompt carries. */
import path from 'node:path';
import {readPrompt} from './model.js';
import type {FlowContext} from './state.js';

const MINOR_LIMITS_PROMPT = 'minor-limits';

/**
 * The prompt part that holds back a Minor against a stated design choice or
 * about prose that is only unclear. Prompts come from the merge base, and a
 * branch cut before this one shipped has none: its reviews run without it.
 */
export const minorLimits = (
  context: FlowContext,
  designChoicesFile = context.designChoicesFile ?? ''
): string[] => {
  const file = path.join(
    context.machineryRoot,
    '.gaia/audit/prompts',
    `${MINOR_LIMITS_PROMPT}.md`
  );

  return context.effects.readFile(file) === undefined ?
      []
    : [
        readPrompt(context, MINOR_LIMITS_PROMPT, {
          DESIGN_CHOICES_FILE: designChoicesFile,
        }).trim(),
      ];
};
