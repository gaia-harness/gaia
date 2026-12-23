/**
 * Whether a finding's fix text asks for a file in words: "the fixer prompt" for
 * `prompts/fixer.md`. Two things it does not settle: a file named only by its
 * topic ("the wiki") names none, and words that rule a file out ("without
 * changing the fixer prompt") still name it, as a written path does.
 */
import path from 'node:path';
import {
  CODE_SPAN,
  DRIVER_PROSE_QUOTE,
  onOneLine,
  QUOTED_SPAN,
} from '../residue/left-row.js';
import {singularize} from '../scaffold/service-names.js';
import {escapeRegExp} from '../util/escape-regexp.js';
import type {Finding} from './state.js';

// A marker that opens a sentence, bold or emphasized or not. Emphasis that
// closes after a plain word ends no sentence. An opening bracket may lead it.
const FIX_OPENING =
  /(?:^|(?<=[!"'.?\])`…”’][*_]{0,3})\s)[([{]?[*_]*Fix[*_]*:[*_]*\s+/u;
// The last bare marker, emphasized or not, when none opens a sentence.
const BARE_REQUEST = /\s[([{]?[*_]*Fix[*_]*:[*_]*\s+/g;

// A straight single quote that can open a span: a mark after a letter, digit,
// backtick, closing quote or closing bracket cannot, nor can a possessive `'s`.
const OPENING_MARK = String.raw`(?<![\p{L}\p{N}\x60"”’)\]}])'(?!\s|s(?![\p{L}\p{N}]))`;

// Single-quoted text, straight or curly. A mark before a letter or digit is an
// apostrophe, which closes none.
const SINGLE_QUOTED_SPAN = new RegExp(
  String.raw`${OPENING_MARK}(?:[^']|'(?=[\p{L}\p{N}]))+?(?<!\s)'(?![\p{L}\p{N}])|‘(?:[^‘’]|’(?=[\p{L}\p{N}]))*’(?![\p{L}\p{N}])`,
  'gu'
);

// An odd count of single backticks leaves one unpaired, and it would pair across
// a `Fix:` with the fix's own code span, so it is taken out of the pairing. A
// backtick a longer fence holds is not unpaired.
const withoutStrayBacktick = (text: string): string => {
  const outsideFences = text.replaceAll(
    new RegExp(CODE_SPAN, 'g'),
    (span, fence: string) => (fence.length > 1 ? '_' : span)
  );

  if ((outsideFences.match(/(?<!`)`(?!`)/g)?.length ?? 0) % 2 === 0) {
    return text;
  }

  const stray = [...text.matchAll(new RegExp(CODE_SPAN, 'g'))].find(
    ([span, fence]) => fence === '`' && FIX_OPENING.test(span.slice(1, -1))
  );

  return stray === undefined ? text : (
      `${text.slice(0, stray.index)}_${text.slice(stray.index + 1)}`
    );
};

const blanked = (length: number): string => '_'.repeat(length);

// A span across a sentence-opening `Fix:` quotes nothing when its opening mark
// is unpaired: another mark opens inside it, or it ends on a plural possessive.
// A quote may end the same way, so the possessive reading holds only when no
// later `Fix:` is left to be the finding's own.
const isStrayOpened = (span: string, after: string): boolean => {
  const inner = span.slice(1, -1);

  return (
    FIX_OPENING.test(inner) &&
    (new RegExp(OPENING_MARK, 'u').test(inner) ||
      (inner.endsWith('s') &&
        /^\s\p{Ll}/u.test(after) &&
        !FIX_OPENING.test(after)))
  );
};

const withoutSingleQuoted = (text: string): string =>
  text.replaceAll(SINGLE_QUOTED_SPAN, (span, offset: number) =>
    isStrayOpened(span, text.slice(offset + span.length)) ?
      `${span.slice(0, 1)}${withoutSingleQuoted(span.slice(1))}`
    : `${span[0]}${blanked(span.length - 2)}${span.at(-1)}`
  );

// `text` at the same length, with what its code spans and quotes hold blanked
// out. A double or single quote alone between a pair of marks opens no span.
const withoutQuoted = (text: string): string =>
  withoutSingleQuoted(
    withoutStrayBacktick(
      text.replace(DRIVER_PROSE_QUOTE, (quoted) => blanked(quoted.length))
    )
      .replaceAll(
        new RegExp(CODE_SPAN, 'g'),
        (span, fence: string) =>
          `${fence}${blanked(span.length - 2 * fence.length)}${fence}`
      )
      .replaceAll(/(?<=(['/]))"(?=\1)/g, '_')
      .replaceAll(/(?<=(["/]))'(?=\1)/g, '_')
      .replaceAll(
        QUOTED_SPAN,
        (_span, quoted: string) => `"${blanked(quoted.length)}"`
      )
      .replaceAll(/“[^“”]*”/g, (span) => `“${blanked(span.length - 2)}”`)
  );

// What `summary` asks to change: the text after the first `Fix:` that opens a
// sentence, so a later one hides no earlier ask, else after the last bare one. A
// quoted `Fix:` is no ask. Empty with none. The marker is read on one line, and
// the text returned marks each blank line, so words it parts stay apart.
const fixRequest = (summary: string): string => {
  const paragraphs = summary
    .split(/\n\s*\n/)
    .map((paragraph) => onOneLine(paragraph))
    .filter((paragraph) => paragraph !== '');
  const unquoted = withoutQuoted(paragraphs.join(' '));
  const marker =
    FIX_OPENING.exec(unquoted) ?? [...unquoted.matchAll(BARE_REQUEST)].pop();

  // Both joins are one character wide, so the marker's offset holds in each.
  return marker === undefined ? '' : (
      paragraphs.join('¶').slice(marker.index + marker[0].length)
    );
};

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

// `UserService.ts` also reads "user service", and `APIService.ts` "api service".
// Only a rival is read this way, so the split never admits a file.
const casedWords = (file: string): string[] =>
  splitWords(
    path.posix
      .parse(file)
      .name.replaceAll(
        /(?<=[\p{Ll}\p{N}])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/gu,
        ' '
      )
  );

// Folder names that end in `s` and are no plural.
const NON_PLURALS = new Set([
  'alias',
  'analysis',
  'atlas',
  'axis',
  'basis',
  'bias',
  'bonus',
  'bus',
  'campus',
  'canvas',
  'census',
  'chaos',
  'corpus',
  'devops',
  'focus',
  'gas',
  'https',
  'ios',
  'js',
  'lens',
  'macos',
  'news',
  'radius',
  'redis',
  'status',
  'ts',
  'virus',
]);

// The spelling alone does not say whether an `-es` plural adds `es` or `s`
// (`aliases`, `caches`), so both singulars are read.
const singularsOf = (folder: string): string[] =>
  NON_PLURALS.has(folder) ?
    []
  : [
      ...new Set([
        singularize(folder),
        ...(folder.endsWith('es') ?
          [folder.slice(0, -1), folder.slice(0, -2)]
        : []),
      ]),
    ].filter((kind) => kind !== folder && kind !== '');

// A file's name, its extension, and its folder in the singular (none when the
// name stands alone).
type Phrase = {extension: string; kind: string[]; name: string[]};

// `prompts/fixer.md` reads "fixer prompt". Only a plural folder says what kind
// of file it holds: `audit/review.ts` is no "review audit".
const phrasesOf = (file: string, name = nameWords(file)): Phrase[] => {
  const folder = path.posix.basename(path.posix.dirname(file)).toLowerCase();
  const extension = path.posix.extname(file);

  return name.length === 0 ?
      []
    : singularsOf(folder).map((kind) => ({
        extension,
        kind: splitWords(kind),
        name,
      }));
};

const rivalsOf = (file: string): Phrase[] =>
  [nameWords(file), casedWords(file)].flatMap((name) => [
    {extension: path.posix.extname(file), kind: [], name},
    ...phrasesOf(file, name),
  ]);

// One space, line break, hyphen or underscore, with quotes or emphasis around it:
// never a spaced dash or the marker of a list item. A file's own name may also
// hold a dot (`http.server`).
const QUOTE_OR_EMPHASIS = String.raw`[\x60'"“”‘’*_]*`;
const WORD_GAP = String.raw`${QUOTE_OR_EMPHASIS}[\s_-]${QUOTE_OR_EMPHASIS}`;
const NAME_GAP = String.raw`${QUOTE_OR_EMPHASIS}[\s._-]${QUOTE_OR_EMPHASIS}`;

// The name may carry the file's own extension ("the `fixer.md` prompt").
const patternOf = ({extension, kind, name}: Phrase): string =>
  [
    `${name.map(escapeRegExp).join(NAME_GAP)}(?:${escapeRegExp(extension)})?`,
    ...kind.map(escapeRegExp),
  ].join(WORD_GAP);

type Span = {end: number; start: number};

const usesOf = (text: string, phrase: Phrase): Span[] =>
  [
    ...text.matchAll(
      new RegExp(
        // Underscores may emphasize either end, but not join a longer word.
        `(?<![a-z0-9./-]_*)${patternOf(phrase)}(?!_*[a-z0-9-])`,
        'gi'
      )
    ),
  ].map(({0: {length}, index}) => ({end: index + length, start: index}));

// A `/`, or a dot and more, makes the words part of another file's path or name.
// Only an admitting use is refused for it: a rival still takes its words.
const runsIntoPath = (text: string, {end}: Span): boolean =>
  /^_*(?:\/|\.[a-z0-9])/i.test(text.slice(end));

const wordsOf = ({kind, name}: Phrase): string =>
  ` ${[...name, ...kind].join(' ')} `;

const holds = (phrase: Phrase, run: Phrase): boolean =>
  wordsOf(phrase).includes(wordsOf(run));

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
      uses: phrases
        .flatMap((phrase) => usesOf(text, phrase))
        .filter((use) => !runsIntoPath(text, use)),
    }))
    .filter(({uses}) => uses.length > 0);

  if (named.length === 0) return false;

  const rivals = listFiles()
    .filter((other) => other !== file)
    .flatMap((other) => rivalsOf(other))
    .filter((other) => phrases.some((phrase) => holds(other, phrase)));

  return named.some(({text, uses}) => {
    const taken = rivals.flatMap((rival) => usesOf(text, rival));

    return uses.some(
      ({end, start}) =>
        !taken.some((other) => other.start <= start && other.end >= end)
    );
  });
};
