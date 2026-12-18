import {expect, test} from 'vitest';
import {SECURITY_QUESTION_NOTE} from '../comment-attention.js';
import {renderComment} from '../comment.js';
import {keptQuestion} from '../re-report.js';
import {finding, summary} from './comment-fixtures.js';

const prior = {
  file: 'src/a.ts',
  id: 'review#3',
  outcome: 'recorded',
  question: 'Should the cache outlive the session?',
  severity: 'Minor',
  summary: 'the cache is never cleared.',
} as const;

test('a carried question on a finding this run marks security only by its file raises no security question', () => {
  const carried = finding({
    ...keptQuestion(prior, {outcome: 'recorded'}),
    file: 'src/a.ts',
    id: 'review#3',
    // The shared-file rule's mark: a record holds no security finding.
    isFlaggedSecurity: false,
    isSecurity: true,
    outcome: 'recorded',
  });

  expect(carried.question).toBe(prior.question);
  expect(
    renderComment(summary({findings: [carried], verdict: 'clean'}))
  ).not.toContain(SECURITY_QUESTION_NOTE);
});

test('a question a security finding raised this run is still noted', () => {
  const raised = finding({
    isFlaggedSecurity: true,
    isSecurity: true,
    outcome: 'recorded',
    question: 'Should the token be logged?',
  });

  expect(
    renderComment(summary({findings: [raised], verdict: 'clean'}))
  ).toContain(SECURITY_QUESTION_NOTE);
});

test('a carried question on a finding a review flags security this run is still noted', () => {
  const flagged = finding({
    ...keptQuestion(prior, {outcome: 'recorded'}),
    file: 'src/a.ts',
    id: 'review#3',
    isFlaggedSecurity: true,
    isSecurity: true,
    outcome: 'recorded',
  });

  expect(
    renderComment(summary({findings: [flagged], verdict: 'clean'}))
  ).toContain(SECURITY_QUESTION_NOTE);
});
