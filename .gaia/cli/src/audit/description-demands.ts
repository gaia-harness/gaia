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

// A description label can also name a relayed message, as in `the PR description
// and a message`. A person may then have stated the requirement, so the quote
// check looks for its words in every source.
const MESSAGE_PATTERN = /\bmessages?\b/i;

const labelsOf = ({source}: QuotedRequirement): string[] =>
  source
    .trim()
    .split(SOURCE_SEPARATOR_PATTERN)
    .map((label) => label.trim());

const isDescriptionOnly = (requirement: QuotedRequirement): boolean =>
  labelsOf(requirement).every(
    (label) => isDescriptionLabel(label) && !MESSAGE_PATTERN.test(label)
  );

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

// What opens a list item, a heading or a quoted line.
const BLOCK_MARKER_PATTERN = /^(?:[*+>-]|\d{1,9}[.)]|#{1,6}) (?:\[[ x]\] )?/iu;
// Only before an opening capital or mark, so `e.g. this` stays in one piece.
const SENTENCE_BREAK_PATTERN = /(?<=[.!?])\s+(?=["'(*[_`\p{Lu}])/u;
const CLOSING_PUNCTUATION_PATTERN = /(?<![!.?])[!.?]+$/u;

// A blank line, a marker or a heading ends the block a sentence can run in.
const blocksOf = (text: string): string[] => {
  const blocks: string[][] = [[]];

  for (const untrimmed of text.split('\n')) {
    const line = untrimmed.trim();
    const marker = BLOCK_MARKER_PATTERN.exec(line)?.[0];

    if (line === '' || marker !== undefined) blocks.push([]);
    blocks.at(-1)?.push(line.slice(marker?.length ?? 0));
    if (marker?.startsWith('#')) blocks.push([]);
  }

  return blocks.map((lines) => lines.join(' '));
};

const sentencesOf = (text: string): string[] =>
  blocksOf(text).flatMap((block) =>
    block
      .split(SENTENCE_BREAK_PATTERN)
      .map((sentence) => sentence.replaceAll(/\s+/gu, ' ').trim())
      .filter((sentence) => sentence !== '')
  );

/**
 * The texts another source must hold to take over `requirement`: each whole
 * description sentence, or run of sentences, its quote can come from. A quote
 * the description does not hold stands for itself, since its label is then the
 * distiller's mistake. None when the quote is too short for the description, or
 * no sentence can be told to hold it.
 */
const statedTexts = (
  requirement: QuotedRequirement,
  sources: QuoteSources
): string[] => {
  const described = {...requirement, source: 'PR description'};
  const [drop] = withQuotedSources([described], sources).dropped;

  if (drop?.reason === 'quote not in its source') {
    return [requirement.quote ?? ''];
  }
  if (drop !== undefined) return [];

  const sentences = sentencesOf(sources.context.description);
  const longestRun = sentencesOf(requirement.quote ?? '').length + 1;

  for (let size = 1; size <= longestRun; size += 1) {
    const runs = sentences
      .slice(0, Math.max(sentences.length - size + 1, 0))
      .map((_sentence, start) => sentences.slice(start, start + size).join(' '))
      .filter(
        (run) =>
          withQuotedSources([described], {
            ...sources,
            context: {...sources.context, description: run},
          }).kept.length > 0
      );

    // A source may end the sentence without its punctuation.
    if (runs.length > 0) {
      return runs.map((run) => run.replace(CLOSING_PUNCTUATION_PATTERN, ''));
    }
  }

  return [];
};

/**
 * Gives a requirement labelled with the description alone the label of a prompt,
 * answer or writer issue that also holds the whole description sentence its
 * quote comes from. The description often repeats what a person said, and the
 * distiller can name the wrong one of the two. A few shared words are not
 * enough: the requirement can then say what only the description asks. A message
 * is left out: it can be another session's status report, which only the
 * distiller can tell from a relayed ruling.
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
  let pending = requirements
    .filter(isDescriptionOnly)
    .flatMap((requirement) => {
      const texts = statedTexts(requirement, sources);

      return texts.length === 0 ? [] : [{requirement, texts}];
    });

  // One call for each label, which folds that label's texts once.
  for (const source of labels) {
    if (pending.length === 0) break;

    const copies = pending.map(({requirement, texts}) =>
      texts.map((quote) => ({...requirement, quote, source}))
    );
    const held = new Set(withQuotedSources(copies.flat(), others).kept);

    for (const [index, {requirement}] of pending.entries()) {
      if (copies[index]?.every((copy) => held.has(copy))) {
        stated.set(requirement, source);
      }
    }

    pending = pending.filter(({requirement}) => !stated.has(requirement));
  }

  return requirements.map((requirement) => {
    const source = stated.get(requirement);

    if (source === undefined) {
      // The quote check reads only the exact label as the description alone,
      // and any looser spelling as every source.
      return isDescriptionOnly(requirement) ?
          {...requirement, source: 'PR description'}
        : requirement;
    }

    const asWritten = {...requirement, source};

    if (withQuotedSources([asWritten], others).kept.length > 0) {
      return asWritten;
    }

    // The new source may end the sentence without its punctuation, and the
    // quote check reads this quote against that source.
    const quote = requirement.quote
      ?.trim()
      .replace(CLOSING_PUNCTUATION_PATTERN, '');

    return {...asWritten, quote};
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
