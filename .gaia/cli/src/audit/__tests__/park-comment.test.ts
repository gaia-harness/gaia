import {expect, test} from 'vitest';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {numberStopping} from '../accept.js';
import {renderComment} from '../comment.js';
import {parkBlock, renderParkComment} from '../park-comment.js';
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

test('the unattended park comment opens on the stop line, closes on the audit resume line, and is otherwise the park block', () => {
  const findings = numberStopping([stopping]);
  const text = renderParkComment(
    {pr: 7, time: new Date('2026-01-02T03:04:05Z')},
    {findings, head: 'abcdef1234567', reason: parked.reason}
  );

  expect(text).toBe(
    `${[
      '**The audit stopped on this pull request and needs you.**',
      '',
      ...parkBlock(7, findings, {reason: parked.reason}),
      '',
      'The rest of what needs you is in the audit summary comment. Updated 2026-01-02 03:04 UTC, commit abcdef1.',
    ].join('\n')}\n`
  );
});

test('the audit park reason resumes on the line the park comment closes on', () => {
  const reasons = JSON.parse(
    readFileSync(
      fileURLToPath(
        new URL('../../../../autonomy-park-reasons.json', import.meta.url)
      ),
      'utf8'
    )
  ) as {reasons: Record<string, undefined | {resume?: string}>};

  expect(reasons.reasons.audit?.resume).toBe(
    'The rest of what needs you is in the audit summary comment.'
  );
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

test('a specialist park puts what a person can do right under its reason', () => {
  const text = renderComment(
    {...parked, route: 'specialist', rulings: ['Second look on F1: stands.']},
    block,
    numberStopping([stopping])
  );

  expect(text).toContain(
    'Parked because a confirmed Major was left open.\n\nIt found a problem'
  );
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

  expect(text).toContain('- `-:0` Lead.\n');
});

test.each([
  [
    'two sentences',
    'The page says "It runs. It stops." and it only runs.',
    'The page says "It runs. It stops." and it only runs.',
  ],
  ['one sentence', 'The page says "It runs."', 'The page says "It runs."'],
])('an unfixed row keeps a quote of %s whole', (_name, quoting, row) => {
  const text = renderComment({
    ...parked,
    findings: [
      finding({outcome: 'recorded', severity: 'Minor', summary: quoting}),
    ],
    stoppingFindings: [],
  });

  expect(text).toContain(`- \`src/a.ts:4\` ${row}\n`);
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
  expect(text.match(/Tidy it\./g)).toHaveLength(1);
  expect(text).toContain(
    '- `src/a.ts:4` Tidy it. Would need another audit run <!-- gaia-debt-key: v1 class=audit-polish path=src/a.ts line=4 -->'
  );
});

test('a numbered finding no challenger ruled on carries the mark into the stopping entry and the park block', () => {
  const unchallenged = finding({
    challenger: 'not-challenged',
    id: 'F2',
    outcome: 'open',
    summary: 'The lock is never released.',
  });
  const entries = numberStopping([stopping, unchallenged]);

  expect(entries.map((entry) => entry.isNotChallenged)).toEqual([
    undefined,
    true,
  ]);

  const quoted = parkBlock(7, entries, {reason: 'parked'}).join('\n');

  expect(quoted).toContain(
    '> **2. Major** · `src/a.ts:4` · not challenged: the challenger call failed twice'
  );
  expect(quoted).not.toContain('**1. Major** · `src/a.ts:4` · not challenged');
});
