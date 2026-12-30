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
import {fold, foldedText, words} from './quote-folding.js';
import type {FoldedText, Folding} from './quote-folding.js';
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

/** Whitespace runs collapsed to one space, trimmed. */
const collapseWhitespace = (text: string): string =>
  text.replaceAll(/\s+/gu, ' ').trim();

/** One line, as `brief.md` prints a requirement: U+0085 is a break `\s` misses. */
export const oneLine = (text: string): string =>
  collapseWhitespace(text.replaceAll('\u0085', ' '));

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

// A quote's characters, with a stack of marks a space splits as one piece: the
// space keeps the marks on its two sides from being put in order together.
const quotePieces = (quote: string): readonly string[] =>
  quote.match(/(?<!\p{M})\p{M}+ \p{M}+|[\s\S]/gu) ?? [];

/**
 * Where a quote's `pieces` aligned from `start` end in `source`, or undefined
 * when they do not align: equal pieces advance both, a quote space facing a
 * source character other than a space where a cut can fall is a phantom and
 * advances the quote alone (a stack of marks it splits is matched whole, in
 * canonical order), and every source space needs a quote space.
 * Removing spaces from the source instead would let word segmentation draw a
 * word across the join.
 */
const alignedEnd = (
  source: Folding,
  pieces: readonly string[],
  start: number
): number | undefined => {
  let lastPhantom = 0;
  let at = start;

  for (const piece of pieces) {
    if (source.text.startsWith(piece, at)) {
      at += piece.length;
    } else if (piece.includes(' ')) {
      const [before = '', after = ''] = piece.split(' ');
      const stack = `${before}${after}`.normalize('NFD');
      const cut = at + before.length;

      if (
        !source.text.startsWith(stack, at) ||
        !canBeCut(source, cut, lastPhantom)
      ) {
        return undefined;
      }

      lastPhantom = source.rawOffsets[cut] ?? 0;
      at += stack.length;
    } else {
      return undefined;
    }
  }

  return at;
};

// A joiner or other format character is split off by a cut as a mark is.
const ENDS_IN_SPLIT_MARKS = / [\p{M}\p{Cf}]+$/u;

// Word segmentation starts no word on most of these (a few format characters,
// such as U+070F, count as digits or letters), so `startsWithWord` is usually
// false for a quote opening with one and cannot show that it starts inside a
// source word.
const STARTS_WITH_MARK = /^[\p{M}\p{Cf}]/u;

const STARTS_WITH_COMBINING_MARK = /^\p{M}/u;

const endsWithWord = (text: string): boolean =>
  words(text).at(-1)?.end === text.length;

/** The span of `source` that `quote` aligns to, where neither edge falls inside a source word. */
const wholeSpan = (source: FoldedText, quote: string): string | undefined => {
  const startsWithWord = words(quote)[0]?.start === 0;
  const quoteEndsWithWord = endsWithWord(quote);
  const endsInSplitMarks = ENDS_IN_SPLIT_MARKS.test(quote);
  const pieces = quotePieces(quote);
  const first = quote.codePointAt(0);

  if (first === undefined) return undefined;

  const firstCharacter = String.fromCodePoint(first);

  for (
    let start = source.text.indexOf(firstCharacter);
    start !== -1;
    start = source.text.indexOf(firstCharacter, start + 1)
  ) {
    const end = alignedEnd(source, pieces, start);

    if (end !== undefined) {
      const span = source.text.slice(start, end);
      // A phantom before the quote's last marks takes them out of their word.
      const mustEndWord =
        quoteEndsWithWord || (endsInSplitMarks && endsWithWord(span));
      // A leading mark must open a source run, or it belongs to the word before.
      const isStartWhole =
        source.starts.has(start) ||
        (STARTS_WITH_MARK.test(quote) ?
          start === 0 || source.text[start - 1] === ' '
        : !startsWithWord);
      // A quote can open or close on punctuation in a word, as in `3.5`.
      const isWhole =
        isStartWhole &&
        !source.interiors.has(start) &&
        !source.interiors.has(end) &&
        // A mark left behind changes its character: folded `≠` is `=` and a stroke.
        // Two UTF-16 units are enough to read one astral mark.
        !STARTS_WITH_COMBINING_MARK.test(source.text.slice(end, end + 2)) &&
        (!mustEndWord || source.ends.has(end));

      if (isWhole) return span;
    }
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
 * requirements drop it otherwise), and there all of those are trusted. The
 * description reaches this check without its design choices, and as an empty
 * text when the caller asks what the other sources state.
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
 * Keeps each requirement whose quote passes the quote check, and reports every
 * other one with its reason.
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
      texts.some(
        (text) => alignedEnd(text, quotePieces(folded), 0) === text.text.length
      );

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
