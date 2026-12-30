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

// A requirement of one of these was stated by a person, whatever its quote.
const PERSON_LABEL_PATTERN = /^(?:prompt|answer|message|issues?)\b/i;

const labelsOf = ({source}: QuotedRequirement): string[] =>
  source
    .trim()
    .split(SOURCE_SEPARATOR_PATTERN)
    .map((label) => label.trim());

const isDescriptionOnly = (requirement: QuotedRequirement): boolean =>
  labelsOf(requirement).every(isDescriptionLabel);

const keepElsewhere = (
  requirements: readonly QuotedRequirement[],
  elsewhere: readonly QuotedRequirement[],
  isStatedElsewhere = elsewhere.length > 0
): Demands => {
  const kept = isStatedElsewhere ? elsewhere : requirements;

  return {dropped: requirements.length - kept.length, kept: [...kept]};
};

const withoutDescription = (sources: QuoteSources): QuoteSources => ({
  ...sources,
  context: {...sources.context, description: ''},
});

/**
 * Gives a requirement labelled with the description alone the label of a row or
 * writer issue that also holds its quote. The description often repeats what a
 * person said, and the distiller can name the wrong one of the two.
 */
export const withStatedSources = (
  requirements: readonly QuotedRequirement[],
  sources: QuoteSources
): QuotedRequirement[] => {
  const others = withoutDescription(sources);
  const labels = [
    'prompt',
    'answer',
    'message',
    ...sources.context.issues.map(({number}) => `issue #${number}`),
  ];

  return requirements.map((requirement) => {
    if (!isDescriptionOnly(requirement)) return requirement;

    const source = labels.find(
      (label) =>
        withQuotedSources([{...requirement, source: label}], others).kept
          .length > 0
    );

    return source === undefined ? requirement : {...requirement, source};
  });
};

/**
 * Drops each requirement whose quote only the description holds, when another
 * source holds the quote of any, or a person's requirement is among
 * `unquoted`, those the quote check dropped. `requirements` have passed it.
 */
export const withoutDescriptionQuotes = (
  requirements: readonly QuotedRequirement[],
  sources: QuoteSources,
  unquoted: readonly QuotedRequirement[]
): Demands => {
  const elsewhere = withQuotedSources(
    requirements,
    withoutDescription(sources)
  ).kept;

  return keepElsewhere(
    requirements,
    elsewhere,
    elsewhere.length > 0 ||
      unquoted.some((requirement) =>
        labelsOf(requirement).some((label) => PERSON_LABEL_PATTERN.test(label))
      )
  );
};

/** The same by source label alone, for a distiller prompt that asks for no quote. */
export const withoutDescriptionLabels = (
  requirements: readonly QuotedRequirement[]
): Demands =>
  keepElsewhere(
    requirements,
    requirements.filter((requirement) => !isDescriptionOnly(requirement))
  );
