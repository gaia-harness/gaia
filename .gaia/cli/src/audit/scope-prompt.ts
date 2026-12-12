/** The part of a review's prompt that carries its scope. */
import {readPrompt} from './model.js';
import type {ReviewScope} from './review-scope.js';
import type {FlowContext} from './state.js';
import {DELTA_PROMPT} from './tier.js';

/**
 * The scoped-review prompt. A whole-range scope takes only the paragraphs after
 * the first, the re-check: the first narrows the review to the delta.
 */
export const scopePrompt = (
  context: FlowContext,
  scope: ReviewScope
): string => {
  const prompt = readPrompt(context, DELTA_PROMPT, {
    CONTEXT_FILE: scope.contextFile,
    PRIOR_FINDINGS_FILE: scope.priorFindingsFile,
  }).trim();

  if (scope.isWholeRange !== true) return prompt;

  return [
    ...(scope.isContextMissing === true ?
      ['Read each changed hunk with its whole enclosing function or section.']
    : []),
    ...prompt.split(/\n\s*\n/).slice(1),
  ].join('\n\n');
};
