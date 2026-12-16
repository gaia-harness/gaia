/**
 * The quote check: each requirement the distiller keeps carries `quote`, a
 * span it copied word for word from the trusted source its `source` names, and
 * a requirement whose quote is not in that source's text is dropped. A demand
 * from a context-only issue that the distiller rewords under a trusted label
 * has no such span to quote, so the rewording no longer carries it through.
 * Its limit: a quote of a few shared words in a trusted source still passes,
 * so the brief shows each quote and tells every reader that a requirement
 * binds only as far as its quote supports it.
 */
import path from 'node:path';
import {
  ISSUE_LABEL_PATTERN,
  ISSUE_NUMBER_PATTERN,
  SOURCE_SEPARATOR_PATTERN,
} from './context-only-requirements.js';
import {MINIMUM_CUT_PIECE_CODE_POINTS} from './distiller-input.js';
import type {CaptureRow, PullRequestContext} from './distiller-input.js';
import type {Effects} from './effects.js';
import type {Requirement} from './state.js';

/** A distilled requirement with the span it quotes from its source. */
export type QuotedRequirement = Requirement & {quote?: string};

/** Why the quote check drops a requirement; never the quote itself. */
export type QuoteDrop = {
  id: string;
  reason:
    'no quote' | 'quote not in its source' | 'quote too short' | QuoteRedaction;
};

/** Why the secret check redacted a quote, which drops its requirement. */
export type QuoteRedaction =
  'quote held a secret' | 'quote not checked for a secret';

export type QuoteSources = {
  context: PullRequestContext;
  /** Reads a repository file a `file <path>` label names; undefined when absent. */
  readRepositoryFile: (relativePath: string) => string | undefined;
  rows: readonly CaptureRow[];
};

// A local `git show` of one blob; past this the file is treated as unreadable.
const GIT_SHOW_TIMEOUT_SECONDS = 30;

// A quote shorter than this many words is too likely to sit in any trusted
// source by chance, unless it is that source's whole text (a terse prompt).
const MINIMUM_QUOTE_WORDS = 3;

const isWhitespace = (character: string): boolean => /\s/u.test(character);

/** Whitespace runs collapsed to one space, trimmed. */
const collapseWhitespace = (text: string): string =>
  text.replaceAll(/\s+/gu, ' ').trim();

/** One line, as `brief.md` prints a requirement: U+0085 is a break `\s` misses. */
export const oneLine = (text: string): string =>
  collapseWhitespace(text.replaceAll('\u0085', ' '));

// A distiller copying a span may straighten typographic quotes and dashes,
// compose or decompose a character, or change a letter's case; none of those
// changes what the words say. NFKD, not NFKC: composition joins code points,
// while decomposition folds each one alone as its text would, but for the
// order of stacked marks, which `fold` restores. A code point lowercased
// alone never gets the final sigma, so both sigmas fold to one.
const foldCodePoint = (codePoint: string): string =>
  codePoint
    .normalize('NFKD')
    .replaceAll(/[‘’‚‛′]/gu, "'")
    .replaceAll(/[“”„‟″]/gu, '"')
    .replaceAll(/[\u2010\u2011\u2012\u2013\u2014\u2015]/gu, '-')
    .toLowerCase()
    .replaceAll('ς', 'σ');

/**
 * A text folded for the match, whitespace collapsed and trimmed. For each
 * offset of `text` other than a collapsed space, and for its end,
 * `rawOffsets` holds the offset of the raw code point it came from and
 * `runStarts` the code-point offset where the raw run without whitespace
 * holding that code point starts.
 */
type Folding = {rawOffsets: number[]; runStarts: number[]; text: string};

// One code point at a time, so each folded offset maps back to the raw text,
// the text whose code points the distiller input cuts: folding can make a run
// longer or put a space inside it (U+00A8 folds to a space and a combining
// diaeresis), and a cut can fall inside a grapheme cluster.
const fold = (text: string): Folding => {
  const folding: Folding = {rawOffsets: [], runStarts: [], text: ''};
  let raw = 0;
  let runStart = 0;
  let spaceAt: number | undefined;

  // Each UTF-16 unit of `character` maps to the raw offset `from`.
  const append = (character: string, from: number): void => {
    const units = {length: character.length};

    folding.text += character;
    folding.rawOffsets.push(...Array.from(units, () => from));
    folding.runStarts.push(...Array.from(units, () => runStart));
  };

  // A whitespace run becomes one space, written only before the next
  // character, so the text is trimmed too.
  const take = (character: string): void => {
    if (isWhitespace(character)) {
      if (folding.text !== '') spaceAt ??= raw;

      return;
    }
    if (spaceAt !== undefined) append(' ', spaceAt);
    spaceAt = undefined;
    append(character, raw);
  };

  for (const codePoint of text) {
    for (const character of foldCodePoint(codePoint)) take(character);
    raw += 1;
    if (isWhitespace(codePoint)) runStart = raw;
  }
  folding.rawOffsets.push(raw);
  folding.runStarts.push(runStart);
  // Decomposing decomposed text only puts stacked marks in canonical order,
  // so the length holds, and the offset of every character but a moved mark.
  folding.text = folding.text.normalize('NFD');

  return folding;
};

// Word segmentation, not spaces, finds words, so a script written without
// spaces between words (Chinese, Japanese, Thai) is counted and bounded too.
const WORDS = new Intl.Segmenter(undefined, {granularity: 'word'});

const GRAPHEMES = new Intl.Segmenter(undefined, {granularity: 'grapheme'});

/** A folded source text with the offsets where its words start and end. */
type FoldedText = Folding & {ends: Set<number>; starts: Set<number>};

/** A word of a folded text, by its offsets in that text. */
type Word = {end: number; start: number};

// Folded text is decomposed, and word segmentation misreads a voiced kana
// split from its mark, so it reads a copy composed one grapheme cluster at a
// time. A cluster left as it is maps every offset back, since a word can end
// inside one that joins a following space (an Arabic number sign); one that
// composes maps back only its edges, so a word ending inside it is lost.
const words = (folded: string): Word[] => {
  const foldedOffsets = new Map<number, number>();
  let composed = '';

  for (const {index, segment} of GRAPHEMES.segment(folded)) {
    const composedSegment = segment.normalize('NFC');
    const mapped = composedSegment === segment ? segment.length : 1;

    for (let unit = 0; unit < mapped; unit += 1) {
      foldedOffsets.set(composed.length + unit, index + unit);
    }
    composed += composedSegment;
  }
  foldedOffsets.set(composed.length, folded.length);

  return [...WORDS.segment(composed)].flatMap(
    ({index, isWordLike, segment}) => {
      const start = foldedOffsets.get(index);
      const end = foldedOffsets.get(index + segment.length);

      return isWordLike === true && start !== undefined && end !== undefined ?
          [{end, start}]
        : [];
    }
  );
};

const foldedText = (text: string): FoldedText => {
  const folding = fold(text);
  const found = words(folding.text);

  return {
    ...folding,
    ends: new Set(found.map(({end}) => end)),
    starts: new Set(found.map(({start}) => start)),
  };
};

// A line the distiller input cut where its source has no whitespace reaches
// the quote as a space the source lacks: a phantom. A cut falls only after a
// whole piece with no whitespace, so a phantom can sit only where the source's
// raw run before it, since its last whitespace or the quote's last phantom, is
// that long.
const canBeCut = (
  source: Folding,
  at: number,
  lastPhantom: number
): boolean => {
  const raw = source.rawOffsets[at] ?? 0;

  // The input cuts between raw code points, never inside what one folds to.
  if (raw === source.rawOffsets[at - 1]) return false;

  const runStart = Math.max(source.runStarts[at] ?? raw, lastPhantom);

  return raw - runStart >= MINIMUM_CUT_PIECE_CODE_POINTS;
};

/**
 * Where `quote` aligned from `start` ends in `source`, or undefined when it
 * does not align: equal characters advance both, a quote space facing a
 * source character other than a space where a cut can fall is a phantom and
 * advances the quote alone, and every source space needs a quote space.
 * Removing spaces from the source instead would let word segmentation draw a
 * word across the join.
 */
const alignedEnd = (
  source: Folding,
  quote: string,
  start: number
): number | undefined => {
  let lastPhantom = 0;
  let at = start;

  for (const character of quote) {
    if (source.text.startsWith(character, at)) {
      at += character.length;
    } else if (character === ' ' && canBeCut(source, at, lastPhantom)) {
      lastPhantom = source.rawOffsets[at] ?? 0;
    } else {
      return undefined;
    }
  }

  return at;
};

/** The span of `source` that `quote` aligns to without starting or ending inside a word. */
const wholeSpan = (source: FoldedText, quote: string): string | undefined => {
  const quoteWords = words(quote);
  const startsWithWord = quoteWords[0]?.start === 0;
  const endsWithWord = quoteWords.at(-1)?.end === quote.length;
  const first = quote.codePointAt(0);

  if (first === undefined) return undefined;

  const firstCharacter = String.fromCodePoint(first);

  for (
    let start = source.text.indexOf(firstCharacter);
    start !== -1;
    start = source.text.indexOf(firstCharacter, start + 1)
  ) {
    const end = alignedEnd(source, quote, start);
    const isWhole =
      end !== undefined &&
      (!startsWithWord || source.starts.has(start)) &&
      (!endsWithWord || source.ends.has(end));

    if (isWhole) return source.text.slice(start, end);
  }

  return undefined;
};

const ROW_LABEL_PATTERN = /^(prompt|answer|message)\b/i;
const FILE_LABEL_PATTERN = /^file (.+)$/i;

// What a distiller may wrap around a path or append to it: backticks or
// quotes, a `:line` or `:start-end` suffix, an `#anchor`.
const pathOf = (labelled: string): string => {
  const unwrapped = labelled
    .trim()
    .replace(/^[`'"]/u, '')
    .replace(/[`'"]$/u, '')
    .replace(/:\d+(?:-\d+)?$/u, '');
  // A `#` that opens a file name, as in `#12-notes.md`, is part of the name.
  const anchor = unwrapped.indexOf('#', unwrapped.lastIndexOf('/') + 2);

  return anchor === -1 ? unwrapped : unwrapped.slice(0, anchor);
};

const issueText = (issue: PullRequestContext['issues'][number]): string =>
  `${issue.title}\n${issue.body}`;

const rowTexts = (row: CaptureRow): readonly string[] =>
  row.userTexts ?? [row.text];

/**
 * The trusted texts one source label names. A label the distiller prompt does
 * not define names every capture, the PR description and every writer issue:
 * only a run with no context-only issue keeps such a label (context-only
 * requirements drop it otherwise), and there all of those are trusted.
 */
const textsOf = (label: string, sources: QuoteSources): string[] => {
  const {context, readRepositoryFile, rows} = sources;
  const writerIssues = context.issues.filter(
    (issue) => issue.isRequirementSource
  );
  const rowKind = ROW_LABEL_PATTERN.exec(label)?.[1]?.toLowerCase();

  if (rowKind !== undefined) {
    return rows.filter((row) => row.kind === rowKind).flatMap(rowTexts);
  }
  if (/^pr description$/i.test(label)) return [context.description];

  const file = FILE_LABEL_PATTERN.exec(label)?.[1];

  if (file !== undefined) {
    const text = readRepositoryFile(pathOf(file));

    return text === undefined ? [] : [text];
  }

  if (ISSUE_LABEL_PATTERN.test(label)) {
    const named = new Set(
      [...label.matchAll(ISSUE_NUMBER_PATTERN)].map(([, number]) =>
        Number(number)
      )
    );

    return writerIssues
      .filter((issue) => named.has(issue.number))
      .map(issueText);
  }

  return [
    ...rows.flatMap(rowTexts),
    context.description,
    ...writerIssues.map(issueText),
  ];
};

/**
 * Reads `relativePath` as the audited head's commit holds it. Only a tracked
 * file counts: an ignored one, such as the run's own files, can hold
 * context-only text word for word. A path that leaves the root is refused.
 */
export const trackedFileReader =
  (effects: Effects, root: string) =>
  (relativePath: string): string | undefined => {
    const relative = path.relative(root, path.resolve(root, relativePath));
    const isOutside =
      relative === '' || relative.startsWith('..') || path.isAbsolute(relative);

    if (isOutside) return undefined;

    const shown = effects.run(
      'git',
      ['-C', root, 'show', `HEAD:${relative.split(path.sep).join('/')}`],
      {cwd: root, timeoutSeconds: GIT_SHOW_TIMEOUT_SECONDS}
    );

    return shown.exitCode === 0 ? shown.stdout : undefined;
  };

/**
 * Keeps each requirement whose quote appears, as whole words, in the text of
 * a source its `source` names, and reports every other one with its reason.
 */
export const withQuotedSources = (
  requirements: readonly QuotedRequirement[],
  sources: QuoteSources
): {dropped: QuoteDrop[]; kept: QuotedRequirement[]} => {
  const foldedByLabel = new Map<string, FoldedText[]>();

  const foldedTextsOf = (label: string): FoldedText[] => {
    const cached = foldedByLabel.get(label);

    if (cached !== undefined) return cached;

    const texts = textsOf(label, sources).map(foldedText);

    foldedByLabel.set(label, texts);

    return texts;
  };

  const dropReason = ({
    quote = '',
    source,
  }: QuotedRequirement): QuoteDrop['reason'] | undefined => {
    const folded = fold(quote).text;

    const quoteWordCount = words(folded).length;

    if (quoteWordCount === 0) return 'no quote';

    const texts = source
      .trim()
      .split(SOURCE_SEPARATOR_PATTERN)
      .flatMap((label) => foldedTextsOf(label.trim()));

    let span: string | undefined;

    for (const text of texts) {
      span = wholeSpan(text, folded);

      if (span !== undefined) break;
    }

    if (span === undefined) return 'quote not in its source';

    // The source's words, not the quote's: a phantom space splits no word.
    const isLongEnough =
      words(span).length >= MINIMUM_QUOTE_WORDS ||
      texts.some((text) => alignedEnd(text, folded, 0) === text.text.length);

    return isLongEnough ? undefined : 'quote too short';
  };
  const kept: QuotedRequirement[] = [];
  const dropped: QuoteDrop[] = [];

  for (const requirement of requirements) {
    const reason = dropReason(requirement);

    if (reason === undefined) kept.push(requirement);
    else dropped.push({id: requirement.id, reason});
  }

  return {dropped, kept};
};
