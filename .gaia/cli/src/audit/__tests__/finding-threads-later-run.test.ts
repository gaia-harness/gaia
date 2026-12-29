/** What a later run says on the threads an earlier one left. */
import {describe, expect, test} from 'vitest';
import {
  FIX,
  raise,
  settleFixed,
  threadsWorld,
} from './finding-threads-world.js';
import type {RefusedCall} from './threads-github-world.js';

const OTHER_PROBLEM = 'The header is read twice.';
const opening = '🔴 **Major** · The total skips the last row.';
const accept = {
  finding: {...raise(), line: 4, number: 1},
  reason: 'the last row is a footer',
};

describe('a later run', () => {
  const parked = async (): Promise<ReturnType<typeof threadsWorld>> => {
    const world = threadsWorld();

    // A run that posted and then stopped leaves its thread as it is.
    await world.nextRun({findings: [raise()]}).sync();

    return world;
  };

  test('takes up the thread of a finding it raises again under another id', async () => {
    const world = await parked();
    const again = raise({id: 'review#7', line: 6});
    const run = world.nextRun({findings: [again]});

    await run.sync();
    settleFixed(run.state, again);
    await run.sync();

    expect(world.shown()).toEqual([
      {isResolved: true, texts: [opening, `Fixed in ${FIX}.`]},
    ]);
  });

  test('says how a problem reads now when it raises a resolved one in other words', async () => {
    const world = await parked();

    await world.nextRun({findings: [raise()]}).close();

    const run = world.nextRun({findings: [raise({summary: OTHER_PROBLEM})]});

    await run.sync();

    expect(world.shown()[0]?.isResolved).toBe(false);
    expect(world.shown()[0]?.texts.at(-1)).toBe(
      `The audit raised this again.\n\n🔴 **Major** · ${OTHER_PROBLEM}`
    );

    // The thread gives those words now, so a third raise need not.
    await run.close();
    await world.nextRun({findings: [raise({summary: OTHER_PROBLEM})]}).sync();

    expect(world.shown()[0]?.texts.at(-1)).toBe('The audit raised this again.');
  });

  test('answers a finding a person accepted since, raised again or not', async () => {
    for (const findings of [[], [raise()]]) {
      const world = await parked();
      const run = world.nextRun({everyAccept: [accept], findings});

      await run.sync();

      expect(world.shown()).toEqual([
        {
          isResolved: true,
          texts: [opening, 'Accepted as by design: the last row is a footer.'],
        },
      ]);
    }
  });

  test('answers one accepted in the words the parked run last gave it', async () => {
    const world = await parked();
    const restated = raise({summary: OTHER_PROBLEM});

    await world.nextRun({findings: [restated]}).sync();
    await world
      .nextRun({
        everyAccept: [{...accept, finding: {...restated, number: 1}}],
      })
      .sync();

    expect(world.shown()[0]?.texts.at(-1)).toBe(
      'Accepted as by design: the last row is a footer.'
    );
  });

  test('says a finding carried from the parked record is left, not gone', async () => {
    const world = await parked();
    const run = world.nextRun({
      findings: [raise({outcome: 'recorded', trackedFile: undefined})],
    });

    await run.close();

    expect(world.shown()).toEqual([
      {isResolved: true, texts: [opening, 'Left in the code.']},
    ]);
  });

  test.each<[string, RefusedCall]>([
    ['whose answer was lost', 'answer'],
    ['GitHub refused', 'post'],
  ])('shows a finding once after a post %s', async (_name, refused) => {
    const world = threadsWorld();

    world.github.refused.add(refused);
    await world.nextRun({findings: [raise()]}).sync();
    world.github.refused.clear();

    const run = world.nextRun({findings: [raise()]});

    // Nothing is posted while GitHub cannot say whether the post landed.
    world.github.refused.add('read');
    await run.sync();

    expect(world.github.calls).toEqual(['post', 'read']);

    world.github.refused.clear();
    await run.sync();
    await run.close();

    expect(world.shown()).toEqual([
      {isResolved: true, texts: [opening, 'Left in the code.']},
    ]);
  });

  const delta = {
    ancestor: 'b',
    isSpecialistSeed: false,
    paths: ['src/a.ts'],
    priorFindings: [],
    reason: '',
    tier: 'delta' as const,
  };
  const prior = {
    category: 'correctness',
    file: 'src/a.ts',
    id: 'review#1',
    outcome: 'recorded' as const,
    severity: 'Major' as const,
    summary: raise().summary,
  };

  test.each<[string, object, string | undefined]>([
    [
      'a full review',
      {},
      'The audit no longer raises this as a finding to fix.',
    ],
    [
      'a review of the file’s changes',
      {tier: delta},
      'The audit no longer raises this as a finding to fix.',
    ],
    [
      'a review handed the finding',
      {tier: {...delta, paths: [], priorFindings: [prior]}},
      'The audit no longer raises this as a finding to fix.',
    ],
    [
      'a review of other files',
      {tier: {...delta, paths: ['src/b.ts']}},
      undefined,
    ],
    ['a wording check', {tier: {...delta, tier: 'prose'}}, undefined],
    [
      'a wording check that still holds the finding',
      {tier: {...delta, priorFindings: [prior], tier: 'prose'}},
      'Left in the code.',
    ],
    [
      'a wording check that holds it as fixed',
      {
        tier: {
          ...delta,
          priorFindings: [{...prior, outcome: 'fixed'}],
          tier: 'prose',
        },
      },
      'Fixed in an earlier run of the audit.',
    ],
    [
      'a whole PR review after a wording plan',
      {hasPrReviewRun: true, tier: {...delta, tier: 'prose'}},
      'The audit no longer raises this as a finding to fix.',
    ],
    ['no review', {reviewedHead: undefined}, undefined],
  ])(
    'that no longer raises it and ends clean after %s',
    async (_name, published, said) => {
      const world = await parked();
      const run = world.nextRun();

      await run.sync();

      expect(world.shown()[0]?.isResolved).toBe(false);

      await run.close(published);

      expect(world.shown()).toEqual([
        {
          isResolved: said !== undefined,
          texts: said === undefined ? [opening] : [opening, said],
        },
      ]);
    }
  );
});
