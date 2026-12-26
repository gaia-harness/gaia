import {expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {runDefaultFlow} from '../default-flow.js';
import {runFix} from '../fix.js';
import {NO_FIX_LANDED} from '../prose-repeats.js';
import {fixAndHold} from '../run-repair.js';
import {harness} from './default-flow-harness.js';
import {second, treeWorld} from './fix-drop-world.js';
import {
  commits,
  finding,
  fixer,
  flowContext,
  scriptedCalls,
} from './fix-world.js';

test('a wording finding whose fix was dropped is recorded as one no fix landed for', async () => {
  const context = flowContext(treeWorld().effects, scriptedCalls([]).call);
  const dropped = finding({id: 'prose-check#1', source: 'prose-check'});
  const committed = finding({id: 'prose-check#2', source: 'prose-check'});
  const {steps} = harness({});

  await fixAndHold(
    {
      context,
      heldOut: [],
      steps: {
        ...steps,
        runFix: async () => ({
          after: 'c1',
          before: 'c0',
          dropped: [dropped],
          heldOut: [],
          isCommitted: true,
        }),
      },
    },
    'review',
    [dropped, committed]
  );

  expect(dropped.notes.at(-1)).toContain(NO_FIX_LANDED);
  expect(committed.notes.at(-1)).toContain('its fix left it');
});

test('a dropped fix commits the kept one, then the run parks on the scope-exceeded finding', async () => {
  const {effects, world} = treeWorld();
  const {call} = scriptedCalls([
    fixer(world, effects, {
      changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
      entries: [
        {changed_paths: ['src/a.ts'], disposition: 'fixed'},
        {
          changed_paths: ['src/d.ts', 'src/c.ts'],
          disposition: 'fixed',
          finding_class: 'defect/review#2',
        },
      ],
    }),
  ]);
  const context = flowContext(effects, call);
  const kept = finding();
  const dropped = second();
  const {steps} = harness({});

  const stop = await runDefaultFlow(context, {
    ...steps,
    runFix,
    runReview: async (flowContext_) => {
      flowContext_.state.findings.push(kept, dropped);

      return [kept, dropped];
    },
  }).catch((error: unknown) => error);

  expect(stop).toBeInstanceOf(AuditStop);
  expect((stop as Error).message).toContain('review#2');
  expect(commits(world)).toHaveLength(1);
  expect(kept.outcome).toBe('fixed');
  expect(dropped.outcome).toBe('scope-exceeded');
  // The leftover park marks the run as having run every stage.
  expect(context.state.isEveryStageRun).toBe(true);
});
