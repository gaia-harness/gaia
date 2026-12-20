/**
 * The mechanical checks on every batch a model returns. An answer that fails
 * is retried once and then reported as missing: it is never read as "nothing
 * found". A fault of one row costs only that row's retry.
 */
import type {z} from 'zod';
import {rowKey} from './batches.js';
import {resolveEvidence} from './evidence.js';
import {
  EM_DASH,
  failure,
  holdsToolText,
  parseInOrder,
  parseRows,
  rejectRows,
} from './gate-rows.js';
import type {Tree} from './tree.js';
import {
  confirmationSchema,
  extractedChunkSchema,
  rejudgementSchema,
  verdictSchema,
} from './types.js';
import type {
  Chunk,
  CitedRow,
  Claim,
  Confirmation,
  ExtractedChunk,
  GateResult,
  Rejudgement,
  Verdict,
} from './types.js';

// Shorter than any path, line and quote.
const SHORTEST_EVIDENCE = 25;

// One line may decide a few neighbouring claims. Past these limits a judge
// pasted one answer over claims it never checked.
const MOST_LINES_PER_EVIDENCE = 3;
const LEAST_DISTINCT_SHARE = 0.45;
const MOST_SHORT_SHARE = 0.05;
// In a smaller batch, a few claims of one line are enough to miss the share.
const LEAST_ROWS_FOR_SHARE = 10;

const LEAST_QUOTE_MATCH_SHARE = 0.9;

/** How many lines from its own a quote may be found. */
export const QUOTE_REACH = 2;

const SHORTEST_QUOTE = 8;

const squeeze = (text: string): string => text.replaceAll(/\s+/g, ' ').trim();

const isQuoteIn = (lines: readonly string[], quote: string): boolean => {
  const text = squeeze(quote);

  return (
    text.length >= SHORTEST_QUOTE && squeeze(lines.join(' ')).includes(text)
  );
};

// A claim called gone leaves the ledger, or at the confirm step gets no fix, so a misread must not pass.
const goneProblem = (
  tree: Tree,
  {path, quote = ''}: Claim
): string | undefined => {
  const text = squeeze(quote);

  if (text === '') return 'calls a statement gone with no quote to check';

  // Looked for at any length: a short quote is not too short to still be there.
  return squeeze((tree.lines(path) ?? []).join(' ')).includes(text) ?
      'calls a statement gone whose quote is still in the file'
    : undefined;
};

/** The first fault in a batch's evidence, or nothing. */
const evidenceProblem = (
  asked: readonly Claim[],
  evidence: readonly string[],
  mostShortShare: number
): string | undefined => {
  const linesByText = new Map<string, Set<string>>();

  for (const [index, text] of evidence.entries()) {
    const key = text.trim();
    const row = asked[index];
    const lines = linesByText.get(key) ?? new Set<string>();

    lines.add(`${row?.path ?? ''}:${row?.line ?? 0}`);
    linesByText.set(key, lines);
  }

  const widest = Math.max(
    0,
    ...[...linesByText.values()].map((lines) => lines.size)
  );
  const short = evidence.filter(
    (text) => text.trim().length < SHORTEST_EVIDENCE
  ).length;

  if (widest > MOST_LINES_PER_EVIDENCE) {
    return `one evidence text covers claims at ${widest} lines`;
  }

  if (
    evidence.length >= LEAST_ROWS_FOR_SHARE &&
    linesByText.size < LEAST_DISTINCT_SHARE * evidence.length
  ) {
    return 'too many claims share their evidence';
  }

  return short > mostShortShare * evidence.length ?
      `${short} rows have no usable evidence`
    : undefined;
};

const citedProblem = (tree: Tree, row: CitedRow): string | undefined => {
  const resolved = resolveEvidence(tree, row);

  return resolved.isOk ? undefined : resolved.problem;
};

/** The claims that have a row left to check, in the rows' order. */
const answeredBy = (
  asked: readonly Claim[],
  rows: readonly {id: string}[]
): Claim[] => {
  const ids = new Set(rows.map(({id}) => id));

  return asked.filter(({id}) => ids.has(id));
};

/** One judge's batch: every claim answered in order, each with its own evidence. */
export const gateVerdicts = (
  asked: readonly Claim[],
  answer: unknown,
  tree: Tree
): GateResult<Verdict> => {
  const result = parseInOrder(verdictSchema, asked, answer);

  if (!result.isOk) return result;

  const claims = answeredBy(asked, result.rows);
  const problem = evidenceProblem(
    claims,
    result.rows.map((row) => row.evidence),
    MOST_SHORT_SHARE
  );

  if (problem !== undefined) return failure(problem);

  return rejectRows(result, (row, index) => {
    if (row.verdict === 'false' && !row.truth)
      return 'is false without the truth';

    // Undecided is an answer: the second look takes it up.
    if (row.verdict === 'unsure') return undefined;

    return (
      (row.verdict === 'gone' ?
        goneProblem(tree, claims[index]!)
      : undefined) ?? citedProblem(tree, row)
    );
  });
};

/** The answer's rows in order, each with a reason of its own. */
const parseReasons = <Row extends Rejudgement>(
  schema: z.ZodType<Row>,
  asked: readonly Claim[],
  answer: unknown
): GateResult<Row> => {
  const result = parseInOrder(schema, asked, answer);

  if (!result.isOk) return result;

  const problem = evidenceProblem(
    answeredBy(asked, result.rows),
    result.rows.map((row) => row.reason),
    0
  );

  return problem === undefined ? result : failure(problem);
};

const reasonProblem = (row: Rejudgement, tree: Tree): string | undefined => {
  if (row.verdict !== 'drop' && !row.truth) {
    return 'is held false without the truth';
  }

  return row.verdict === 'drop' && (row.unverifiable || row.gone) ?
      undefined
    : citedProblem(tree, row);
};

/** The second look at a doubtful claim: each verdict with its own reason. */
export const gateRejudgements = (
  asked: readonly Claim[],
  answer: unknown,
  tree: Tree
): GateResult<Rejudgement> => {
  const claims = new Map(asked.map((claim) => [claim.id, claim]));

  return rejectRows(
    parseReasons(rejudgementSchema, asked, answer),
    (row) =>
      (row.gone ? goneProblem(tree, claims.get(row.id)!) : undefined) ??
      reasonProblem(row, tree)
  );
};

/** Whether the line is a comment in a code file, whatever the extraction said. */
export const isCommentLine = (line: string | undefined): boolean =>
  // `*)` opens a shell case branch, which often prints a message.
  /^\s*(?:#|\/\/|\/?\*(?!\)))/.test(line ?? '');

const commentActionProblem = (row: Confirmation): string | undefined => {
  if (!row.action || !row.action_reason?.trim()) {
    return 'does not say whether the comment is deleted, cut or corrected, and why';
  }

  if (row.action === 'correct' || row.action === 'point') return undefined;

  if (!row.names_checked?.trim()) {
    return 'removes comment text without looking up the names it defines';
  }

  return row.action === 'delete' && row.new?.trim() ?
      'deletes a comment but leaves text'
    : undefined;
};

const fixProblem = (
  claim: Claim,
  row: Confirmation,
  tree: Tree
): string | undefined => {
  // A true sentence over wrong code is a bug to file, so it carries no edit.
  if (row.verdict === 'drop' || row.behavior_bug) return undefined;

  if (!row.old || row.new === undefined || row.new === null) {
    return 'has no exact old and new text';
  }

  if (!tree.lines(claim.path)?.join('\n').includes(row.old)) {
    return 'quotes old text the file does not hold';
  }

  if (row.new.includes(EM_DASH)) return 'puts an em dash in the new text';
  if (row.new === row.old) return 'changes nothing';
  if (holdsToolText(claim.surface, row.old)) return 'edits text a tool parses';
  if (claim.surface === 'comment') return commentActionProblem(row);
  if (!row.action) return 'does not say how it is fixed';

  return claim.surface === 'message' && row.action !== 'correct' ?
      'removes a printed message, which is corrected instead'
    : undefined;
};

/** The last check before an edit: an exact replacement, and the comment choice where it applies. */
export const gateConfirmations = (
  asked: readonly Claim[],
  answer: unknown,
  tree: Tree
): GateResult<Confirmation> => {
  const claims = new Map(asked.map((claim) => [claim.id, claim]));

  return rejectRows(parseReasons(confirmationSchema, asked, answer), (row) => {
    const claim = claims.get(row.id)!;

    return (
      (row.gone ? goneProblem(tree, claim) : undefined) ??
      reasonProblem(row, tree) ??
      fixProblem(claim, row, tree)
    );
  });
};

/**
 * Every asked range answered, and nearly every quote found beside its line. A
 * range is known by its path and first line. A last line past the one asked for
 * is replaced by it; an earlier one means the range was not all read. A claim
 * outside its range is dropped, since the other claims are good without it. A
 * range left with none of its claims was not read, so it alone is asked for again.
 */
export const gateExtraction = (
  asked: readonly Chunk[],
  answer: unknown,
  tree: Tree
): GateResult<ExtractedChunk> => {
  const result = parseRows(extractedChunkSchema, answer);

  if (!result.isOk) return result;

  if (
    result.rows.length !== asked.length ||
    result.rows.some(
      ({end, path, start}, index) =>
        path !== asked[index]!.path ||
        start !== asked[index]!.start ||
        end < asked[index]!.end
    )
  ) {
    return failure('the ranges are not the ones asked for, in order');
  }

  const answered = result.rows.map((chunk, index) => ({
    ...chunk,
    end: asked[index]!.end,
  }));
  const inRange = answered.map((chunk) => ({
    ...chunk,
    claims: chunk.claims.filter(
      ({line}) => line >= chunk.start && line <= chunk.end
    ),
  }));
  const isEmptied = (index: number): boolean =>
    inRange[index]!.claims.length === 0 && answered[index]!.claims.length > 0;
  const rows = inRange.filter((_chunk, index) => !isEmptied(index));
  const given = answered
    .filter((_chunk, index) => !isEmptied(index))
    .flatMap((chunk) => chunk.claims).length;
  const claims = rows.flatMap((chunk) => chunk.claims).length;

  const quoted = rows.flatMap((chunk) => {
    const lines = tree.lines(chunk.path) ?? [];

    return chunk.claims.filter(({line, quote}) =>
      isQuoteIn(
        lines.slice(Math.max(0, line - 1 - QUOTE_REACH), line + QUOTE_REACH),
        quote
      )
    );
  }).length;

  return quoted >= LEAST_QUOTE_MATCH_SHARE * claims ?
      {
        dropped: given - claims,
        isOk: true,
        rejected: answered
          .filter((_chunk, index) => isEmptied(index))
          .map((chunk) => ({
            dropped: chunk.claims.length,
            id: rowKey(chunk),
            problem: `all ${chunk.claims.length} claims are outside the range`,
          })),
        rows,
      }
    : failure(`${claims - quoted} of ${claims} quotes are not on their line`);
};
