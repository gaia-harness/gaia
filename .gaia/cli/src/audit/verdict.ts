/** Reading a verdict line out of a read-only call's reply. */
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

  return text.slice(start, end);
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

/** The text after a verdict keyword's colon, or the line when it has none. */
export const verdictDetail = (line: string): string => {
  const colon = line.indexOf(':');

  return (colon === -1 ? line : line.slice(colon + 1)).trim();
};
