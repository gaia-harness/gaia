import {expect, test} from 'vitest';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {numberStopping} from '../accept.js';
import {renderComment} from '../comment.js';
import {parkBlock, parkSteps, renderParkComment} from '../park-comment.js';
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

test('the unattended park comment opens on the stop line, closes on where the rest is, and is otherwise the park block', () => {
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
      'The rest of what needs you is in the audit summary. Updated 2026-01-02 03:04 UTC, commit abcdef1.',
    ].join('\n')}\n`
  );
});

const repositoryFile = (file: string): string =>
  readFileSync(
    fileURLToPath(new URL(`../../../../../${file}`, import.meta.url)),
    'utf8'
  );

test('the audit park reason sends a later session to the parked question', () => {
  const {reasons} = JSON.parse(
    repositoryFile('.gaia/autonomy-park-reasons.json')
  ) as {reasons: Record<string, undefined | {resume?: string}>};
  const [, page = '', heading = ''] =
    /the parked question in `([^`]+)` \(`([^`]+)`\)/.exec(
      reasons.audit?.resume ?? ''
    ) ?? [];

  expect(page).toBe('wiki/concepts/PR Merge Workflow.md');
  expect(
    repositoryFile(page).split(`\n${heading}\n`)[1]?.split('\n#', 1)[0]
  ).toContain('**The question.**');
});

test('a park comment lists the findings it stopped on as blocking the merge', () => {
  expect(renderComment(parked)).toContain(
    '### Blocking the merge\n\n- 🔴 **Major** · The write is lost.\n'
  );
});

test('a summary that carries the park steps still lists the findings it stopped on, steps after them', () => {
  const text = renderComment(
    parked,
    parkSteps(7, numberStopping([stopping]), {})
  );

  expect(text).toContain('### What you can do');
  expect(text).toContain('- 🔴 **Major** · The write is lost.');
  expect(text.indexOf('### Blocking the merge')).toBeLessThan(
    text.indexOf('### What you can do')
  );
});

test('an unfixed row with no file says it has no line to link to', () => {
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

  expect(text).toContain('- 🔵 **Minor** · Lead.<br>');
  expect(text).toContain('  No line to link to.\n');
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

  expect(text).toContain(`- 🔵 **Minor** · ${row}<br>`);
});

test('a clean run republished as parked lists each residual once', () => {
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

  expect(text).not.toContain('### Also unfixed');
  expect(text.match(/Tidy it\./g)).toHaveLength(1);
  expect(text).toContain(
    '- 🔵 **Minor** · Tidy it.<br>Would need another audit run <!-- gaia-debt-key: v1 class=audit-polish path=src/a.ts line=4 -->'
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
    '> **2. Major** · `src/a.ts:4` · Not double-checked: the check failed twice'
  );
  expect(quoted).not.toContain('**1. Major** · `src/a.ts:4` · Not');
});

test('several accept lines are each sent as a message of their own', () => {
  const entries = numberStopping([stopping, {...stopping, id: 'F2'}]);

  expect(parkBlock(7, entries, {reason: 'parked'}).join('\n')).toContain(
    'send each line as its own message, with nothing else in it:'
  );
});

test('the stop names accepting every finding as a way on only when the park offers an accept', () => {
  const entries = numberStopping([stopping]);
  const tooMany = numberStopping(
    Array.from({length: 100}, (_, index) => ({...stopping, id: `F${index}`}))
  );
  const stepsOf = (
    findings: typeof entries,
    isAcceptUnavailable = false
  ): string =>
    parkSteps(7, findings, {
      isAcceptUnavailable,
      rerunFlag: ' --after-stop',
    }).join('\n');
  const clause = 'so unless every finding is accepted, the next run needs';

  expect(stepsOf(entries)).toContain(clause);

  for (const text of [stepsOf([]), stepsOf(entries, true), stepsOf(tooMany)]) {
    expect(text).toContain("so the next run needs a person's word.");
  }
});

test('a blocking row says when its finding was not double-checked, a security one without its content', () => {
  const unchallenged = finding({
    challenger: 'not-challenged',
    id: 'F2',
    outcome: 'open',
    summary: 'The lock is never released.',
  });
  const security = finding({
    challenger: 'not-challenged',
    id: 'F3',
    isSecurity: true,
    outcome: 'open',
    summary: 'PLANTED-MARKER',
  });
  const blocking = [stopping, unchallenged, security];
  const entries = numberStopping(blocking);
  const text = renderComment(
    {
      ...parked,
      findings: blocking,
      isUnattended: true,
      stoppingFindings: blocking,
    },
    parkSteps(7, entries, {})
  );
  const note = 'Not double-checked: the check failed twice';

  expect(text).toContain(
    `- 🔴 **Major** · The lock is never released.<br>Finding 2 · ${note}\n`
  );
  expect(text).toContain(`<br>Finding 3 · ${note}\n`);
  expect(text.split(note)).toHaveLength(3);

  const quoted = parkBlock(7, entries, {reason: 'parked'}).join('\n');

  expect(quoted).toContain(
    `> **3. Major** · a security finding (details kept on your machine) · ${note}`
  );
  expect(`${text}${quoted}`).not.toContain('PLANTED-MARKER');
});

test('a blocking row with an open question says it was not double-checked', () => {
  const asked = finding({
    challenger: 'not-challenged',
    outcome: 'open',
    question: 'which wins',
  });

  expect(
    renderComment({...parked, findings: [asked], stoppingFindings: [asked]})
  ).toContain(
    'Not double-checked: the check failed twice · Unsettled: which wins.'
  );
});
