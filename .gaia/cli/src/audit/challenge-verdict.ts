/** Reads the verdict line out of a challenger's or a dispute's reply. */

// A verdict line may carry list or emphasis markup around its text.
const LEADING_MARKUP = new Set([' ', '\t', '*', '-', '>', '`']);
const TRAILING_MARKUP = new Set([' ', '\t', '\r', '*', '`']);

/** Whether `text` cites a `file:line`, the evidence a refute must carry where it decides a merge. */
export const citesFileLine = (text: string): boolean => /[\w./-]:\d/.test(text);

const stripMarkup = (text: string): string => {
  let start = 0;
  let end = text.length;

  while (start < end && LEADING_MARKUP.has(text.charAt(start))) start += 1;
  while (end > start && TRAILING_MARKUP.has(text.charAt(end - 1))) end -= 1;

  const stripped = text.slice(start, end);
  const trailing = text.slice(end).trimEnd();
  const closer = trailing.indexOf('`');

  // A keyword written as code (`REFUTED`:) closes its own backtick right after
  // the word, which is not a span of the detail.
  const keywordCloser =
    text.slice(0, start).includes('`') && /^[\w-]+`/.test(stripped) ? 1 : 0;
  const detailBackticks = (stripped.match(/`/g) ?? []).length - keywordCloser;

  // A reply ending in a code span keeps the backtick that closes it, and
  // nothing after it: only a backtick that closed nothing was markup around
  // the whole line.
  return detailBackticks % 2 === 1 && closer !== -1 ?
      `${stripped}${trailing.slice(0, closer + 1)}`
    : stripped;
};

// A reply that echoes the option list before answering carries lines like
// `REFUTED: <evidence>`; the placeholder is not a verdict.
const PLACEHOLDER_DETAIL = /^<[^<>]*>$/;

/** The first line of `reply` that opens with a keyword, and that keyword. */
export const findVerdict = <Keyword extends string>(
  reply: string,
  keywords: readonly Keyword[]
): undefined | {keyword: Keyword; line: string} => {
  for (const line of reply.split('\n').map(stripMarkup)) {
    const keyword = keywords.find(
      (candidate) =>
        line.startsWith(candidate) &&
        !/[\w-]/.test(line.charAt(candidate.length))
    );

    if (
      keyword !== undefined &&
      !PLACEHOLDER_DETAIL.test(
        line
          .slice(keyword.length)
          .replace(/^\s*:?\s*/, '')
          .trim()
      )
    ) {
      return {keyword, line};
    }
  }

  return undefined;
};

/**
 * The text after a verdict line's keyword and the separator that follows it;
 * empty when the line says nothing more. The result reaches the PR, so the
 * keyword itself never does.
 */
export const verdictDetail = (keyword: string, line: string): string =>
  // Only a separator right after the keyword goes: a later colon belongs to
  // a `file:line` the reply cites. A backtick goes only when it closes a
  // keyword written as code (`REFUTED`:), never when it opens a cited span.
  line
    .slice(keyword.length)
    .replace(/^[\s*]*(?:`+(?=[\s*:\-–—.,;]|$))?[\s*]*[:\-–—.,;]?\s*/, '')
    .trim();
