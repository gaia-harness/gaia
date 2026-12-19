/**
 * When a judge batch closes, over every pair of call outcomes that leaves it
 * rows short, and that a repeat of the second look stays owed while no row of it
 * is kept. Only an extraction closes with every row emptied twice:
 * `stages-ends.test.ts`.
 */
import {expect, test} from 'vitest';
import {answeredSoFar} from './batch-answers.js';
import {batchesWith} from './calibrate.js';
import {CASES as CALIBRATION_CASES, caseFolder} from './calibration-cases.js';
import {markedRows, world} from './runner-fixture.js';
import type {Answer} from './runner-fixture.js';
import {runBatches} from './runner.js';

type Asked = readonly {id: string}[];

const OUTCOMES = {
  failed: () => ({error: 'timed out'}),
  partial: (asked: Asked) => ({
    rows: asked.map(({id}, index) => ({id, isBad: index > 0})),
  }),
  refused: () => ({rows: 'nothing'}),
  rejected: (asked: Asked) => ({
    rows: asked.map(({id}) => ({id, isBad: true})),
  }),
  unwritten: () => ({isUnwritten: true}),
} satisfies Record<string, (asked: Asked) => Answer>;

// Whether the batch closes, and what it does to the count of failures in a row.
type Ending =
  'closed, counted' | 'closed, reset' | 'owed, counted' | 'owed, reset';

type Outcome = keyof typeof OUTCOMES;

type Start = 'fresh' | 'resumed';

// Each row is a first call; its endings are by second call, in this order.
const SECOND = [
  'failed',
  'unwritten',
  'refused',
  'rejected',
  'partial',
] as const;

const OWED = 'owed, counted';
const SHUT = 'closed, counted';
const OWED_RESET = 'owed, reset';
const SHUT_RESET = 'closed, reset';

const ENDINGS: readonly [Start, Outcome, readonly Ending[]][] = [
  ['fresh', 'failed', [OWED, OWED, OWED, OWED, OWED_RESET]],
  ['fresh', 'unwritten', [OWED, OWED, OWED, OWED, OWED_RESET]],
  ['fresh', 'refused', [OWED, OWED, OWED, OWED, SHUT_RESET]],
  ['fresh', 'rejected', [OWED, OWED, OWED, OWED, SHUT_RESET]],
  [
    'fresh',
    'partial',
    [OWED_RESET, OWED_RESET, SHUT_RESET, SHUT_RESET, SHUT_RESET],
  ],
  ['resumed', 'failed', [OWED, OWED, OWED, OWED, OWED_RESET]],
  ['resumed', 'unwritten', [OWED, OWED, OWED, OWED, OWED_RESET]],
  ['resumed', 'refused', [OWED, OWED, SHUT, SHUT, SHUT_RESET]],
  ['resumed', 'rejected', [OWED, OWED, SHUT, SHUT, SHUT_RESET]],
  [
    'resumed',
    'partial',
    [OWED_RESET, OWED_RESET, SHUT_RESET, SHUT_RESET, SHUT_RESET],
  ],
];

const NAMES = ['a', 'b', 'c', 'd'];

// The id the calibration report reads from a stage's first planned batch.
const SUBJECT = 'judge-prose-001';

const CASES = ENDINGS.flatMap(([start, first, endings]) =>
  SECOND.map((second, index) => {
    const ending = endings[index] ?? OWED;
    const before: Outcome[] = start === 'resumed' ? ['partial', 'failed'] : [];
    const outcomes = [...before, first, second];
    const rest = NAMES.slice(
      outcomes.filter((outcome) => outcome === 'partial').length
    );
    const isClosed = ending.startsWith('closed');

    return {
      before,
      ending,
      first,
      left: isClosed ? [] : rest.map((id) => ({id})),
      missing: isClosed ? rest : [],
      outcomes,
      second,
      start,
      stoppedBy: ending.endsWith('counted') ? SUBJECT : undefined,
    };
  })
);

test.each(CASES)(
  '$start, $first then $second: $ending',
  async ({before, left, missing, outcomes, stoppedBy}) => {
    const {context, effects} = world((id, attempt, asked) =>
      id === SUBJECT ?
        OUTCOMES[outcomes[attempt - 1] ?? 'failed'](asked)
      : {error: 'timed out'}
    );
    const subject = markedRows(SUBJECT, NAMES);
    const report = {effects, mainRoot: '/main'};
    const named = `${CALIBRATION_CASES[0]}: ${SUBJECT}`;

    context.runFolder = caseFolder(report.mainRoot, CALIBRATION_CASES[0]);
    effects.files.set(
      `${context.runFolder}/plan/judge-prose.json`,
      JSON.stringify([subject.input])
    );

    await runBatches(context, before.length > 0 ? [subject] : []);

    // Two failures, the subject, one more: a subject that counts stops the run
    // as the third in a row, and one that resets the count lets it finish.
    const {stop} = await runBatches(context, [
      markedRows('before-1', NAMES),
      markedRows('before-2', NAMES),
      subject,
      markedRows('after', NAMES),
    ]);

    expect(stop?.detail.split('last ', 2)[1]).toBe(stoppedBy);
    expect(answeredSoFar(context, subject)).toMatchObject({left, missing});
    expect(batchesWith(report, 'left')).toStrictEqual(
      left.length > 0 ? [named] : []
    );
    expect(batchesWith(report, 'missing')).toStrictEqual(
      missing.length > 0 ? [named] : []
    );

    const calls = effects.spawned.length;

    await runBatches(context, [subject]);

    // Two calls for a batch that is still owed, none for a closed one.
    expect(effects.spawned).toHaveLength(calls + (left.length > 0 ? 2 : 0));
  }
);

test('a repeat of the second look that keeps no row twice is still owed', async () => {
  const {context, effects} = world(() => ({rows: [{id: 'a', isBad: true}]}));
  const repeat = {
    ...markedRows('rejudge-late-prose-001', ['a']),
    stage: 'rejudge-late-prose',
  };

  await runBatches(context, [repeat]);
  await runBatches(context, [repeat]);

  expect(effects.spawned).toHaveLength(4);
  expect(answeredSoFar(context, repeat)).toMatchObject({
    left: [{id: 'a'}],
    missing: [],
  });
});
