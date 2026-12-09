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
