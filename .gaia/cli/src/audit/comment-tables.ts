/** The audit comment's Tests, Oracles and Cost sections. */
import {
  asSentenceEnd,
  cell,
  defuseMarkup,
  duration,
  listText,
  modelDisplayName,
  money,
  plural,
} from './comment-format.js';
import type {AuditSummary} from './comment.js';
import type {SecurityTestRecord, TestValueRecord} from './state.js';

const heldOutLine = (tests: readonly SecurityTestRecord[]): string[] => {
  const heldOut = tests.filter((test) => test.status === 'held-out').length;

  if (heldOut === 0) return [];

  return [
    heldOut === 1 ?
      'Tests: 1 security test fails after one code fix and was held out of the commit.'
    : `Tests: ${heldOut} security tests fail after one code fix and were held out of the commit.`,
  ];
};

const testValueLines = (testValue: TestValueRecord | undefined): string[] => {
  if (testValue === undefined) return [];

  if ('failure' in testValue) {
    return [
      `Test value check could not run: ${asSentenceEnd(listText(testValue.failure))}`,
    ];
  }

  const unjudgedCount = testValue.unjudged ?? 0;

  return unjudgedCount === 0 ?
      []
    : [
        `Test value check: ${plural(unjudgedCount, 'changed test')} not judged, because the evaluator gave no verdict.`,
      ];
};

/**
 * The tests lines that need a person: a held-out security test, a test value
 * check that could not judge, and the notes the fix steps left. Passing
 * tests are in the audit's commits, and test residuals in the residuals.
 */
export const testsLines = (summary: AuditSummary): string[] => {
  // A blank line between them, or GitHub runs adjacent lines into one paragraph.
  const lines = [
    ...heldOutLine(summary.securityTests),
    ...testValueLines(summary.testValue),
  ].flatMap((line, index) => (index === 0 ? [line] : ['', line]));

  if (summary.tests.length === 0) return lines;

  // A lead line keeps the notes from reading as more rows of the Refuted or
  // Checks-already-red list above them.
  return [
    ...lines,
    ...(lines.length === 0 ? [] : ['']),
    'Test notes:',
    '',
    ...summary.tests.map((note) => `- ${listText(note)}`),
  ];
};

const oracleNames: Readonly<Record<string, string>> = {
  advisories: 'dependency advisories',
  knip: 'knip',
  'react-doctor': 'react-doctor',
};

// The oracle script's own pointer at its Output column, which the comment
// drops. `audit-frontend-oracles.sh` may append a note to it, so it is
// matched as a prefix and the note kept.
const SEE_OUTPUT = 'see output';

// The note `audit-frontend-oracles.sh` appends to a gated oracle's Result. A
// row that shows its Status instead carries the note over from the Result.
const SCOPE_NOTE = ' (scope unresolved; ran anyway)';

const resultText = (shown: string): string =>
  shown.startsWith(SEE_OUTPUT) ?
    `output kept on the auditing machine${shown.slice(SEE_OUTPUT.length)}`
  : shown;

// The oracle script prints `| Oracle | Status | Result | Output |`, then any
// surfaced advisories as their own table after a blank line. The comment
// keeps one Result column: Output names a file on the auditing machine. A row
// the script gains, or an adopter adds, prints under its own name.
export const oracleSection = (oracles: string): string[] => {
  const lines = oracles.split('\n');
  const blank = lines.findIndex((line) => line.trim() === '');
  const statusTable = blank === -1 ? lines : lines.slice(0, blank);
  const rows = statusTable.flatMap((line) => {
    if (!line.trim().startsWith('|')) return [];

    const fields = line.split('|').map((field) => field.trim());
    const [, oracle = '', status = '', result = ''] = fields;

    if (oracle === '' || oracle === 'Oracle' || /^:?-+:?$/.test(oracle)) {
      return [];
    }

    const note = result.endsWith(SCOPE_NOTE) ? SCOPE_NOTE : '';
    const shown = status.startsWith('ran') ? result : `${status}${note}`;

    return [
      `| ${cell(oracleNames[oracle] ?? oracle)} | ${cell(resultText(shown))} |`,
    ];
  });
  const advisories = blank === -1 ? [] : lines.slice(blank);

  return [
    '### Oracles (advisory)',
    '',
    ...(rows.length === 0 ?
      [defuseMarkup(oracles)]
    : [
        '| Oracle | Result |',
        '| --- | --- |',
        ...rows,
        ...advisories.map(defuseMarkup),
      ]),
  ];
};

type Interval = {endMs: number; startMs: number};

/** The milliseconds `intervals` cover, each instant counted once. */
const unionMs = (intervals: readonly Interval[]): number => {
  let covered = 0;
  let reachedMs = Number.NEGATIVE_INFINITY;

  for (const {endMs, startMs} of intervals.toSorted(
    (first, second) => first.startMs - second.startMs
  )) {
    if (endMs > reachedMs) {
      covered += endMs - Math.max(startMs, reachedMs);
      reachedMs = endMs;
    }
  }

  return covered;
};

/** One row per stage name, its runs summed, in the order each first ran. */
const stageRows = (
  summary: AuditSummary
): {label: string; raisedMs: number; seconds: number}[] => {
  const byName = new Map<string, {runs: number; totalMs: number}>();

  for (const {endMs, name, startMs} of summary.stageTimings ?? []) {
    const entry = byName.get(name) ?? {runs: 0, totalMs: 0};

    byName.set(name, {
      runs: entry.runs + 1,
      totalMs: entry.totalMs + endMs - startMs,
    });
  }

  return [...byName].map(([name, {runs, totalMs}]) => ({
    label: runs === 1 ? name : `${name} (${runs} runs)`,
    raisedMs: Math.round(totalMs / 1000) * 1000 - totalMs,
    seconds: Math.round(totalMs / 1000),
  }));
};

// The milliseconds the calls and stages cover together. A call recorded
// without a start time is counted as running alone.
const coveredMilliseconds = (summary: AuditSummary): number => {
  const intervals: Interval[] = (summary.stageTimings ?? []).map(
    ({endMs, startMs}) => ({endMs, startMs})
  );
  let unplaced = 0;

  for (const call of summary.calls) {
    if (call.startedAtMs === undefined) {
      unplaced += call.wallSeconds;
    } else {
      intervals.push({
        endMs: call.startedAtMs + call.wallSeconds * 1000,
        startMs: call.startedAtMs,
      });
    }
  }

  return unionMs(intervals) + unplaced * 1000;
};

// The time counted twice, as a negative number of seconds. Taken from the
// unrounded spans: rounding each row alone would invent an overlap between
// stages that never ran together.
const overlapSeconds = (summary: AuditSummary): number => {
  const spans = [
    ...summary.calls.map(({wallSeconds}) => wallSeconds * 1000),
    ...(summary.stageTimings ?? []).map(({endMs, startMs}) => endMs - startMs),
  ];
  const countedMs = spans.reduce((sum, span) => sum + span, 0);

  return Math.min(
    0,
    Math.round((coveredMilliseconds(summary) - countedMs) / 1000)
  );
};

type StageRow = ReturnType<typeof stageRows>[number];

// Takes back up to `excess` seconds, one per row, from the rows rounding
// raised the most, so rounding alone never makes `Other` negative.
const withoutRoundingExcess = (
  rows: readonly StageRow[],
  excess: number
): StageRow[] => {
  const lowered = new Set(
    rows
      .filter(({raisedMs}) => raisedMs > 0)
      .toSorted((first, second) => second.raisedMs - first.raisedMs)
      .slice(0, Math.max(0, excess))
  );

  return rows.map((row) =>
    lowered.has(row) ? {...row, seconds: row.seconds - 1} : row
  );
};

const signedDuration = (seconds: number): string =>
  seconds < 0 ? `-${duration(-seconds)}` : duration(seconds);

/**
 * The cost and time table. It reconciles to the headline time: a row per
 * model call, a row per stage that makes no model call (even at zero
 * seconds), then two rows shown only when not zero. Calls that ran in parallel are each shown whole, so
 * `Parallel overlap` subtracts the time counted twice; `Other` is the wall
 * time no call or timed stage covers (commits, pushes, setup, publishing).
 * Stage rows that rounded up give a second back rather than leave `Other`
 * negative.
 */
export const costSection = (summary: AuditSummary): string[] => {
  const callRows = summary.calls.map((call, index) => {
    const priced = summary.pricedCalls[index];

    return `| ${cell(call.label)} | ${cell(modelDisplayName(priced?.model ?? call.model))} | ${money(priced?.costUsd ?? 0)} | ${duration(call.wallSeconds)} |`;
  });
  const rounded = stageRows(summary);
  const overlap = overlapSeconds(summary);
  const uncovered = (stages: readonly StageRow[]): number =>
    summary.wallSeconds -
    overlap -
    summary.calls.reduce((sum, call) => sum + call.wallSeconds, 0) -
    stages.reduce((sum, stage) => sum + stage.seconds, 0);
  const stages = withoutRoundingExcess(rounded, -uncovered(rounded));
  // Taken from the rounded rows, so it also absorbs what rounding is left.
  const other = uncovered(stages);
  const timeRows = [
    ...stages,
    // Unlike a stage that ran, a remainder of zero says nothing.
    ...[
      {label: 'Parallel overlap', seconds: overlap},
      {label: 'Other', seconds: other},
    ].filter(({seconds}) => seconds !== 0),
  ].map(
    ({label, seconds}) =>
      `| ${cell(label)} | - | ${money(0)} | ${signedDuration(seconds)} |`
  );
  const rows = [...callRows, ...timeRows];

  return [
    '<details><summary>Cost and time</summary>',
    '',
    '| Step | Model | Cost | Time |',
    '| --- | --- | --- | --- |',
    ...(rows.length === 0 ? ['| - | - | - | - |'] : rows),
    '',
    '</details>',
  ];
};
