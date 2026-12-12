/** The part of a review's prompt that carries its scope. */
import {readPrompt} from './model.js';
import type {ReviewScope} from './review-scope.js';
import type {FlowContext} from './state.js';
import {DELTA_PROMPT} from './tier.js';

// The prompt's own line ahead of its re-check instruction.
const RECHECK_MARKER = '<!-- re-check -->';

/**
 * The scoped-review prompt. A whole-range scope takes only what follows the
 * marker, the re-check: what precedes it narrows the review to the delta. A
 * prompt without the marker is taken whole, so the re-check is never dropped.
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
    (prompt.split(RECHECK_MARKER)[1] ?? prompt).trim(),
  ].join('\n\n');
};
