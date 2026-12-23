/**
 * Whether a finding's fix text asks for a file in words: "the fixer prompt" for
 * `prompts/fixer.md`. Two things it does not settle: a file named only by its
 * topic ("the wiki") names none, and words that rule a file out ("without
 * changing the fixer prompt") still name it, as a written path does.
 */
import path from 'node:path';
import {fixRequest} from '../residue/left-row.js';
import {singularize} from '../scaffold/service-names.js';
import {escapeRegExp} from '../util/escape-regexp.js';
import type {Finding} from './state.js';

// The texts that ask for a change: what follows `Fix:`, and a whole direction.
// A direction keeps its line breaks, so words a blank line parts stay apart, but
// not the indent of a wrapped line.
const fixTexts = ({
  direction = '',
  failureScenario,
  summary,
}: Finding): string[] => [
  fixRequest(summary),
  fixRequest(failureScenario),
  direction.replaceAll(/[ \t\r]+/g, ' ').replaceAll(/ ?\n ?/g, '\n'),
];

const splitWords = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[\s._-]+/)
    .filter((word) => word !== '');

const nameWords = (file: string): string[] =>
  splitWords(path.posix.parse(file).name);

// The spelling alone does not say whether an `-es` plural adds `es` or `s`
// (`aliases`, `caches`), so both singulars are read.
const singularsOf = (folder: string): string[] =>
  [
    ...new Set([
      singularize(folder),
      ...(folder.endsWith('es') ?
        [folder.slice(0, -1), folder.slice(0, -2)]
      : []),
    ]),
  ].filter((kind) => kind !== folder && kind !== '');

// `prompts/fixer.md` reads "fixer prompt". Only a plural folder says what kind
// of file it holds: `audit/review.ts` is no "review audit".
const phrasesOf = (file: string): string[][] => {
  const folder = path.posix.basename(path.posix.dirname(file)).toLowerCase();
  const words = nameWords(file);

  return words.length === 0 ?
      []
    : singularsOf(folder).map((kind) => [...words, ...splitWords(kind)]);
};

// One space, line break, hyphen or underscore, with quotes or emphasis around it:
// never a spaced dash or the marker of a list item.
const QUOTE_OR_EMPHASIS = String.raw`[\x60'"“”‘’*_]*`;
const WORD_GAP = String.raw`${QUOTE_OR_EMPHASIS}[\s_-]${QUOTE_OR_EMPHASIS}`;

type Span = {end: number; start: number};

const usesOf = (text: string, words: readonly string[]): Span[] =>
  [
    ...text.matchAll(
      new RegExp(
        // Underscores may emphasize either end, but not join a longer word.
        `(?<![a-z0-9./-]_*)${words.map(escapeRegExp).join(WORD_GAP)}(?!_*[a-z0-9-])`,
        'gi'
      )
    ),
  ].map(({0: {length}, index}) => ({end: index + length, start: index}));

const holds = (words: readonly string[], run: readonly string[]): boolean =>
  ` ${words.join(' ')} `.includes(` ${run.join(' ')} `);

/**
 * Whether the fix text of `finding` names `file` as its name and its folder in the
 * singular, and no other file `listFiles` gives fits the same words or, where
 * they stand, a longer run of them ("the PR review prompt" is not `review.md`).
 * A file whose own name is the whole phrase fits it too: "Release Workflow" may
 * be the page of that title. The listing is read only when a text holds the
 * words.
 */
export const isNamedInWords = (
  finding: Finding,
  file: string,
  listFiles: () => readonly string[]
): boolean => {
  const phrases = phrasesOf(file);
  const named = fixTexts(finding)
    .map((text) => ({
      text,
      uses: phrases.flatMap((words) => usesOf(text, words)),
    }))
    .filter(({uses}) => uses.length > 0);

  if (named.length === 0) return false;

  const rivals = listFiles()
    .filter((other) => other !== file)
    .flatMap((other) => [nameWords(other), ...phrasesOf(other)])
    .filter((other) => phrases.some((words) => holds(other, words)));

  return named.some(({text, uses}) => {
    const taken = rivals.flatMap((rival) => usesOf(text, rival));

    return uses.some(
      ({end, start}) =>
        !taken.some((other) => other.start <= start && other.end >= end)
    );
  });
};
