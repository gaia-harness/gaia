/** The audit summary's tests lines. */
import {asSentenceEnd, listText, plural} from './comment-format.js';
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

  const {notJudgedAgain = 0, unjudged = 0} = testValue;

  return [
    ...(unjudged === 0 ?
      []
    : [
        `Test value check: ${plural(unjudged, 'changed test')} not judged, because the test judge gave no verdict or a later fix changed the test.`,
      ]),
    ...(notJudgedAgain === 0 ?
      []
    : [
        `Test value check: ${plural(notJudgedAgain, 'weak test')} in a changed file not judged again, because no new verdict was recorded.`,
      ]),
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
