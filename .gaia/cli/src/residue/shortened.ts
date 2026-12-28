/** The characters a row shows of one finding's impact, about, unless told fewer. */
const SHOWN_CHARACTERS = 3000;

// What a cut must notice: a backslash escape, a stray run of backticks or an
// entity, which it moves past, and a code span, which it closes and opens
// again. Read from the left, so an escaped backtick opens no span and does not
// hide the one right after it.
const PARTS = String.raw`\\.|(\x60+)(?!\x60).+?(?<!\x60)\1(?!\x60)|\x60+|&#?\w{1,31};`;

/** The code span, stray backticks, escape or entity that `at` falls inside, if any. */
const partAt = (
  text: string,
  at: number
): undefined | {end: number; fence: string; start: number} => {
  for (const {0: part, 1: fence = '', index} of text.matchAll(
    // eslint-disable-next-line sonarjs/super-linear-regex -- only hundreds of stray backtick runs, each of another length, are slow, and a scanner by hand would be longer than this file
    new RegExp(PARTS, 'gu')
  )) {
    if (index >= at) return undefined;

    const end = index + part.length;

    if (end > at) return {end, fence, start: index};
  }

  return undefined;
};

const isInsidePair = (text: string, at: number): boolean =>
  (text[at - 1] === '`' && text[at] === '`') ||
  (text.codePointAt(at - 1) ?? 0) > 0xff_ff;

// Outside a code span a tag would open, and its closing tag may be cut away.
const withoutTags = (text: string): string =>
  text.replaceAll(new RegExp(`${PARTS}|<`, 'gu'), (part) =>
    part === '<' ? '&lt;' : part
  );

/**
 * One-line Markdown cut to about `limit` characters: its start and its end,
 * around a note of how much is left out. A code span the cut falls in is
 * closed before the note and opened again after it. Text that fits is
 * returned as it is.
 */
export const shortened = (text: string, limit = SHOWN_CHARACTERS): string => {
  if (text.length <= limit) return text;

  let headEnd = limit / 2;
  let tailStart = text.length - limit / 2;

  // Never inside a run of backticks, which would leave a fence of another length.
  while (isInsidePair(text, headEnd)) headEnd -= 1;
  while (isInsidePair(text, tailStart)) tailStart += 1;

  const headPart = partAt(text, headEnd);
  const tailPart = partAt(text, tailStart);
  const headFence = headPart?.fence ?? '';
  const tailFence = tailPart?.fence ?? '';

  if (headPart !== undefined && headFence === '') headEnd = headPart.start;
  if (tailPart !== undefined && tailFence === '') tailStart = tailPart.end;

  const head = text.slice(0, headEnd).trimEnd();
  const tail = text.slice(tailStart).trimStart();
  const leftOut = tailStart - headEnd;

  return [
    withoutTags(headFence === '' ? head : `${head} ${headFence}`),
    `[... ${leftOut} characters left out ...]`,
    withoutTags(tailFence === '' ? tail : `${tailFence} ${tail}`),
  ].join(' ');
};
