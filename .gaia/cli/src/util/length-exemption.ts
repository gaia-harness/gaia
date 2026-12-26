/**
 * The comments that exempt a harness file from a length limit until it is
 * split. The audit writes them on a file its own fix left over the limit
 * (`src/audit/fix-exempt.ts`), and the line-limit rules read them
 * (`src/fitness/rules/line-limit.ts`).
 */

/** The name both comments hold, to search for them by. */
export const EXEMPTION_NAME = 'gaia-line-limit';

/** What a marker comment says, the same in every comment style. */
const LENGTH_MARKER = `${EXEMPTION_NAME}: exempt until this file is split`;

/** The whole comment that exempts a TypeScript file from ESLint's `max-lines`: the reason tells it apart from one a person wrote. */
export const LINT_EXEMPTION = `/* eslint-disable max-lines -- ${EXEMPTION_NAME}: this file is due a split */`;

/** The two length limits a harness file is held to. */
export const LENGTH_LIMITS = ['harness', 'lint'] as const;

export type LengthLimit = (typeof LENGTH_LIMITS)[number];

// Both comments go on the first line, or below a shebang, and above each other.
// Text further down is a fixture or a message that spells one.
const HEAD_LINES = 3;

const SLASH_COMMENT_FILE = /\.(?:[cm]?js|tsx?)$/;

const headOf = (text: string): string[] =>
  text.split('\n', HEAD_LINES).map((line) => line.trimEnd());

/** Whether `text` holds the marker that exempts it from the harness line limit. */
export const isMarkedExempt = (text: string): boolean =>
  headOf(text).some(
    (line) => line === `// ${LENGTH_MARKER}` || line === `# ${LENGTH_MARKER}`
  );

/** Whether `text` holds the `max-lines` exemption the audit writes. */
export const isLintExempt = (text: string): boolean =>
  headOf(text).includes(LINT_EXEMPTION);

export const isExemptFrom = (text: string, limit: LengthLimit): boolean =>
  limit === 'harness' ? isMarkedExempt(text) : isLintExempt(text);

/** `text` with the comment that exempts `file` from `limit` at its top. */
export const withExemption = (
  text: string,
  file: string,
  limit: LengthLimit
): string => {
  const marker = `${SLASH_COMMENT_FILE.test(file) ? '//' : '#'} ${LENGTH_MARKER}`;
  const comment = limit === 'harness' ? marker : LINT_EXEMPTION;
  const start = text.startsWith('#!') ? text.indexOf('\n') + 1 : 0;

  return `${text.slice(0, start)}${comment}\n${text.slice(start)}`;
};

const withoutHeadLines = (
  text: string,
  isDropped: (line: string) => boolean
): string =>
  text
    .split('\n')
    .filter((line, index) => index >= HEAD_LINES || !isDropped(line))
    .join('\n');

/** `text` without the comment that exempts it from `limit`. */
export const withoutExemption = (text: string, limit: LengthLimit): string =>
  withoutHeadLines(text, (line) => isExemptFrom(line, limit));

/** `text` without either comment, so neither counts toward a length. */
export const withoutExemptions = (text: string): string =>
  withoutHeadLines(text, (line) => isMarkedExempt(line) || isLintExempt(line));
