/**
 * Whether a finding's fix text asks for a file in words: "the fixer prompt" for
 * `prompts/fixer.md`. Two things it does not settle: a file named only by its
 * topic ("the wiki") names none, and words that rule a file out ("without
 * changing the fixer prompt") still name it, as a written path does.
 */
import path from 'node:path';
import {escapeRegExp} from '../util/escape-regexp.js';
import type {Finding} from './state.js';

const FIX_MARK = 'Fix:';

const afterFixMark = (text: string): string => {
  const at = text.indexOf(FIX_MARK);

  return at === -1 ? '' : text.slice(at + FIX_MARK.length);
};

// The texts that ask for a change: what follows `Fix:`, and a whole direction.
const fixTexts = ({
  direction = '',
  failureScenario,
  summary,
}: Finding): string[] => [
  afterFixMark(summary),
  afterFixMark(failureScenario),
  direction,
];

const nameWords = (file: string): string[] =>
  path.posix
    .parse(file)
    .name.toLowerCase()
    .split(/[\s._-]+/)
    .filter((word) => word !== '');

// `prompts/fixer.md` reads "fixer prompt". Only a plural folder says what kind
// of file it holds: `audit/review.ts` is no "review audit".
const phraseWords = (file: string): string[] | undefined => {
  const kind = /^(.*[a-z])s$/.exec(
    path.posix.basename(path.posix.dirname(file)).toLowerCase()
  )?.[1];
  const words = nameWords(file);

  return kind === undefined || words.length === 0 ?
      undefined
    : [...words, kind];
};

// What a finding may write between the words: a space, a hyphen or quotes.
const WORD_GAP = String.raw`[\s\x60'"*_-]+`;

const phrasePattern = (words: readonly string[]): string =>
  String.raw`(?<![\w./-])${words.map(escapeRegExp).join(WORD_GAP)}`;

// A word before the start of a shorter `words` reads as undefined, no match.
const endsWith = (words: readonly string[], tail: readonly string[]): boolean =>
  tail.every((word, index) => words.at(index - tail.length) === word);

/**
 * Whether the fix text of `finding` names `file` as its name and its folder in the
 * singular, and no other file `listTracked` gives fits the same words or, where
 * they stand, a longer run of them ("the PR review prompt" is not `review.md`).
 * A file whose own name is the whole phrase fits it too: "Release Workflow" may
 * be the page of that title. The listing is read only when a text holds the
 * words.
 */
export const isNamedInWords = (
  finding: Finding,
  file: string,
  listTracked: () => Iterable<string>
): boolean => {
  const words = phraseWords(file);

  if (words === undefined) return false;

  const phrase = new RegExp(String.raw`${phrasePattern(words)}(?![\w-])`, 'gi');
  // Each text up to the end of one use of the words.
  const uses = fixTexts(finding).flatMap((text) =>
    [...text.matchAll(phrase)].map((match) =>
      text.slice(0, match.index + match[0].length)
    )
  );

  if (uses.length === 0) return false;

  const rivals = [...listTracked()]
    .filter((other) => other !== file)
    .flatMap((other) => [nameWords(other), phraseWords(other) ?? []])
    .filter((other) => endsWith(other, words))
    .map((other) => new RegExp(`${phrasePattern(other)}$`, 'i'));

  return uses.some((use) => !rivals.some((rival) => rival.test(use)));
};
