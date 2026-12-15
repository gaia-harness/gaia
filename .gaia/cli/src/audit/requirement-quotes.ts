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

/** Whitespace runs collapsed to one space, trimmed. */
export const collapseWhitespace = (text: string): string =>
  text.replaceAll(/\s+/gu, ' ').trim();

/** One line, as `brief.md` prints a requirement: U+0085 is a break `\s` misses. */
export const oneLine = (text: string): string =>
  collapseWhitespace(text.replaceAll('\u0085', ' '));

// Scripts written without spaces between words. The distiller input breaks a
// long line where it must, so a copied span can hold a break its source lacks.
const SPACELESS = String.raw`[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}]`;
const SPACELESS_GAP = new RegExp(`(?<=${SPACELESS}) (?=${SPACELESS})`, 'gu');

// A distiller copying a span may straighten typographic quotes and dashes or
// change a letter's case; none of those changes what the words say.
const foldForMatch = (text: string): string =>
  collapseWhitespace(
    text
      .normalize('NFKC')
      .replaceAll(/[‘’‚‛′]/gu, "'")
      .replaceAll(/[“”„‟″]/gu, '"')
      .replaceAll(/[\u2010\u2011\u2012\u2013\u2014\u2015]/gu, '-')
      .toLowerCase()
  );

// Word segmentation, not spaces, finds words, so a script written without
// spaces between words (Chinese, Japanese, Thai) is counted and bounded too.
const WORDS = new Intl.Segmenter(undefined, {granularity: 'word'});

/** A folded source text with the offsets where its words start and end. */
type FoldedText = {ends: Set<number>; starts: Set<number>; text: string};

const words = (text: string): Intl.SegmentData[] =>
  [...WORDS.segment(text)].filter(({isWordLike}) => isWordLike === true);

const foldedText = (text: string): FoldedText => {
  const folded = foldForMatch(text);
  const found = words(folded);

  return {
    ends: new Set(found.map(({index, segment}) => index + segment.length)),
    starts: new Set(found.map(({index}) => index)),
    text: folded,
  };
};

/** Whether `quote` occurs in `source` without starting or ending inside a word. */
const containsWhole = (source: FoldedText, quote: string): boolean => {
  const quoteWords = words(quote);
  const startsWithWord = quoteWords[0]?.index === 0;
  const last = quoteWords.at(-1);
  const endsWithWord =
    last !== undefined && last.index + last.segment.length === quote.length;

  for (
    let at = source.text.indexOf(quote);
    at !== -1;
    at = source.text.indexOf(quote, at + 1)
  ) {
    const isStartWhole = !startsWithWord || source.starts.has(at);
    const isEndWhole = !endsWithWord || source.ends.has(at + quote.length);

    if (isStartWhole && isEndWhole) return true;
  }

  return false;
};

// A break the input added inside a spaceless-script line survives in the
// quote as a space, so a quote not found as copied is tried again without
// such spaces. Only the quote loses them: joining the source across its own
// spaces lets word segmentation draw a word across the join.
const foundForm = (
  texts: readonly FoldedText[],
  quote: string
): string | undefined => {
  const joined = quote.replaceAll(SPACELESS_GAP, '');
  const forms = joined === quote ? [quote] : [quote, joined];

  return forms.find((form) => texts.some((text) => containsWhole(text, form)));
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
    const folded = foldForMatch(quote);

    const quoteWordCount = words(folded).length;

    if (quoteWordCount === 0) return 'no quote';

    const texts = source
      .trim()
      .split(SOURCE_SEPARATOR_PATTERN)
      .flatMap((label) => foldedTextsOf(label.trim()));

    const found = foundForm(texts, folded);

    if (found === undefined) return 'quote not in its source';

    const isLongEnough =
      quoteWordCount >= MINIMUM_QUOTE_WORDS ||
      texts.some(({text}) => text === found);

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
