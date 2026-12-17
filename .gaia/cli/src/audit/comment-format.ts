/** Text helpers the audit comment's sections share. */
import type {AuditSummary} from './comment.js';
import type {Finding} from './state.js';
import {isSpecialistRoute} from './state.js';

const SECONDS_PER_HOUR = 3600;

const SECONDS_PER_MINUTE = 60;

export const money = (dollars: number): string => `$${dollars.toFixed(2)}`;

const twoDigits = (value: number): string => String(value).padStart(2, '0');

/** `4m10s` under an hour, `1h22m` from an hour up. */
export const duration = (seconds: number): string =>
  seconds >= SECONDS_PER_HOUR ?
    `${Math.floor(seconds / SECONDS_PER_HOUR)}h${twoDigits(Math.floor((seconds % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE))}m`
  : `${Math.floor(seconds / SECONDS_PER_MINUTE)}m${twoDigits(seconds % SECONDS_PER_MINUTE)}s`;

/**
 * Model-written text that cannot open or close an HTML comment or a fold: a
 * comment would forge or swallow a marker, and a `</details>` would end the
 * row's fold early, on GitHub and in the residue reader.
 */
export const defuseMarkup = (text: string): string =>
  text
    .replaceAll('<!--', '<!- -')
    .replaceAll('-->', '- ->')
    // The HTML parser ends a comment at `--!>` too.
    .replaceAll('--!>', '- -!>')
    // `pre`, `script`, `style` and `textarea` open a CommonMark HTML block
    // that runs to its closing tag, swallowing the rows after it.
    .replaceAll(/<(?=\/?(?:details|pre|script|style|textarea)\b)/gi, '< ');

/** Text safe inside one Markdown table cell. */
export const cell = (text: string): string =>
  defuseMarkup(text)
    .replaceAll('|', String.raw`\|`)
    .replaceAll(/\s+/g, ' ')
    .trim();

/** Text safe inside one list item: no pipe escape, which a code span would show. */
/**
 * A finding's `path:line` as the comment's rows show it; a finding with no
 * file or line reads `-:0`, as its leftover row does.
 */
export const rowLocation = ({
  file,
  line,
}: Pick<Finding, 'file' | 'line'>): string => `${file || '-'}:${line ?? 0}`;

export const listText = (text: string): string =>
  defuseMarkup(text).replaceAll(/\s+/g, ' ').trim();

/**
 * A Markdown code span around `text`, fenced longer than any backtick run
 * inside it and padded so a backtick at either end is not read as the fence.
 */
export const codeSpan = (text: string): string => {
  const longestRun = Math.max(
    0,
    ...(text.match(/`+/g) ?? []).map((run) => run.length)
  );

  if (longestRun === 0) return `\`${text}\``;

  const fence = '`'.repeat(longestRun + 1);

  return `${fence} ${text} ${fence}`;
};

/**
 * A stop reason closing a sentence: a run of periods or ellipses becomes one
 * period, and a question or exclamation keeps its own mark, also when a
 * closing quote or bracket follows it.
 */
export const asSentenceEnd = (reason: string): string => {
  const text = reason.trim() || 'no reason was recorded';
  const stripped = text.replace(/(?<![.…])[.…]+$/, '') || text;

  return /[!.?…]["')\]’”]*$/.test(stripped) ? stripped : `${stripped}.`;
};

export const plural = (count: number, word: string): string =>
  `${count} ${word}${count === 1 ? '' : 's'}`;

/** `a`, `a and b`, `a, b, and c`. */
export const listAnd = (items: readonly string[]): string =>
  items.length <= 2 ?
    items.join(' and ')
  : `${items.slice(0, -1).join(', ')}, and ${items.at(-1) ?? ''}`;

/** `text` with its first letter upper-cased. */
export const capitalized = (text: string): string =>
  `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/**
 * A model id as a person reads it: `claude-sonnet-5-5` is `Sonnet 5.5`. An
 * id that does not parse prints as recorded.
 */
export const modelDisplayName = (id: string): string => {
  const match = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(id);

  if (match === null) return id;

  const [, family = '', major = '', minor] = match;
  const version = minor === undefined ? major : `${major}.${minor}`;

  return `${capitalized(family)} ${version}`;
};

/** The specialist audit ran, or was asked for and the run stopped before routing. */
export const isSpecialistAudit = (summary: AuditSummary): boolean =>
  isSpecialistRoute(summary.route) ||
  (summary.route === 'none' && summary.isSpecialistRequested);

/** The audit a run line names: the full loop, the specialist audit, or the default. */
export const auditLabel = (
  summary: AuditSummary
): 'default' | 'loop' | 'specialist' => {
  if (summary.route === 'loop') return 'loop';

  if (summary.route === 'none' && summary.isLoopRequested === true) {
    return 'loop';
  }

  return isSpecialistAudit(summary) ? 'specialist' : 'default';
};

export const totalCost = (summary: AuditSummary): number =>
  summary.pricedCalls.reduce((sum, call) => sum + call.costUsd, 0);

// Abbreviations whose period does not end a sentence.
const ABBREVIATIONS = new Set(['cf', 'e.g', 'etc', 'i.e', 'vs']);

// A period, `!` or `?` ends a sentence when a space and a new sentence's
// opening follow it, and the word before it is no abbreviation.
const endsSentence = (text: string, index: number): boolean => {
  if (!/^ [\da-z`'"(*[]/i.test(text.slice(index + 1, index + 3))) {
    return false;
  }

  const word = text
    .slice(text.lastIndexOf(' ', index) + 1, index)
    .replace(/^["'(*[]+/, '');

  return !ABBREVIATIONS.has(word.toLowerCase());
};

/**
 * The first sentence of model-written text, never broken inside a code span.
 * Text with no sentence break is returned whole.
 */
export const firstSentence = (text: string): string => {
  const flat = text.replaceAll(/\s+/g, ' ').trim();
  let isInCode = false;

  for (let index = 0; index < flat.length; index += 1) {
    const character = flat[index] ?? '';

    // A backtick with no closer opens no span, so it stops no later break.
    if (character === '`') {
      isInCode = !isInCode && flat.includes('`', index + 1);
    }

    if (!isInCode && '.!?'.includes(character) && endsSentence(flat, index)) {
      return flat.slice(0, index + 1);
    }
  }

  return flat;
};
