/** The fix gate's check of the changed story files the merge gate could not read. */
import {expect, test} from 'vitest';
import {runFix} from '../fix.js';
import {fail, ok} from './fake-effects.js';
import {
  AUDIT,
  commits,
  finding,
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';
import {REASON, STORY, unreadFinding} from './unread-tests-world.js';

test('a fix that leaves a story it changed unreadable is repaired before it commits', async () => {
  const world = newWorld({changed: [STORY]});
  const effects = worldEffects(world);
  const {files, runAsync} = effects;
  const answers = [
    fail(`worthiness-step: cannot read the tests of ${STORY}: ${REASON}`, 4),
  ];

  effects.runAsync = async (command, args, options) =>
    args.includes('readable') && args.includes(STORY) ?
      (answers.shift() ?? ok())
    : runAsync(command, args, options);

  const {call, specs} = scriptedCalls([
    fixer(world, effects, {changes: [STORY]}),
    fixer(world, effects, {changes: [STORY]}),
  ]);

  await runFix(flowContext(effects, call), 'round-1', [finding({file: STORY})]);

  expect(specs[1]?.prompt).toContain('failed at its readable-stories step');
  expect(files.get(`${AUDIT}/gate-fix-1-1.log`)).toContain(REASON);
  expect(commits(world)).toHaveLength(1);
});

test('a story the fixer reports fixed by changing only an import is checked by the gate', async () => {
  const world = newWorld({changed: []});
  const effects = worldEffects(world);
  const {files, runAsync} = effects;
  const answers = [
    fail(`worthiness-step: cannot read the tests of ${STORY}: ${REASON}`, 4),
  ];

  effects.runAsync = async (command, args, options) =>
    args.includes('readable') && args.includes(STORY) ?
      (answers.shift() ?? ok())
    : runAsync(command, args, options);

  const repair = fixer(world, effects, {
    changes: ['src/e.shared.ts'],
    entries: [
      {
        changed_paths: ['src/e.shared.ts'],
        disposition: 'fixed',
        finding_class: 'defect/unread-test#1',
      },
    ],
  });
  const {call, specs} = scriptedCalls([repair, repair]);

  await runFix(flowContext(effects, call), 'round-1', [
    {...unreadFinding, fixFiles: ['src/e.shared.ts']},
  ]);

  expect(specs[1]?.prompt).toContain('failed at its readable-stories step');
  expect(files.get(`${AUDIT}/gate-fix-1-1.log`)).toContain(REASON);
});

test('a story its repair gives up on is no longer checked, so the fix beside it commits', async () => {
  const world = newWorld({changed: []});
  const effects = worldEffects(world);
  const {runAsync} = effects;

  effects.runAsync = async (command, args, options) =>
    args.includes('readable') && args.includes(STORY) ?
      fail(`worthiness-step: cannot read the tests of ${STORY}: ${REASON}`, 4)
    : runAsync(command, args, options);

  const story = {...unreadFinding, fixFiles: ['src/e.shared.ts']};
  const other = finding();
  const fixedOther = {changed_paths: ['src/a.ts'], disposition: 'fixed'};
  const {call} = scriptedCalls([
    fixer(world, effects, {
      changes: ['src/a.ts', 'src/e.shared.ts'],
      entries: [
        fixedOther,
        {
          changed_paths: ['src/e.shared.ts'],
          disposition: 'fixed',
          finding_class: 'defect/unread-test#1',
        },
      ],
    }),
    (spec) => {
      world.changed = ['src/a.ts'];

      return fixer(world, effects, {
        entries: [
          fixedOther,
          {
            disposition: 'cannot_fix',
            finding_class: 'defect/unread-test#1',
            reason: 'gate: the story cannot be read',
          },
        ],
      })(spec);
    },
  ]);

  await runFix(flowContext(effects, call), 'round-1', [other, story]);

  expect(commits(world)).toHaveLength(1);
  expect(other.outcome).toBe('fixed');
  expect(story.outcome).toBe('open');
});

test('a readable check that could not run is logged as skipped, not passed', async () => {
  const world = newWorld({changed: [STORY]});
  const effects = worldEffects(world);
  const {files, runAsync} = effects;

  effects.runAsync = async (command, args, options) =>
    args.includes('readable') ?
      fail('worthiness-step: package error', 3)
    : runAsync(command, args, options);

  const {call} = scriptedCalls([fixer(world, effects, {changes: [STORY]})]);

  await runFix(flowContext(effects, call), 'round-1', [finding({file: STORY})]);

  expect(files.get(`${AUDIT}/events.jsonl`)).toMatch(
    /"skipped":"[^"]*readable-stories/
  );
});
