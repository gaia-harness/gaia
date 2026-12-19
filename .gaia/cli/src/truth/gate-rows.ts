/** What every gate shares: reading an answer's rows, and setting faulty ones aside. */
import {z} from 'zod';
import type {GateResult} from './types.js';

// What the repository parses out of a comment is data: its wording is an
// instruction to a tool.
export const TOOL_COMMENT =
  /shellcheck |eslint-|@ts-|prettier-ignore|bats test_tags|@vitest-|gaia:[\w-]+:(?:end|start)|sanctioned copy of|subset of \S+#|#!|yaml-language-server|istanbul|v8 ignore/;

export const EM_DASH = '\u2014';

export const failure = (problem: string): {isOk: false; problem: string} => ({
  isOk: false,
  problem,
});

export const parseRows = <Row>(
  schema: z.ZodType<Row>,
  answer: unknown
): GateResult<Row> => {
  const parsed = z.array(schema).safeParse(answer);

  if (parsed.success) return {isOk: true, rejected: [], rows: parsed.data};

  const issue = parsed.error.issues[0];

  return failure(`${issue?.path.join('.') ?? ''}: ${issue?.message ?? ''}`);
};

export const parseInOrder = <Row extends {id: string}>(
  schema: z.ZodType<Row>,
  asked: readonly {id: string}[],
  answer: unknown
): GateResult<Row> => {
  const result = parseRows(schema, answer);

  if (!result.isOk) return result;

  const isInOrder =
    result.rows.length === asked.length &&
    result.rows.every((row, index) => row.id === asked[index]?.id);

  return isInOrder ? result : (
      failure('the rows are not one per input row, in input order')
    );
};

/** Sets aside the rows `problemOf` faults, keeping the rest. */
export const rejectRows = <Row extends {id: string}>(
  result: GateResult<Row>,
  problemOf: (row: Row, index: number) => string | undefined
): GateResult<Row> => {
  if (!result.isOk) return result;

  const problems = result.rows.map((row, index) => problemOf(row, index));

  return {
    isOk: true,
    rejected: result.rows.flatMap(({id}, index) => {
      const problem = problems[index];

      return problem === undefined ? [] : [{id, problem}];
    }),
    rows: result.rows.filter((_row, index) => problems[index] === undefined),
  };
};
