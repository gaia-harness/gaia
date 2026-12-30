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

// A requirement of one of these was stated by a person even when it fails the
// quote check, unless its quote stands in the description and not in its own
// source: then the label is the distiller's mistake.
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
 * Gives a requirement labelled with the description alone the label of a prompt,
 * answer or writer issue that also holds its quote. The description often
 * repeats what a person said, and the distiller can name the wrong one of the
 * two. A message is left out: it can be another session's status report, which
 * only the distiller can tell from a relayed ruling.
 */
export const withStatedSources = (
  requirements: readonly QuotedRequirement[],
  sources: QuoteSources
): QuotedRequirement[] => {
  const others = withoutDescription(sources);
  const labels = [
    'prompt',
    'answer',
    ...sources.context.issues.map(({number}) => `issue #${number}`),
  ];
  const stated = new Map<QuotedRequirement, string>();
  let pending = requirements.filter(isDescriptionOnly);

  // One call for each label, which folds that label's texts once.
  for (const source of labels) {
    if (pending.length === 0) break;

    const relabelled = pending.map((requirement) => ({
      ...requirement,
      source,
    }));
    const held = new Set(withQuotedSources(relabelled, others).kept);

    for (const [index, requirement] of pending.entries()) {
      const copy = relabelled[index];

      if (copy !== undefined && held.has(copy)) {
        stated.set(requirement, source);
      }
    }

    pending = pending.filter((requirement) => !stated.has(requirement));
  }

  return requirements.map((requirement) => {
    const source = stated.get(requirement);

    return source === undefined ? requirement : {...requirement, source};
  });
};

// Whether any of `unquoted` carries a person's label and a quote that the
// description does not hold, or that its own source holds but for its length.
const hasPersonRequirement = (
  unquoted: readonly QuotedRequirement[],
  sources: QuoteSources
): boolean => {
  const labelled = unquoted.filter((requirement) =>
    labelsOf(requirement).some((label) => PERSON_LABEL_PATTERN.test(label))
  );
  const relabelled = labelled.map((requirement) => ({
    ...requirement,
    source: 'PR description',
  }));

  return (
    withQuotedSources(relabelled, sources).dropped.some(
      ({reason}) => reason !== 'quote too short'
    ) ||
    withQuotedSources(labelled, withoutDescription(sources)).dropped.some(
      ({reason}) => reason === 'quote too short'
    )
  );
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
    elsewhere.length > 0 || hasPersonRequirement(unquoted, sources)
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
