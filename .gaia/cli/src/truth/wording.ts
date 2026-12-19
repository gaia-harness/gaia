/** The mechanical checks on proposed rewordings and on their meaning check. */
import {
  EM_DASH,
  failure,
  holdsToolText,
  parseInOrder,
  parseRows,
  rejectRows,
} from './gate-rows.js';
import {isCommentLine} from './gates.js';
import {surfaceOf} from './settle.js';
import type {Tree} from './tree.js';
import {
  wordingCheckSchema,
  wordingContextSchema,
  wordingSchema,
} from './types.js';
import type {
  Chunk,
  FoundWording,
  GateResult,
  WordingCheck,
  WordingContext,
  WordingToCheck,
} from './types.js';

// A finding with a fault costs only itself. Past this share the reader was
// not copying from the file, and its other findings are no better.
const MOST_FAULTY_SHARE = 0.5;

const newTextProblem = (old: string, next: string): string | undefined => {
  if (next.includes(EM_DASH)) return 'puts an em dash in the new text';

  return next === old ? 'changes nothing' : undefined;
};

/** The lines `text` covers where the file holds it exactly once. */
export const findOnce = (
  tree: Tree,
  path: string,
  text: string
): {span?: {end: number; start: number}; times: number} => {
  const parts = (tree.lines(path) ?? []).join('\n').split(text);

  if (parts.length !== 2) return {times: parts.length - 1};

  const start = (parts[0] ?? '').split('\n').length;

  return {span: {end: start + text.split('\n').length - 1, start}, times: 1};
};

// Printed text holds `#1` and `#%s`, so a number sign counts only before a space.
const COMMENT_MARK = /(?:^|\s)(?:#(?=\s)|\/\/|\/\*)/m;

/** Whether a line of `old` is a comment, or `old` reaches past a comment mark. */
const touchesComment = (
  tree: Tree,
  {old, path}: FoundWording,
  {end, start}: {end: number; start: number}
): boolean => {
  const covered = (tree.lines(path) ?? []).slice(start - 1, end);
  const text = covered.join('\n');

  return (
    covered.some((line) => isCommentLine(line)) ||
    COMMENT_MARK.test(text.slice(0, text.indexOf(old) + old.length))
  );
};

const wordingProblem = (
  asked: readonly Chunk[],
  row: FoundWording,
  tree: Tree
): string | undefined => {
  const {span, times} = findOnce(tree, row.path, row.old);

  if (span === undefined) {
    return `quotes old text the file holds ${times} times`;
  }

  const {end, start} = span;

  if (
    !asked.some(
      (chunk) =>
        chunk.path === row.path && start >= chunk.start && end <= chunk.end
    )
  ) {
    return 'is outside the ranges asked for';
  }

  const surface = surfaceOf(tree, {
    line: start,
    path: row.path,
    surface: 'message',
  });

  if (surface !== 'doc' && touchesComment(tree, row, {end, start})) {
    return 'edits a comment, and in a code file only printed text is read for wording';
  }

  return holdsToolText(surface, row.old) ?
      'edits text a tool parses'
    : newTextProblem(row.old, row.new);
};

/** The findings that can be used; the others are set aside and not asked for again. */
export const gateWordings = (
  asked: readonly Chunk[],
  answer: unknown,
  tree: Tree
): GateResult<FoundWording> => {
  const result = parseRows(wordingSchema, answer);

  if (!result.isOk) return result;

  const checked = result.rows.map((row) => ({
    problem: wordingProblem(asked, row, tree),
    row,
  }));
  const rejected = checked.flatMap(({problem, row}) =>
    problem === undefined ? [] : [{id: `${row.path}:${row.line}`, problem}]
  );

  return rejected.length > MOST_FAULTY_SHARE * checked.length ?
      failure(
        `${rejected.length} of ${checked.length} findings cannot be used, the first: ${rejected[0]?.problem ?? ''}`
      )
    : {
        isOk: true,
        rejected,
        rows: checked.flatMap(({problem, row}) =>
          problem === undefined ? [row] : []
        ),
      };
};

const checkProblem = (
  asked: undefined | WordingToCheck,
  row: WordingCheck
): string | undefined => {
  if (asked === undefined || row.verdict === 'reject') return undefined;

  const kept = new Set(
    row.facts.flatMap(({claim_id: claimId, kept_by: keptBy}) =>
      keptBy.trim() === '' ? [] : [claimId]
    )
  );
  const lost = asked.claims.find(({id}) => !kept.has(id));

  if (lost !== undefined) return `does not show what keeps claim ${lost.id}`;

  if (row.facts.some(({kept_by: keptBy}) => keptBy.trim() === '')) {
    return 'keeps a rewording that loses a fact';
  }

  if (row.verdict === 'keep') return undefined;

  return typeof row.new === 'string' ?
      newTextProblem(asked.old, row.new)
    : 'corrects a rewording without the corrected text';
};

/** One answer per rewording, each showing what keeps every fact the old text states. */
export const gateWordingChecks = (
  asked: readonly WordingToCheck[],
  answer: unknown
): GateResult<WordingCheck> => {
  const byId = new Map(asked.map((row) => [row.id, row]));

  return rejectRows(parseInOrder(wordingCheckSchema, asked, answer), (row) =>
    checkProblem(byId.get(row.id), row)
  );
};

/** One full explanation per rewording. */
export const gateWordingContexts = (
  asked: readonly {id: string}[],
  answer: unknown
): GateResult<WordingContext> =>
  parseInOrder(wordingContextSchema, asked, answer);
