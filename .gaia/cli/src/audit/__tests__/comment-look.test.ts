import {describe, expect, test} from 'vitest';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {attributeBody} from '../../residue/attribution.js';
import {residueText} from '../../residue/leftovers.js';
import type {LeftoverEntry} from '../../residue/leftovers.js';
import type {AuditSummary} from '../comment.js';
import {renderComment} from '../comment.js';
import {parkSteps} from '../park-comment.js';
import {REASON_TAGS} from '../reason-tags.js';
import {finding, summary} from './comment-fixtures.js';

// The approved samples, as rendered on GitHub with the hidden lines left out.
// Their findings, numbers and links are sample content; the reason tag of
// the parked sample's `Also unfixed` row differs from the approved copy, since
// a standing Minor the audit could not fix is tagged by where it sits, and the
// interrupted sample gives the reason after its approved sentence.
const sample = (name: string): string =>
  readFileSync(
    path.join(import.meta.dirname, 'fixtures/comment-look', `${name}.md`),
    'utf8'
  );

// What a reader sees: every hidden comment gone, and the blank lines it left
// folded, as GitHub renders them.
const withoutHiddenComments = (text: string): string => {
  const start = text.indexOf('<!--');
  const end = text.indexOf('-->', start);

  if (start === -1 || end === -1) return text;

  let before = start;

  while (text[before - 1] === ' ' || text[before - 1] === '\t') before -= 1;

  return withoutHiddenComments(text.slice(0, before) + text.slice(end + 3));
};

const visible = (comment: string): string =>
  withoutHiddenComments(comment)
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replaceAll(/\n{3,}/g, '\n\n')
    .trim();

const HEAD = 'c3c6337b637946304aa6bafb8a0006a7b6ed9ba6';

const look = (overrides: Partial<AuditSummary>): AuditSummary =>
  summary({
    head: HEAD,
    links: {
      head: HEAD,
      linkedFile: (file: string) => file,
      repositoryUrl: 'https://github.com/gaia-harness/gaia',
    },
    testValue: undefined,
    ...overrides,
  });

const cost = (
  dollars: number,
  wallSeconds: number
): Pick<AuditSummary, 'pricedCalls' | 'wallSeconds'> => ({
  pricedCalls: [{costUsd: dollars, model: 'claude-opus-5-5'}],
  wallSeconds,
});

const fixed = (count: number) =>
  Array.from({length: count}, (_, index) =>
    finding({file: 'src/fixed.ts', id: `X${index}`, line: index + 1})
  );

const NEIGHBOURS = {
  failureScenario:
    'The fix misses files that name the same thing, and nobody is told.',
  file: '.gaia/cli/src/audit/neighbours.ts',
  line: 135,
  severity: 'Major' as const,
  summary:
    'When the limit on paths cannot be read, every neighbouring file is skipped without a warning. Fix: Report the unreadable limit and keep the neighbours.',
};

const GUIDELINES = {
  failureScenario:
    'A reader cannot tell which lines the exception covers, so it cannot be applied or retired.',
  file: 'wiki/concepts/Coding Guidelines.md',
  line: 15,
  severity: 'Minor' as const,
  summary:
    'The new exception names no line it applies to and no place its measurement is kept. Fix: Name the lines admitted this way and where their measurement is kept.',
};

const CHANGELOG: LeftoverEntry = {
  class: 'audit-recorded',
  impact: 'Someone deciding whether to upgrade has to read past the mechanics.',
  line: 62,
  path: 'CHANGELOG.md',
  severity: 'Minor',
  summary:
    'The changelog entry describes how the change works, not why it matters. Fix: Cut it to what changed and why.',
  tag: REASON_TAGS.anotherRun,
};

const leftover = (
  {
    failureScenario,
    file,
    line,
    severity,
    summary: text,
  }: typeof GUIDELINES | typeof NEIGHBOURS,
  tag: LeftoverEntry['tag']
): LeftoverEntry => ({
  class: 'audit-recorded',
  impact: failureScenario,
  line,
  path: file,
  severity,
  summary: text,
  tag,
});

const blocking = finding({
  ...NEIGHBOURS,
  id: 'B1',
  outcome: 'scope-exceeded',
});

const parked = (isUnattended: boolean): AuditSummary =>
  look({
    ...cost(6.5, 1630),
    findings: [
      ...fixed(2),
      blocking,
      ...(isUnattended ?
        []
      : [finding({...GUIDELINES, id: 'M1', outcome: 'open'})]),
    ],
    isUnattended,
    reason: 'a Major finding was not fixed',
    stoppingFindings: [blocking],
    verdict: 'parked',
  });

const CASES: {name: string; render: () => string}[] = [
  {
    name: '1-clean-no-residuals',
    render: () => renderComment(look({...cost(4.73, 647), findings: fixed(3)})),
  },
  {
    name: '2-clean-residuals',
    render: () =>
      renderComment(
        look({
          ...cost(4.73, 647),
          findings: fixed(3),
          leftovers: [
            leftover(NEIGHBOURS, REASON_TAGS.outOfScope),
            leftover(GUIDELINES, REASON_TAGS.designDecision),
          ],
        })
      ),
  },
  {
    name: '3-clean-rerun',
    render: () =>
      renderComment(
        look({
          ...cost(1.9, 253),
          findings: fixed(1),
          leftovers: [
            leftover(GUIDELINES, REASON_TAGS.designDecision),
            CHANGELOG,
          ],
          tier: {
            ancestor: 'a'.repeat(40),
            isSpecialistSeed: false,
            leftovers: [CHANGELOG],
            paths: [],
            priorFindings: [],
            reason: 'a delta since the last review',
            tier: 'delta',
          },
        })
      ),
  },
  {name: '4-parked-in-session', render: () => renderComment(parked(false))},
  {
    name: '5-parked-unattended',
    render: () =>
      renderComment(
        parked(true),
        parkSteps(123, [{...blocking, number: 1}], {})
      ),
  },
  {
    name: '6-parked-no-finding',
    render: () =>
      renderComment(
        look({
          ...cost(1.9, 2042),
          isUnfinishedOnly: true,
          reason: 'CI did not finish, so the audit could not finish',
          reviewedHead: HEAD,
          verdict: 'parked',
        })
      ),
  },
  {
    name: '7-interrupted',
    render: () =>
      renderComment(
        look({
          ...cost(0.84, 125),
          reason: 'the distiller hit a rate limit',
          verdict: 'interrupted',
        })
      ),
  },
  {
    name: '8-clean-issue-not-used',
    render: () =>
      renderComment(
        look({
          ...cost(4.73, 647),
          findings: fixed(3),
          sources: {
            captureRows: 12,
            contextOnlyIssues: [123],
            droppedRows: 0,
            issues: [],
            sessions: 2,
            usedPrDescription: true,
          },
        })
      ),
  },
];

describe('the summary comment renders each approved sample', () => {
  test.each(CASES)('$name', ({name, render}) => {
    expect(visible(render())).toBe(sample(name).trim());
  });
});

describe('the residue reader reads every new-look row back', () => {
  test('each residual keeps its key and reads as its title, impact and fix', () => {
    const comment = CASES[1]?.render() ?? '';
    const {entries} = attributeBody(
      residueText('', [{authorAssociation: 'OWNER', body: comment}])
    );

    expect(entries).toMatchObject([
      {
        failure_mode:
          'When the limit on paths cannot be read, every neighbouring file is skipped without a warning. Impact: The fix misses files that name the same thing, and nobody is told. Suggested fix: Report the unreadable limit and keep the neighbours.',
        key: {line: 135, path: '.gaia/cli/src/audit/neighbours.ts'},
      },
      {
        failure_mode:
          'The new exception names no line it applies to and no place its measurement is kept. Impact: A reader cannot tell which lines the exception covers, so it cannot be applied or retired. Suggested fix: Name the lines admitted this way and where their measurement is kept.',
        key: {line: 15, path: 'wiki/concepts/Coding Guidelines.md'},
      },
    ]);
  });
});
