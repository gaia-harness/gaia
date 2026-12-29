/** That no thread, reply or review carries a security finding, by each way one is marked. */
import {describe, expect, test} from 'vitest';
import type {Finding} from '../state.js';
import {raise, settleFixed, threadsWorld} from './finding-threads-world.js';

const OTHER_PROBLEM = 'The header is read twice.';
const opening = '🔴 **Major** · The total skips the last row.';

describe('security findings', () => {
  const hole = raise({
    id: 'review#2',
    isFlaggedSecurity: true,
    line: 9,
    summary: 'The token is logged.',
  });

  test.each<[string, Partial<Finding>, Finding[]]>([
    ['its reviewer flagged it', {isFlaggedSecurity: true}, []],
    ['its file holds one', {}, [hole]],
    [
      'it states the problem of one',
      {file: 'src/b.ts', summary: hole.summary},
      [hole],
    ],
  ])('a finding is never posted when %s', async (_name, overrides, others) => {
    const world = threadsWorld();
    const run = world.nextRun({findings: [raise(overrides), ...others]});

    await run.sync();
    await run.close();

    expect(world.github.calls).toEqual([]);
  });

  test('one a person accepted earlier keeps its words off the pull request', async () => {
    const world = threadsWorld();
    const run = world.nextRun({
      everyAccept: [
        {finding: {...hole, isSecurity: true, number: 1}, reason: 'known'},
      ],
      findings: [raise({file: 'src/b.ts', summary: hole.summary})],
    });

    await run.sync();

    expect(world.github.calls).toEqual([]);
  });

  test('one marked after its thread was posted gets no word more, and is resolved in silence at a clean end', async () => {
    const world = threadsWorld();
    const raised = raise();
    const run = world.nextRun({findings: [raised]});

    await run.sync();
    run.state.findings.push({...hole});
    settleFixed(run.state, raised);
    await run.sync();

    expect(world.shown()).toEqual([{isResolved: false, texts: [opening]}]);

    // For good: a later run without the security finding says nothing either.
    const later = world.nextRun({findings: [raise()]});

    await later.sync();
    await later.close();

    expect(world.shown()).toEqual([{isResolved: true, texts: [opening]}]);
  });

  test('one reworded since gets no word more when a later security finding states the words it shows', async () => {
    const world = threadsWorld();

    await world.nextRun({findings: [raise()]}).sync();

    const later = world.nextRun({
      findings: [
        raise({outcome: 'recorded', summary: OTHER_PROBLEM}),
        {...hole, ...raise({file: 'src/b.ts'}), isFlaggedSecurity: true},
      ],
    });

    await later.sync();
    await later.close();

    expect(world.shown()).toEqual([{isResolved: true, texts: [opening]}]);
  });

  test.each<[string, string]>([
    ['in its new words', OTHER_PROBLEM],
    ['in its first words again', raise().summary],
  ])(
    'one reworded, then raised again %s, gets no word more once a later security finding states any problem it showed',
    async (_name, summary) => {
      const world = threadsWorld();
      const first = raise({line: 3});
      const run = world.nextRun({findings: [first]});

      await run.sync();
      settleFixed(run.state, first);
      await run.sync();

      const reworded = raise({line: 3, summary: OTHER_PROBLEM});
      const second = world.nextRun({findings: [reworded]});

      await second.sync();
      settleFixed(second.state, reworded);
      await second.sync();
      await world.nextRun({findings: [raise({line: 3, summary})]}).sync();

      const before = world.shown().flatMap(({texts}) => texts);

      expect(before.at(-1)).toContain('again');

      for (const stated of [raise().summary, OTHER_PROBLEM]) {
        const threads = structuredClone(world.effects.files);
        const third = world.nextRun({
          findings: [
            raise({line: 3, outcome: 'refuted', summary: 'Third wording.'}),
            {
              ...hole,
              file: 'src/b.ts',
              summary: stated,
              trackedFile: 'src/b.ts',
            },
          ],
        });

        await third.sync();

        expect(world.shown().flatMap(({texts}) => texts)).toEqual(before);
        world.effects.files = threads;
      }
    }
  );

  test('one in the file of a later security finding gets no word more, in a top-level `a/` folder too', async () => {
    const world = threadsWorld();
    const file = 'a/server.ts';

    await world.nextRun({findings: [raise({file})]}).sync();

    const later = world.nextRun({
      everyAccept: [
        {finding: {...raise({file}), number: 1}, reason: 'by design'},
      ],
      findings: [{...hole, file, trackedFile: file}],
    });

    await later.sync();
    await later.close();

    expect(world.shown()).toEqual([{isResolved: true, texts: [opening]}]);
  });

  test('a finding marked while GitHub gives the thread’s id gets no reply', async () => {
    const world = threadsWorld();
    const raised = raise();
    const run = world.nextRun({findings: [raised]});

    // The first look at the ids fails, so the next one asks again.
    world.github.refused.add('read');
    await run.sync();
    settleFixed(run.state, raised);

    const {run: answer} = world.effects;

    world.github.refused.clear();

    world.effects.run = (command, args, options) => {
      raised.isFlaggedSecurity = true;

      return answer(command, args, options);
    };
    await run.sync();

    expect(world.shown()).toEqual([{isResolved: false, texts: [opening]}]);
  });
});
