import {expect, test} from 'vitest';
import {numberStopping} from '../accept.js';
import {renderComment} from '../comment.js';
import {parkBlock} from '../park-comment.js';
import {finding, summary} from './comment-fixtures.js';

const stopping = finding({
  id: 'F1',
  outcome: 'open',
  summary: 'The write is lost.',
});

const parked = summary({
  findings: [stopping],
  reason: 'a confirmed Major was left open',
  stoppingFindings: [stopping],
  verdict: 'parked',
});

const block = parkBlock(7, numberStopping([stopping]), {
  reason: parked.reason,
});

test('a park comment with no park block lists the findings it stopped on', () => {
  expect(renderComment(parked)).toContain(
    '### Unfixed\n\n- **Major** `src/a.ts:4` The write is lost.\n'
  );
});

test('a park block quoting a finding leaves it out of the unfixed list', () => {
  const text = renderComment(parked, block, numberStopping([stopping]));

  expect(text).toContain('**What you can do**');
  expect(text).not.toContain('### Unfixed');
});

test('a specialist park puts what a person can do right under the cost fold', () => {
  const text = renderComment(
    {...parked, route: 'specialist', rulings: ['Second look on F1: stands.']},
    block,
    numberStopping([stopping])
  );

  expect(text).toContain('\n</details>\n\nIt found a problem');
  expect(text.indexOf('**What you can do**')).toBeLessThan(
    text.indexOf('<details><summary>Challenger rulings and oracles</summary>')
  );
});

test('an unfixed row with no file reads as an accepted residual row does', () => {
  const text = renderComment({
    ...parked,
    findings: [
      finding({
        file: '',
        line: undefined,
        outcome: 'recorded',
        severity: 'Minor',
        summary: 'Lead.',
      }),
    ],
    stoppingFindings: [],
  });

  expect(text).toContain('- **Minor** `-:0` Lead.\n');
});

test('a clean run republished as parked lists each accepted residual once', () => {
  const text = renderComment(
    summary({
      findings: [
        finding({outcome: 'polish', severity: 'Minor', summary: 'Tidy it.'}),
      ],
      leftovers: [
        {
          class: 'audit-polish',
          line: 4,
          path: 'src/a.ts',
          severity: 'Minor',
          summary: 'Tidy it.',
        },
      ],
      reason: 'the PR head moved',
      verdict: 'parked',
    })
  );

  expect(text).not.toContain('### Unfixed');
  expect(text).toContain('## Accepted residuals (recorded, not fixed)');
});
