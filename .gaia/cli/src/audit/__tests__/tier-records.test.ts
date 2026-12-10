/** Which earlier record, if any, a rerun is planned from. */
import {describe, expect, test} from 'vitest';
import {planTier} from '../tier.js';
import {CODE, createTierWorld, DRIVER} from './tier-world.js';

const world = createTierWorld();

const commitFix = (): string => {
  world.write('src/read.ts', CODE.replace('return id;', 'return id.trim();'));

  return world.commit('fix');
};

describe('planTier: the seeding record', () => {
  test('a park on a security finding audits in full', () => {
    const head = world.git('rev-parse', 'HEAD');

    world.writeRecord({head, security_park: true, verdict: 'parked'});
    commitFix();

    expect(planTier(world.context(), DRIVER)).toEqual({
      reason: `the run on ${head.slice(0, 9)} parked on a security finding`,
      tier: 'full',
    });
  });

  test.each([
    ['HEAD, over an older clean record', (): string => ''],
    [
      'a head an amend dropped, over an older clean record',
      (): string => world.git('commit', '-q', '--amend', '-m', 'reworded'),
    ],
  ])('a security park on %s audits in full', (_kind, rewriteHistory) => {
    world.writeRecord({head: world.git('rev-parse', 'HEAD')});
    world.write('wiki/page.md', 'A new page.\n');

    const parked = world.commit('words');

    world.writeRecord({
      head: parked,
      security_park: true,
      verdict: 'parked',
      written_at: '2026-12-10T01:00:00.000Z',
    });

    rewriteHistory();

    expect(planTier(world.context(), DRIVER)).toEqual({
      reason: `the run on ${parked.slice(0, 9)} parked on a security finding`,
      tier: 'full',
    });
  });

  const unreviewed = {
    head: 'f'.repeat(40),
    reviewed: false,
    verdict: 'parked' as const,
    written_at: '2026-12-10T02:00:00.000Z',
  };

  test.each([
    ['carries fields this driver does not know', {added_later: true}, []],
    ['is followed by one whose run reviewed nothing', {}, [unreviewed]],
  ])(
    'a security park whose record %s audits in full',
    (_kind, extra, newer) => {
      const parked = 'e'.repeat(40);

      world.writeRecord({head: world.git('rev-parse', 'HEAD')});
      world.writeRecord({
        head: parked,
        security_park: true,
        verdict: 'parked',
        written_at: '2026-12-10T01:00:00.000Z',
        ...extra,
      });

      for (const later of newer) world.writeRecord(later);

      commitFix();

      expect(planTier(world.context(), DRIVER).reason).toBe(
        `the run on ${parked.slice(0, 9)} parked on a security finding`
      );
    }
  );

  test('a record whose park fields do not parse audits in full', () => {
    const head = world.git('rev-parse', 'HEAD');

    world.writeRecord({head, security_park: 'yes' as never});
    commitFix();

    expect(planTier(world.context(), DRIVER).reason).toBe(
      `the record for ${head.slice(0, 9)} could not be read`
    );
  });

  test('a broken record naming no pull request counts only on HEAD or its ancestors', () => {
    const head = world.git('rev-parse', 'HEAD');
    const elsewhere = 'e'.repeat(40);

    world.writeRecord({head});
    commitFix();
    world.writeRecord({head: elsewhere, pr: 'x' as never});

    expect(planTier(world.context(), DRIVER).tier).toBe('delta');

    world.writeRecord({head, pr: 'x' as never});

    expect(planTier(world.context(), DRIVER).reason).toBe(
      `the record for ${head.slice(0, 9)} could not be read`
    );
  });

  test.each([
    ['another pull request', {pr: 8}],
    ['another driver', {driver: '/branch/.gaia/cli/gaia'}],
    ['an interrupted run', {verdict: 'interrupted' as const}],
  ])('a record from %s is not an ancestor', (_kind, override) => {
    world.writeRecord({head: world.git('rev-parse', 'HEAD'), ...override});
    commitFix();

    expect(planTier(world.context(), DRIVER).tier).toBe('full');
  });

  test.each([
    ['whose review never finished', {}, 'stopped before its review finished'],
    [
      'that left a fix commit unread',
      {fix_unreviewed: true},
      'left a fix commit no review read',
    ],
  ])('a record from a run %s audits in full', (_kind, fields, why) => {
    const head = world.git('rev-parse', 'HEAD');

    world.writeRecord({head, reviewed: false, verdict: 'parked', ...fields});
    commitFix();

    expect(planTier(world.context(), DRIVER)).toEqual({
      reason: `the run on ${head.slice(0, 9)} ${why}`,
      tier: 'full',
    });
  });

  test('a full plan still names the files the record kept unpublished', () => {
    const head = world.git('rev-parse', 'HEAD');

    world.writeRecord({
      findings: [
        {
          file: 'src/read.ts',
          severity: 'Major',
          summary: 'kept local',
          unpublished: true,
        },
      ],
      head,
      security_park: true,
      verdict: 'parked',
    });
    world.write('src/read.ts', CODE.replace('return id;', 'return id.trim();'));
    world.commit('fix');

    expect(planTier(world.context(), DRIVER)).toMatchObject({
      tier: 'full',
      unpublishedFiles: ['src/read.ts'],
    });
  });

  test('the delta after a record with an unread fix commit starts at the head its last review read', () => {
    const reviewed = world.git('rev-parse', 'HEAD');

    world.write('src/read.ts', CODE.replace('return id;', 'return id.trim();'));
    world.writeRecord({
      head: world.commit('unread fix'),
      reviewed_head: reviewed,
    });
    world.write('src/other.ts', 'export const other = 1;\n');
    world.commit('more');

    expect(planTier(world.context(), DRIVER)).toMatchObject({
      ancestor: reviewed,
      paths: ['src/other.ts', 'src/read.ts'],
      tier: 'delta',
    });
  });

  test('a specialist run after a default record keeps its PR review to the changes since the last specialist one', () => {
    const specialist = world.git('rev-parse', 'HEAD');

    world.writeRecord({
      head: specialist,
      pr_reviewed: true,
      route: 'specialist',
      written_at: '2026-12-09T00:00:00.000Z',
    });
    world.write('src/read.ts', CODE.replace('return id;', 'return id.trim();'));
    world.writeRecord({
      head: world.commit('default run'),
      pr_reviewed: true,
    });
    world.write('src/other.ts', 'export const other = 1;\n');
    world.commit('more');

    expect(
      planTier(world.context(), DRIVER, {isSpecialist: true})
    ).toMatchObject({
      prReviewSince: {
        ancestor: specialist,
        paths: ['src/other.ts', 'src/read.ts'],
      },
      tier: 'full',
    });
  });

  test('a plan carries the head the last PR review in the chain read', () => {
    const prReviewedHead = 'd'.repeat(40);

    world.writeRecord({
      head: world.git('rev-parse', 'HEAD'),
      pr_reviewed: true,
      pr_reviewed_head: prReviewedHead,
      route: 'specialist',
      verdict: 'parked',
    });
    commitFix();

    expect(
      planTier(world.context(), DRIVER, {isSpecialist: true})
    ).toMatchObject({
      isPrReviewed: true,
      prReviewedHead,
      tier: 'delta',
    });
  });

  test.each([
    ['default', 'full'],
    ['specialist', 'delta'],
  ] as const)('a specialist run after a %s record plans %s', (route, tier) => {
    world.writeRecord({
      head: world.git('rev-parse', 'HEAD'),
      route,
      verdict: 'parked',
    });
    commitFix();

    expect(planTier(world.context(), DRIVER, {isSpecialist: true}).tier).toBe(
      tier
    );
  });

  test('a record written before tiers audits in full', () => {
    const head = world.git('rev-parse', 'HEAD');

    world.writeRecord({findings: undefined, head, security_park: undefined});
    commitFix();

    expect(planTier(world.context(), DRIVER).reason).toBe(
      `the record for ${head.slice(0, 9)} predates scoped reruns`
    );
  });
});
