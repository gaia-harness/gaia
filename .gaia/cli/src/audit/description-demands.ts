/**
 * What the PR description may demand. A session often writes it, so it states
 * requirements only when the user's prompts and answers, relayed messages and
 * the closing issues state none: it may then be the only place a person wrote
 * what they want.
 */
import {SOURCE_SEPARATOR_PATTERN} from './context-only-requirements.js';
import {withQuotedSources} from './requirement-quotes.js';
import type {QuotedRequirement, QuoteSources} from './requirement-quotes.js';

type Demands = {dropped: number; kept: QuotedRequirement[]};

const OTHER_LABEL_PATTERN = /^(?:prompt|answer|message|file|issues?)\b/i;
const DESCRIPTION_LABEL_PATTERN =
  /\b(?:pr|pull request)\b.+\b(?:body|description)\b/i;

const isDescriptionLabel = (label: string): boolean =>
  !OTHER_LABEL_PATTERN.test(label) && DESCRIPTION_LABEL_PATTERN.test(label);

const keepElsewhere = (
  requirements: readonly QuotedRequirement[],
  elsewhere: readonly QuotedRequirement[]
): Demands => {
  const kept = elsewhere.length === 0 ? requirements : elsewhere;

  return {dropped: requirements.length - kept.length, kept: [...kept]};
};

/**
 * Drops each requirement whose quote only the description holds, when another
 * source holds the quote of any. `requirements` have passed the quote check.
 */
export const withoutDescriptionQuotes = (
  requirements: readonly QuotedRequirement[],
  sources: QuoteSources
): Demands =>
  keepElsewhere(
    requirements,
    withQuotedSources(requirements, {
      ...sources,
      context: {...sources.context, description: ''},
    }).kept
  );

/** The same by source label alone, for a distiller prompt that asks for no quote. */
export const withoutDescriptionLabels = (
  requirements: readonly QuotedRequirement[]
): Demands =>
  keepElsewhere(
    requirements,
    requirements.filter(
      ({source}) =>
        !source
          .trim()
          .split(SOURCE_SEPARATOR_PATTERN)
          .every((label) => isDescriptionLabel(label.trim()))
    )
  );
