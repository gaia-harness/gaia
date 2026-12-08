/** The audit comment's Tests, Oracles and Cost sections. */
import {
  cell,
  duration,
  modelDisplayName,
  money,
  plural,
} from './comment-format.js';
import type {AuditSummary} from './comment.js';
import type {SecurityTestRecord, TestValueRecord} from './state.js';

const HELD_OUT_ONE = 'fails after one code fix and was held out of the commit';

const HELD_OUT_MANY = 'fail after one code fix and were held out of the commit';

const securityTestsOutcome = (tests: readonly SecurityTestRecord[]): string => {
  const heldOut = tests.filter((test) => test.status === 'held-out').length;
  const passing = tests.length - heldOut;

  if (tests.length === 1)
    return heldOut === 1 ? `it ${HELD_OUT_ONE}` : 'it passes';
  if (heldOut === 0) return 'all pass';
  if (passing === 0) return `all ${HELD_OUT_MANY}`;

  return `${passing} pass, ${heldOut} ${heldOut === 1 ? HELD_OUT_ONE : HELD_OUT_MANY}`;
};

const securityTestsLine = (tests: readonly SecurityTestRecord[]): string =>
  `The audit wrote ${plural(tests.length, 'security test')} for the fixes; ${securityTestsOutcome(tests)}.`;

const testValueLine = (testValue: TestValueRecord | undefined): string => {
  if (testValue === undefined) return 'Test value check: did not run.';

  if ('failure' in testValue) {
    return `Test value check: could not run; ${cell(testValue.failure)}.`;
  }

  const unjudgedCount = testValue.unjudged ?? 0;

  if (testValue.checked === 0 && unjudgedCount === 0) {
    return 'Test value check: no changed test needed one.';
  }

  const recorded =
    testValue.recorded === 0 ?
      'none recorded as a residual'
    : `${testValue.recorded} recorded as a residual (below)`;
  const unjudged =
    unjudgedCount === 0 ? '' : (
      `; ${plural(unjudgedCount, 'changed test')} not judged, because the evaluator gave no verdict`
    );

  return `Test value check: ${plural(testValue.checked, 'changed test')} checked; ${recorded}${unjudged}.`;
};

export const testsSection = (summary: AuditSummary): string[] => {
  const written = summary.securityTests;
  const notes = summary.tests.map((note) => `- ${cell(note)}`);
  const noteLines = notes.length === 0 ? [] : ['', ...notes];

  if (written.length === 0) {
    return [
      '### Tests',
      '',
      `The audit wrote no tests. ${testValueLine(summary.testValue)}`,
      ...noteLines,
    ];
  }

  return [
    '### Tests',
    '',
    securityTestsLine(written),
    // A security test's title describes the finding it guards, which stays
    // local like the finding itself, so the comment names only the file of a
    // passing test. A held-out test's file can name the open gap, so the line
    // above counts it and it is never listed.
    ...written
      .filter((test) => test.status !== 'held-out')
      .map((test) => `- \`${cell(test.file)}\``),
    '',
    testValueLine(summary.testValue),
    ...noteLines,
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
      [oracles]
    : ['| Oracle | Result |', '| --- | --- |', ...rows, ...advisories]),
  ];
};

export const costSection = (summary: AuditSummary): string[] => {
  const rows = summary.calls.map((call, index) => {
    const priced = summary.pricedCalls[index];

    return `| ${cell(call.label)} | ${cell(modelDisplayName(priced?.model ?? call.model))} | ${money(priced?.costUsd ?? 0)} | ${duration(call.wallSeconds)} |`;
  });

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
