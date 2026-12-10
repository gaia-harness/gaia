import {describe, expect, test} from 'vitest';
import {AuditStop} from '../model.js';
import type {ProseLoop} from '../prose-check.js';
import {runProseTier} from '../prose-tier.js';
import type {ProseTierSteps} from '../prose-tier.js';
import {fakeEffects} from './fake-effects.js';
import {finding, flowContext, MACHINERY} from './fix-world.js';

const ANCESTOR = 'a'.repeat(40);

const proseContext = (): ReturnType<typeof flowContext> => {
  const effects = fakeEffects();

  effects.files.set(
    `${MACHINERY}/.gaia/audit/path-classes.json`,
    JSON.stringify({instruction: ['.claude/**'], schema: 1})
  );

  const context = flowContext(effects, async () => {
    throw new Error('the prose tier calls models only through the loop');
  });

  context.state.tier = {
    ancestor: ANCESTOR,
    isPrReviewed: true,
    isSpecialistSeed: false,
    paths: ['src/a.ts'],
    priorFindings: [],
    reason: 'prose only since aaaaaaaaa',
    tier: 'prose',
  };

  return context;
};

const steps = (
  loops: ProseLoop[],
  ci?: Awaited<ReturnType<ProseTierSteps['waitForCi']>>
): ProseTierSteps => ({
  proseLoop: async (_context, loop) => {
    loops.push(loop);

    return undefined;
  },
  waitForCi: async () => ci ?? {kind: 'green'},
});

describe('runProseTier', () => {
  test('runs the prose loop over the changes since the ancestor, then waits for CI', async () => {
    const context = proseContext();
    const loops: ProseLoop[] = [];

    await runProseTier(context, steps(loops));

    expect(loops).toHaveLength(1);
    expect(loops[0]?.range).toBe(`${ANCESTOR}..HEAD`);
    expect(context.state.routeReason).toBe('prose only since aaaaaaaaa');
    expect(context.state.isEveryStageRun).toBe(true);
    expect(context.state.isReviewed).toBe(true);
  });

  test('CI red on a prose-only change parks for the full audit', async () => {
    const context = proseContext();

    await expect(
      runProseTier(
        context,
        steps([], {
          findings: [finding({summary: 'lint fails'})],
          kind: 'new-failures',
        })
      )
    ).rejects.toThrow(
      new AuditStop(
        'parked',
        'CI red on a prose-only change, which needs the full audit: lint fails'
      )
    );
    // The record then says unreviewed, which plans that full audit.
    expect(context.state.isReviewed).toBeUndefined();
  });
});
