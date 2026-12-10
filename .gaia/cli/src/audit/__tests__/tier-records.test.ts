/** Which earlier record, if any, a rerun is planned from. */
import {describe, expect, test} from 'vitest';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import type {CallResult} from '../model.js';
import {publishVerdict} from '../publish.js';
import {recordDirectory} from '../record.js';
import {runReview} from '../review.js';
import {planTier} from '../tier.js';
import {fakeEffects, ok} from './fake-effects.js';
import {contextFor, FOLDER, HEAD, isGh, summary} from './publish-world.js';
import {CODE, createTierWorld, DRIVER} from './tier-world.js';

const world = createTierWorld();

const commitFix = (): string => {
  world.write('src/read.ts', CODE.replace('return id;', 'return id.trim();'));

  return world.commit('fix');
};

const keepHead = (): string => '';

const amendHead = (): string =>
  world.git('commit', '-q', '--amend', '-m', 'reworded');

const writeSecurityFile = (text: string): void => {
  const directory = recordDirectory(world.mainRoot);

  mkdirSync(directory, {recursive: true});
  writeFileSync(path.join(directory, 'security-7.json'), text);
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

  test.each([
    ['the same head', (): string => ''],
    [
      'a head an amend moved off the parked one',
      (): string => world.git('commit', '-q', '--amend', '-m', 'reworded'),
    ],
  ])(
    'a rerun on %s keeps a reviewer-flagged file of the security record unpublished',
    async (_kind, rewriteHistory) => {
      const head = world.git('rev-parse', 'HEAD');

      world.writeRecord({head, security_park: true, verdict: 'parked'});
      writeSecurityFile(
        JSON.stringify({
          findings: [{file: 'src/auth.ts', id: 'review#1'}],
          head,
          pr: 7,
          schema: 1,
        })
      );
      rewriteHistory();

      const plan = planTier(world.context(), DRIVER);

      expect(plan.unpublishedFiles).toContain('src/auth.ts');

      const prompts = path.join(world.machineryRoot, '.gaia/audit/prompts');

      writeFileSync(path.join(prompts, 'review.md'), 'review\n');
      mkdirSync(path.join(world.machineryRoot, '.gaia/audit/checklists'));

      const context = world.context();

      context.state.tier = plan;
      context.call = async () =>
        ({
          isOk: true,
          isRateLimited: false,
          result: `\`\`\`json\n${JSON.stringify([
            {
              file: 'src/auth.ts',
              security: false,
              severity: 'Major',
              summary: 'expired token accepted at callback',
            },
          ])}\n\`\`\``,
        }) as CallResult;

      const findings = await runReview(
        context,
        {label: 'Review', step: 'review'},
        `${context.base}...HEAD`
      );

      expect(findings.map(({isSecurity}) => isSecurity)).toEqual([true]);
    }
  );

  test.each([
    ['the same head', 'false', keepHead, {security: false}],
    ['the same head', 'true', keepHead, {security: true}],
    ['the same head', 'absent', keepHead, {}],
    ['an amended head', 'false', amendHead, {security: false}],
    ['an amended head', 'true', amendHead, {security: true}],
    ['an amended head', 'absent', amendHead, {}],
    ['a head with a new commit', 'false', commitFix, {security: false}],
    ['a head with a new commit', 'true', commitFix, {security: true}],
    ['a head with a new commit', 'absent', commitFix, {}],
  ])(
    'a rerun on %s with the reviewer security flag %s never publishes a finding in a file of the security record',
    async (_head, _flag, rewriteHistory, flag) => {
      const head = world.git('rev-parse', 'HEAD');

      world.writeRecord({head, security_park: true, verdict: 'parked'});
      writeSecurityFile(
        JSON.stringify({
          findings: [{file: 'src/auth.ts', id: 'review#1'}],
          head,
          pr: 7,
          schema: 1,
        })
      );
      rewriteHistory();

      const plan = planTier(world.context(), DRIVER);

      expect(plan.unpublishedFiles).toContain('src/auth.ts');

      const prompts = path.join(world.machineryRoot, '.gaia/audit/prompts');

      writeFileSync(path.join(prompts, 'review.md'), 'review\n');
      mkdirSync(path.join(world.machineryRoot, '.gaia/audit/checklists'));

      const context = world.context();

      context.state.tier = plan;
      context.call = async () =>
        ({
          isOk: true,
          isRateLimited: false,
          result: `\`\`\`json\n${JSON.stringify([
            {
              failure_scenario: 'a stale session is replayed',
              file: 'src/auth.ts',
              line: 4817,
              severity: 'Major',
              summary: 'expired token accepted at callback',
              ...flag,
            },
          ])}\n\`\`\``,
        }) as CallResult;

      const findings = await runReview(
        context,
        {label: 'Review', step: 'review'},
        `${context.base}...HEAD`
      );

      // Present upstream: the review raised it.
      expect(findings.map(({summary: text}) => text)).toEqual([
        'expired token accepted at callback',
      ]);

      for (const isUnattended of [false, true]) {
        const effects = fakeEffects({
          onRun: (call) => {
            if (isGh(call, 'repo')) return ok('owner/repository\n');

            return isGh(call, 'pr', 'view') ? ok(`${HEAD}\n`) : undefined;
          },
        });

        publishVerdict(
          contextFor(effects),
          summary({
            findings,
            isUnattended,
            reason: 'open findings',
            stoppingFindings: findings,
            verdict: 'parked',
          })
        );

        expect(effects.files.get(`${FOLDER}/pr-comment.md`)).toContain(
          'Diverted security findings: 1'
        );

        // Everything sent out, and every file the publish composed to send;
        // the record folder is local, so it is left out.
        const outgoing = JSON.stringify([
          effects.runs,
          [...effects.files].filter(([file]) => file.startsWith(`${FOLDER}/`)),
        ]);

        expect(outgoing).not.toContain('expired token');
        expect(outgoing).not.toContain('stale session');
        expect(outgoing).not.toContain('src/auth.ts');
        expect(outgoing).not.toContain('4817');
      }
    }
  );

  test.each([
    ['is not JSON', (): void => writeSecurityFile('not json')],
    [
      'names another pull request',
      (): void =>
        writeSecurityFile(
          JSON.stringify({findings: [], head: 'a', pr: 8, schema: 1})
        ),
    ],
    [
      'is there but cannot be opened',
      (): void => {
        mkdirSync(
          path.join(recordDirectory(world.mainRoot), 'security-7.json'),
          {recursive: true}
        );
      },
    ],
  ])('a security record that %s parks the run', (_kind, arrange) => {
    arrange();

    expect(() => planTier(world.context(), DRIVER)).toThrow(
      'the security record security-7.json could not be read'
    );
    expect(() => planTier(world.context(), DRIVER)).toThrow(
      expect.objectContaining({
        message: 'the security record security-7.json could not be read',
        verdict: 'parked',
      })
    );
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
