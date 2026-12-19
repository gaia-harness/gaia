/** What every gate shares: reading an answer's rows, and setting faulty ones aside. */
import {z} from 'zod';
import type {Claim, GateResult} from './types.js';

// What the repository parses out of a comment is data: its wording is an
// instruction to a tool.
const TOOL_COMMENT =
  /shellcheck |eslint-|@ts-|prettier-ignore|bats test_tags|@vitest-|gaia:[\w-]+:(?:end|start)|sanctioned copy of|subset of \S+#|#!|yaml-language-server|istanbul|v8 ignore/;

// Documents only name those tools; what is parsed in one is a marker.
const DOC_MARKER = /<!--\s*(?:gaia:|prettier-ignore)/;

const COMMENT_PART = /(?:^|\s)(?:#|\/\/|\/\*).*/gm;

/** Whether an edit to `text` would change something a tool parses. */
export const holdsToolText = (
  surface: Claim['surface'],
  text: string
): boolean => {
  if (surface === 'doc') return DOC_MARKER.test(text);

  // A message may name those tools; only a comment beside it is parsed.
  const parsed =
    surface === 'comment' ? text : (text.match(COMMENT_PART) ?? []).join('\n');

  return TOOL_COMMENT.test(parsed);
};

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

/** One row per input row; with the ids in order, a malformed row costs only itself. */
export const parseInOrder = <Row extends {id: string}>(
  schema: z.ZodType<Row>,
  asked: readonly {id: string}[],
  answer: unknown
): GateResult<Row> => {
  const isInOrder =
    Array.isArray(answer) &&
    answer.length === asked.length &&
    answer.every(
      (row, index) =>
        (row as null | undefined | {id?: unknown})?.id === asked[index]?.id
    );

  if (!isInOrder) {
    const whole = parseRows(schema, answer);

    return whole.isOk ?
        failure('the rows are not one per input row, in input order')
      : whole;
  }

  const parsed = (answer as unknown[]).map((row) => schema.safeParse(row));

  // When every row is malformed, the whole answer is at fault.
  if (parsed.length > 0 && parsed.every(({success}) => !success)) {
    return parseRows(schema, answer);
  }

  return {
    isOk: true,
    rejected: parsed.flatMap(({error}, index) => {
      const issue = error?.issues[0];

      return issue === undefined ?
          []
        : [
            {
              id: asked[index]!.id,
              problem: `${issue.path.join('.')}: ${issue.message}`,
            },
          ];
    }),
    rows: parsed.flatMap(({data, success}) => (success ? [data] : [])),
  };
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
    rejected: [
      ...result.rejected,
      ...result.rows.flatMap(({id}, index) => {
        const problem = problems[index];

        return problem === undefined ? [] : [{id, problem}];
      }),
    ],
    rows: result.rows.filter((_row, index) => problems[index] === undefined),
  };
};
