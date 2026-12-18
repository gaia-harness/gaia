/**
 * Pure attribution core for audit residue recorded in a pull-request body:
 * which headings are canonical, where one entry unit ends and the next
 * begins, and which dedup keys count.
 *
 * No I/O lives here: the caller supplies a body string and gets back the
 * attribution. The recognizer literals and the key grammar are injectable
 * values rather than inlined constants, so a test can mutate one predicate
 * without editing this module.
 *
 * # The three populations, and why they partition the units
 *
 * Every entry unit beneath a canonical heading lands in exactly one of
 * `entries`, `malformed`, or `keyless`, so a consumer can rebuild one tuple
 * per unit.
 *
 * - `keyless` is a unit carrying no match of the key grammar anywhere within
 *   it.
 * - `malformed` is a unit whose key MATCHES the key grammar but whose fields
 *   fail validation (an absolute or traversal path, a line outside the
 *   bounds). Such a unit counts as keyed; the entry is withheld and the
 *   reason is reported rather than the key dropped.
 * - `entries` is everything else.
 *
 * A near-miss key that fails the grammar (no `v1` token) is therefore NOT
 * malformed: it is not a key at all, so its unit is keyless. `parseKey` still
 * refuses such a key with its own reason for a caller holding one from
 * elsewhere.
 */
import {asSentenceEnd} from '../audit/comment-format.js';
import {REASON_TAGS} from '../audit/reason-tags.js';
import {KEY_PATTERN, parseKey} from './key.js';
import type {ResidueKey} from './key.js';
import {FOLDED_DETAIL_CLOSE, lookRowFailureMode} from './left-row.js';

export type {ResidueKey} from './key.js';

/**
 * The residuals heading, current spelling first, then each older one. The
 * summary comment writes the first one level down; merged pull request bodies
 * keep the older one, which every reader and the PR review's strip still
 * accept. This list and the pull request body script's list it copies are the
 * only shipped places an older spelling may remain.
 */
// sanctioned copy of .gaia/scripts/pr-body-sections-lib.sh#PR_BODY_HEADINGS_RESIDUALS
export const RESIDUALS_HEADINGS = [
  '## Residuals (found, not fixed)',
  '## Accepted residuals (recorded, not fixed)',
] as const;

export const [CANON_RESIDUALS] = RESIDUALS_HEADINGS;

/** Whether `heading`, trimmed, is any spelling of the residuals heading. */
export const isResidualsHeading = (heading: string): boolean =>
  (RESIDUALS_HEADINGS as readonly string[]).includes(heading);

/** The full loop's deferred findings: tracked work, due on merge. */
export const CANON_DEFER = '## Deferred (tracked)';

/** The fold an older audit leftover row put its whole summary in. */
const FOLDED_DETAIL_OPEN = '<details><summary>Full finding</summary>';

/** The fold an older left-in-the-code row put its impact and suggested fix in. */
const ROW_DETAIL_OPEN = '<details><summary>Details</summary>';

// Neither fold tag holds a regular-expression metacharacter.
const FOLDED_DETAIL_PATTERN = new RegExp(
  String.raw`${FOLDED_DETAIL_OPEN}([\s\S]*?)${FOLDED_DETAIL_CLOSE}`
);
const ROW_DETAIL_PATTERN = new RegExp(
  String.raw`${ROW_DETAIL_OPEN}([\s\S]*?)${FOLDED_DETAIL_CLOSE}`
);

export const CANON_WAIVE =
  '## Out-of-scope machinery findings (recorded, not filed)';

export type AttributedEntry = {
  disposition: ResidueDisposition;
  failure_mode: string;
  key: ResidueKey;
  raw_key: string;
  unit_start_line: number;
};

export type AttributionPredicates = {
  canonDefer: string;
  canonResiduals: (heading: string) => boolean;
  canonWaive: string;
  keyPattern: RegExp;
};

export type AttributionResult = {
  entries: AttributedEntry[];
  keyless: KeylessUnit[];
  keyless_count: number;
  malformed: MalformedKey[];
};

export type MalformedKey = {
  disposition: ResidueDisposition;
  raw_key: string;
  reason: string;
  unit_start_line: number;
};

export type ResidueDisposition = 'accept' | 'defer' | 'waive';

type KeylessUnit = {
  disposition: ResidueDisposition;
  unit_start_line: number;
};

const DEFAULT_PREDICATES: AttributionPredicates = {
  canonDefer: CANON_DEFER,
  canonResiduals: isResidualsHeading,
  canonWaive: CANON_WAIVE,
  keyPattern: KEY_PATTERN,
};

// A Markdown heading and a top-level bullet, with POSIX `[[:space:]]` spelled
// out member by member. A line never carries its own newline, but the class is
// reproduced whole. `\d` is ASCII digits under every flag, the same set as
// `[0-9]`.
const HEADING_PATTERN = /^#{1,6}[\t\n\v\f\r ]/;
const TOP_BULLET_PATTERN = /^(?:[-*+]|\d{1,9}[.)])[\t\n\v\f\r ]/;
// A comment body may not contain another opener, so a code span quoting a
// bare `<!--` ahead of a real comment cannot start a match that runs on to the
// real comment's closer and deletes the prose between them. A comment wrapped
// whole in a code span takes its backticks with it: the first alternative
// consumes both backticks, and the second matches a bare comment. A backtick opens
// the wrapping span only after whitespace or opening punctuation; after any
// other character it is read as closing a neighbouring span, so two spans
// around a bare comment are not merged. Honest limits, both display-only
// since key attribution reads each line separately: prose quoting a bare
// `<!--` and later a bare `-->` reads as one comment and loses the text
// between, and a neighbouring span that itself ends in opening punctuation
// loses its closing backtick.
const HTML_COMMENT_PATTERN =
  /(?<![^\s"'([{])`<!--(?:(?!<!--)[\s\S])*?-->`|<!--(?:(?!<!--)[\s\S])*?-->/g;
const BLANK_LINE_PATTERN = /^[\t\v\f\r ]*$/;
const INDENTED_LINE_PATTERN = /^[\t ]/;
const TRAILING_SPACE_CHARACTERS = new Set(['\t', '\n', '\v', '\f', '\r', ' ']);

// A backward walk rather than a `[…]+$` regex, which backtracks quadratically
// on a long run, and rather than `trimEnd`, which strips the whole Unicode
// whitespace set and would trim a heading POSIX `[[:space:]]` leaves alone.
const trimTrailingSpace = (line: string): string => {
  let end = line.length;

  while (end > 0 && TRAILING_SPACE_CHARACTERS.has(line[end - 1] ?? '')) {
    end -= 1;
  }

  return line.slice(0, end);
};

const flattened = (text: string): string =>
  text
    .replace(TOP_BULLET_PATTERN, '')
    .replaceAll(HTML_COMMENT_PATTERN, ' ')
    .replaceAll(/[\t\n\v\f\r ]+/g, ' ')
    .trim();

// An older residuals row opens with its location as a code span, however many
// backticks the path needed: the span ends at the next run of as many. A
// Critical or Major row puts its bold severity first, which goes with it.
const withoutLocation = (text: string): string => {
  const located = text.replace(/^\*\*[^*]+\*\*\s+(?=`)/, '');
  const fence = /^`+/.exec(located)?.[0];
  const end = fence === undefined ? -1 : located.indexOf(fence, fence.length);

  return fence === undefined || end === -1 ?
      text
    : located.slice(end + fence.length).trim();
};

// The row's lead less its location and its closing reason tag: what is wrong,
// with any unsettled question.
const rowLead = (lead: string): string => {
  const text = withoutLocation(flattened(lead));
  const tag = Object.values(REASON_TAGS).find((reason) =>
    text.endsWith(reason)
  );

  return tag === undefined ? text : text.slice(0, -tag.length).trim();
};

/**
 * The unit's human-readable one-liner, derived from its list item's lines.
 *
 * Carries no newline or carriage return by construction.
 * `lookRowFailureMode` reads a current row. Two older shapes follow: a row that
 * folds its whole summary under a first-sentence lead, whose fold is the
 * failure mode, and one whose fold holds only its impact and fix, whose failure
 * mode is what is wrong, then the fold.
 */
const deriveFailureMode = (textLines: readonly string[]): string => {
  const text = textLines.join('\n');
  const looked = lookRowFailureMode(flattened(text));

  if (looked !== undefined) return looked;

  const folded = FOLDED_DETAIL_PATTERN.exec(text)?.[1];

  if (folded !== undefined) return flattened(folded);

  const detail = ROW_DETAIL_PATTERN.exec(text);

  if (detail === null) return flattened(text);

  // Each field sits on its own line and need not end a sentence, so the
  // read-back ends each one before the next runs into it.
  const fields = (detail[1] ?? '')
    .split('\n')
    .map((line) => flattened(line))
    .filter((line) => line !== '')
    .map((line) => asSentenceEnd(line));

  return [rowLead(text.slice(0, detail.index)), ...fields].join(' ').trim();
};

type OpenUnit = {
  disposition: ResidueDisposition;
  raw_key: null | string;
  start_line: number;
  text_lines: string[];
  text_state: 'after_blank' | 'closed' | 'collecting';
};

// The text follows the markdown list item, which can end before the unit
// does: a unit runs to the next bullet or heading, so it takes in any prose
// written after the list. Past a blank line, only an indented line continues
// the item.
const collectTextLine = (unit: OpenUnit, line: string): void => {
  if (unit.text_state === 'closed') return;

  if (BLANK_LINE_PATTERN.test(line)) {
    unit.text_state = 'after_blank';

    return;
  }

  if (unit.text_state === 'after_blank' && !INDENTED_LINE_PATTERN.test(line)) {
    unit.text_state = 'closed';

    return;
  }

  unit.text_state = 'collecting';
  unit.text_lines.push(line);
};

const closeUnit = (unit: OpenUnit, result: AttributionResult): void => {
  if (unit.raw_key === null) {
    result.keyless.push({
      disposition: unit.disposition,
      unit_start_line: unit.start_line,
    });

    return;
  }

  const parsed = parseKey(unit.raw_key, 'gate');

  if (!parsed.ok) {
    result.malformed.push({
      disposition: unit.disposition,
      raw_key: unit.raw_key,
      reason: parsed.reason,
      unit_start_line: unit.start_line,
    });

    return;
  }

  result.entries.push({
    disposition: unit.disposition,
    failure_mode: deriveFailureMode(unit.text_lines),
    key: parsed.value,
    raw_key: unit.raw_key,
    unit_start_line: unit.start_line,
  });
};

// The inner key of the leftmost grammar match on one line, or null. Matching
// runs line by line: a `>`-negated field applied to a whole body would run
// past the end of its own comment.
const matchInnerKey = (line: string, keyPattern: RegExp): null | string => {
  const match = new RegExp(
    keyPattern.source,
    keyPattern.flags.replace('g', '')
  ).exec(line);

  return match?.[1] ?? null;
};

const canonicalDisposition = (
  trimmedHeading: string,
  predicates: AttributionPredicates
): null | ResidueDisposition => {
  if (predicates.canonResiduals(trimmedHeading)) return 'accept';
  if (trimmedHeading === predicates.canonDefer) return 'defer';
  if (trimmedHeading === predicates.canonWaive) return 'waive';

  return null;
};

/**
 * Attributes one pull-request body against the supplied recognizer
 * predicates. `attributeBody` is this with the defaults.
 */
const attributeBodyWith = (
  body: string,
  predicates: AttributionPredicates
): AttributionResult => {
  const result: AttributionResult = {
    entries: [],
    keyless: [],
    keyless_count: 0,
    malformed: [],
  };

  let inCanonical: null | ResidueDisposition = null;
  let open: null | OpenUnit = null;

  const close = (): void => {
    if (open !== null) closeUnit(open, result);
    open = null;
  };

  const lines = body.split('\n');

  for (const [index, line] of lines.entries()) {
    const lineNumber = index + 1;

    if (HEADING_PATTERN.test(line)) {
      // A heading of any level closes the open unit and drops out of the
      // canonical section; only a whole-line match re-enters one.
      close();
      inCanonical = canonicalDisposition(trimTrailingSpace(line), predicates);
    } else if (inCanonical !== null) {
      if (TOP_BULLET_PATTERN.test(line)) {
        close();
        open = {
          disposition: inCanonical,
          raw_key: matchInnerKey(line, predicates.keyPattern),
          start_line: lineNumber,
          text_lines: [line],
          text_state: 'collecting',
        };
      } else if (open !== null) {
        collectTextLine(open, line);

        // First match wins: a later key in the same unit is never latched.
        open.raw_key ??= matchInnerKey(line, predicates.keyPattern);
      }
    }
  }

  close();

  result.keyless_count = result.keyless.length;

  return result;
};

/** Attributes one pull-request body against the default recognizer. */
export const attributeBody = (body: string): AttributionResult =>
  attributeBodyWith(body, DEFAULT_PREDICATES);
