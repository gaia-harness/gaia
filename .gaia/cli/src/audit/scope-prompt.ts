/** The part of a review's prompt that carries its scope. */
import {readPrompt} from './model.js';
import type {ReviewScope} from './review-scope.js';
import type {FlowContext} from './state.js';
import {DELTA_PROMPT} from './tier.js';

// The prompt's own line ahead of its re-check instruction.
const RECHECK_MARKER = '<!-- re-check -->';

// The names are quoted, since git allows a newline in one.
const fullFilesPrompt = (files: readonly string[]): string =>
  [
    "This audit's fixes edited the files listed here. Read each one from its first line to its last in the current tree, not only its changed parts, and also report every defect in them that this pull request introduces or exposes, wherever in the file it is:",
    ...files.map((file) => `- ${JSON.stringify(file)}`),
  ].join('\n');

/**
 * The scoped-review prompt. A whole-range scope takes only what follows the
 * marker, the re-check: what precedes it narrows the review to the delta. A
 * prompt without the marker is taken whole, so the re-check is never dropped.
 * The files to read in full come last, since they widen what the prompt narrows.
 */
export const scopePrompt = (
  context: FlowContext,
  scope: ReviewScope
): string => {
  const {
    contextFile,
    fullFiles = [],
    isContextMissing,
    isWholeRange,
    priorFindingsFile,
  } = scope;
  const fullFilesParts =
    fullFiles.length === 0 ? [] : [fullFilesPrompt(fullFiles)];

  if (contextFile === undefined) return fullFilesParts.join('');

  const prompt = readPrompt(context, DELTA_PROMPT, {
    CONTEXT_FILE: contextFile,
    PRIOR_FINDINGS_FILE: priorFindingsFile,
  }).trim();

  if (isWholeRange !== true) {
    return [prompt, ...fullFilesParts].join('\n\n');
  }

  return [
    ...(isContextMissing === true ?
      ['Read each changed hunk with its whole enclosing function or section.']
    : []),
    (prompt.split(RECHECK_MARKER)[1] ?? prompt).trim(),
    ...fullFilesParts,
  ].join('\n\n');
};
