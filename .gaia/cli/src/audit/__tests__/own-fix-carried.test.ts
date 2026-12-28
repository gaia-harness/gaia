/** A break of the audit's own fix that an earlier run left, met by the next run on a real repository. */
import {describe, expect, test} from 'vitest';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import type {Acceptance} from '../accept.js';
import {carryFixBreaks} from '../carried-breaks.js';
import type {AuditRecord} from '../record.js';
import {recordDirectory} from '../record.js';
import {addFindings} from '../review.js';
import {write} from './gate-manifest-repo.js';
import type {OwnFixRun, Route} from './own-fix-world.js';
import {
  fixesOf,
  ownFixRun,
  parkedOn,
  reported,
  SOURCE,
} from './own-fix-world.js';

const BROKEN = {
  file: SOURCE,
  fix_break: true as const,
  id: 'own-fix-review-1#1',
  line: 1,
  outcome: 'recorded' as const,
  severity: 'Minor' as const,
  summary: 'the last row is gone',
};

const recordAt = (
  {context}: OwnFixRun,
  head: string,
  overrides: Partial<AuditRecord> = {}
): void => {
  write(
    recordDirectory(context.mainRoot),
    `record-${head}.json`,
    JSON.stringify({
      audit_folder: '/f',
      base: context.base,
      driver: '/d',
      findings: [BROKEN],
      head,
      pr: context.pr,
      reason: 'still broken',
      reviewed: true,
      reviewed_head: head,
      route: 'default',
      route_reason: 'one review',
      schema: 1,
      tier: 'full',
      verdict: 'parked',
      written_at: '2026-12-11T00:00:00.000Z',
      ...overrides,
    })
  );
};

const newerHead = ({context, world}: OwnFixRun): void => {
  write(world.root, 'wiki/a.md', 'A page.\n');
  context.preAuditHead = world.commit();
};

describe.each<Route>(['default', 'light'])(
  'a rerun on the head a break was left at, %s route',
  (route) => {
    test('parks again when its fix leaves the break, though its review raises nothing', async () => {
      const run = ownFixRun({
        findings: [],
        leaves: {review: {outcome: 'open'}},
        reviews: [[]],
        route,
      });

      recordAt(run, run.context.preAuditHead);
      carryFixBreaks(run.context);

      await expect(run.run()).rejects.toMatchObject(
        parkedOn(/still broken: .*own-fix-review-1#1/)
      );
      expect(fixesOf(run)).toEqual(['fix review own-fix-review-1#1']);
    });

    test('ends clean once its fix repairs the break', async () => {
      const run = ownFixRun({findings: [], reviews: [[]], route});

      recordAt(run, run.context.preAuditHead);
      carryFixBreaks(run.context);
      await run.run();

      expect(run.context.state.findings).toMatchObject([
        {id: 'own-fix-review-1#1', outcome: 'fixed'},
      ]);
    });
  }
);

describe('a rerun after newer commits', () => {
  test('has its review check the break again, and takes one it still finds as open', async () => {
    const run = ownFixRun({findings: []});

    recordAt(run, run.context.preAuditHead);
    newerHead(run);
    carryFixBreaks(run.context);
    await run.run();

    expect(run.context.state.findings).toEqual([]);
    expect(
      readFileSync(
        path.join(run.context.auditFolder, 'review-prior-findings.json'),
        'utf8'
      )
    ).toContain('the last row is gone');

    run.context.state.tier = {reason: 'no seed', tier: 'full'};

    expect(
      addFindings(run.context, 'first-review', [reported({id: BROKEN.id})])
    ).toMatchObject([
      {admittedAs: 'fix-break', id: BROKEN.id, outcome: 'open'},
    ]);
  });

  test.each([
    ['still carries it when that run never finished its review', false, 1],
    ['drops it when that run reviewed the code and left none', true, 0],
  ])('past a newer record, %s', (_name, isReviewed, count) => {
    const run = ownFixRun({});

    recordAt(run, run.context.preAuditHead);
    recordAt(run, 'b'.repeat(40), {
      findings: [],
      reviewed: isReviewed,
      written_at: '2026-12-12T00:00:00.000Z',
    });
    newerHead(run);
    carryFixBreaks(run.context);

    expect(run.context.state.carriedBreaks).toHaveLength(count);
  });
});

test('carries a break past a run on the same head that reviewed nothing', () => {
  const run = ownFixRun({});

  recordAt(run, run.context.preAuditHead, {
    findings: [],
    replaced_findings: [BROKEN],
    reviewed: undefined,
    reviewed_head: undefined,
  });
  carryFixBreaks(run.context);

  expect(run.context.state.findings).toMatchObject([
    {id: BROKEN.id, outcome: 'open'},
  ]);
});

test('parks on a record that names a break and cannot be read', () => {
  const run = ownFixRun({});

  recordAt(run, run.context.preAuditHead, {
    findings: [{...BROKEN, recorded_tag: 'a renamed tag' as never}],
  });

  expect(() => {
    carryFixBreaks(run.context);
  }).toThrow(/may be missing, since an earlier record could not be read/);
});

test('a rerun that leaves a carried break unrepaired parks without waiting for CI', async () => {
  const run = ownFixRun({
    findings: [],
    leaves: {review: {outcome: 'recorded'}},
    reviews: [[]],
  });

  recordAt(run, run.context.preAuditHead);
  carryFixBreaks(run.context);

  await expect(run.run()).rejects.toMatchObject(parkedOn(/still broken/));
  expect(run.log).not.toContain('ci');
});

test('neither a break a person accepted nor any other parked finding is carried', () => {
  const run = ownFixRun({});

  recordAt(run, run.context.preAuditHead, {
    findings: [
      BROKEN,
      {
        ...BROKEN,
        fix_break: undefined,
        id: 'first-review#1',
        outcome: 'open',
        severity: 'Major',
      },
    ],
  });
  run.context.state.everyAccept = [
    {
      finding: {...BROKEN, impact: '', isSecurity: false},
      reason: 'by design',
    } as unknown as Acceptance,
  ];
  carryFixBreaks(run.context);

  expect(run.context.state.findings).toEqual([]);
  expect(run.context.state.carriedBreaks).toEqual([]);
});
