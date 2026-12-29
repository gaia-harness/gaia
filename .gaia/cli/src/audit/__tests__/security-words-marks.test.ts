/**
 * How a run handles a finding marked security only by a security finding's
 * words, against one its own flag or its file marks.
 */
import {describe, expect, test} from 'vitest';
import {SECURITY_QUESTION_NOTE} from '../comment-attention.js';
import {NO_RESIDUALS} from '../comment-opening.js';
import {settleConflicts} from '../judge.js';
import {settleLeftovers} from '../leftover-settle.js';
import type {Finding} from '../state.js';
import {publishedRecord} from './accept-heads-world.js';
import {FOLDER} from './publish-world.js';
import {
  context,
  flagged,
  plain,
  SECURITY_RECORD,
  WORDS,
} from './security-words-fixtures.js';

// The three ways a finding is marked security. Only the first is handled like
// any other finding.
const MARKS: [string, boolean, Partial<Finding>][] = [
  ['only by its words', true, {}],
  ['by its file', false, {file: 'src/flagged.ts'}],
  ['by its own flag', false, {isFlaggedSecurity: true}],
];

describe('a Minor marked security only by repeating a finding’s words', () => {
  test('stays deferred when the words were raised after it was, counted and kept in the local record', () => {
    const run = context();
    const minor = plain({outcome: 'deferred'});

    run.state.findings = [flagged({outcome: 'fixed'}), minor];
    settleLeftovers(run);

    expect(minor).toMatchObject({isSecurity: true, outcome: 'deferred'});

    const {files} = publishedRecord({findings: run.state.findings});
    const comment = files.get(`${FOLDER}/pr-comment.md`);

    expect(files.get(SECURITY_RECORD)).toContain(WORDS);
    expect(comment).not.toContain('unsigned name');
    expect(comment).toContain('Diverted security findings: 2, 1 not fixed');
    expect(comment).not.toContain(NO_RESIDUALS);
  });
});

describe('a requirement conflict the judge settled on a finding marked security', () => {
  test.each(MARKS)(
    '%s, is left out of what is unfixed: %s',
    (_name, isSettled, overrides) => {
      const {files} = publishedRecord({
        findings: [
          flagged({outcome: 'fixed'}),
          plain({
            challenger: 'requirement-conflict',
            isPrecedenceSettled: true,
            isSecurity: true,
            outcome: 'disputed',
            question: 'Which requirement comes first?',
            severity: 'Major',
            ...overrides,
          }),
        ],
      });
      const comment = files.get(`${FOLDER}/pr-comment.md`) ?? '';

      expect(comment).toContain('Diverted security findings: 2');
      expect(comment.includes('1 not fixed')).toBe(!isSettled);
      expect(comment.includes(SECURITY_QUESTION_NOTE)).toBe(!isSettled);
      expect(files.get(SECURITY_RECORD)?.includes(WORDS)).toBe(!isSettled);
    }
  );
});

describe('a dispute the brief upheld on a finding marked security', () => {
  test.each(MARKS)(
    '%s, is left out of what is unfixed: %s',
    (_name, isSettled, overrides) => {
      const {files} = publishedRecord({
        findings: [
          flagged({outcome: 'fixed'}),
          plain({
            isSecurity: true,
            outcome: 'disputed',
            refutation: {by: 'Requirements', reason: 'Q1: allow it'},
            severity: 'Minor',
            ...overrides,
          }),
        ],
      });
      const comment = files.get(`${FOLDER}/pr-comment.md`) ?? '';

      expect(comment).toContain('Diverted security findings: 2');
      expect(comment.includes('1 not fixed')).toBe(!isSettled);
      expect(comment.includes(NO_RESIDUALS)).toBe(isSettled);
      expect(files.get(SECURITY_RECORD)?.includes(WORDS)).toBe(!isSettled);
    }
  );
});

describe('a requirement conflict on a finding marked security', () => {
  test.each(MARKS)('%s, is ruled on: %s', async (_name, isRuled, overrides) => {
    const run = context();
    const conflict = plain({
      challenger: 'requirement-conflict',
      isSecurity: true,
      outcome: 'open',
      severity: 'Major',
      ...overrides,
    });

    run.state.findings = [flagged(), conflict];

    const parking = await settleConflicts(run, [conflict], {
      judge: async () =>
        ({
          approach: '',
          decision: 'refute',
          evidence: 'R1 comes first.',
          reasoning: 'R1 comes first.',
        }) as never,
    });

    expect(parking).toEqual(isRuled ? [] : [conflict]);
  });
});
