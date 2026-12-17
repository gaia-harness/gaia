/** A refused push of a fix that holds only Minors on the pull request's own lines. */
import {describe, expect, test} from 'vitest';
import {TIMED_OUT_EXIT} from '../effects.js';
import {runFix} from '../fix.js';
import {settleLeftovers} from '../leftover-settle.js';
import {fixRound} from '../run-repair.js';
import type {FlowContext} from '../state.js';
import {ok} from './fake-effects.js';
import {HEAD_FILES} from './fix-once.js';
import type {World} from './fix-world.js';
import {
  finding,
  fixer,
  flowContext,
  newWorld,
  PUSH_URL,
  scriptedCalls,
  worldEffects,
  writer,
} from './fix-world.js';

const COULD_NOT_PUSH = 'could not push the fix commit: FAIL  knip';

const minorsFix = (
  overrides: Partial<World> = {},
  contextOverrides: Partial<FlowContext> = {}
) => {
  const world = newWorld({
    headFiles: HEAD_FILES,
    pushExit: 1,
    pushOutput: "FAIL  knip\nerror: failed to push some refs to 'o'",
    ...overrides,
  });
  const effects = worldEffects(world);
  const {call} = scriptedCalls([fixer(world, effects), fixer(world, effects)]);
  const context = flowContext(effects, call, {
    isUnacceptedAuthored: () => true,
    ...contextOverrides,
  });
  const minor = finding({severity: 'Minor'});

  context.state.findings.push(minor);

  return {context, minor, world};
};

/** Runs `change` once the push has returned. */
const afterPush = ({effects}: FlowContext, change: () => void): void => {
  const {runAsync} = effects;

  effects.runAsync = async (command, args, options) => {
    const result = await runAsync(command, args, options);

    if (args.includes('push')) change();

    return result;
  };
};

describe("a refused push of a Minors' fix", () => {
  test('is undone and recorded when the commit never reached the remote', async () => {
    const {context, minor, world} = minorsFix();
    const outcome = await runFix(context, 'review', [minor]);

    expect(world.head).toBe('head-1');
    expect(outcome).toMatchObject({after: 'head-1', isCommitted: false});
    expect(context.state.fixes).toEqual([
      expect.objectContaining({
        after: 'head-1',
        isCommitted: false,
        outcome: 'not committed: push refused',
      }),
    ]);
    // The push's own output names files, so no published note carries it.
    expect(minor.notes).toEqual(['fix 1 failed: push refused']);
    expect(world.runs.find((argv) => argv.includes('ls-remote'))).toContain(
      PUSH_URL
    );

    settleLeftovers(context);
    expect(minor.outcome).toBe('recorded');
  });

  test("is undone when the fix's own red security test shares the Minor's file", async () => {
    const testFile = 'apps/web/app/routes/x.test.ts';
    const world = newWorld({
      headFiles: HEAD_FILES,
      pushExit: 1,
      pushOutput: "error: failed to push some refs to 'o'",
      securityRuns: [1, 1],
    });
    const effects = worldEffects(world);
    const fix = fixer(world, effects, {
      behaviors: [{behavior: 'only owners read', kind: 'access'}],
    });
    const {call} = scriptedCalls([
      fix,
      writer(world, effects, {file: testFile, status: 'written'}),
      fix,
    ]);
    const context = flowContext(effects, call, {
      isUnacceptedAuthored: () => true,
    });
    const minor = finding({
      file: testFile,
      severity: 'Minor',
      summary: 'src/a.ts lets a stranger read',
    });

    effects.files.set('/tree/apps/web/package.json', '{}');
    context.state.findings.push(minor);

    const outcome = await runFix(context, 'review', [minor]);

    expect(minor.isSecurity).toBe(true);
    expect(outcome.isCommitted).toBe(false);
    expect(context.state.fixes[0]?.outcome).toBe('not committed: push refused');
    expect(world.head).toBe('head-1');
  });

  test('hides from the reset an untracked file from before the fix, and none the fixer created', async () => {
    const {context, minor, world} = minorsFix({untracked: ['mine.txt']});
    const exclude = '/tree/.git/info/exclude';
    const {effects} = context;
    const {runAsync} = effects;

    // The session's own start excluded `mine.txt`; the fixer then made another.
    effects.runAsync = async (command, args, options) => {
      if (args.includes('commit')) world.untracked = ['src/stray.test.ts'];

      return runAsync(command, args, options);
    };
    await runFix(context, 'review', [minor]);

    const excluded = effects.readFile(exclude) ?? '';

    expect(excluded).toContain('/mine.txt');
    expect(excluded).not.toContain('stray');
  });

  test("leaves the same round's pushed Major fix committed", async () => {
    const {context, minor, world} = minorsFix({pushExit: 0});
    const major = finding({id: 'review#2'});
    const heads: string[] = [];

    context.state.findings.push(major);

    const outcome = await fixRound(
      {
        context,
        heldOut: [],
        steps: {
          checkDirection: async () => {},
          runFix: async (theContext, label, findings) => {
            const fix = await runFix(theContext, label, findings);

            heads.push(world.head);
            world.pushExit = 1;

            return fix;
          },
        },
      },
      'review',
      [major, minor]
    );

    expect(heads).toEqual(['head-2', 'head-2']);
    expect(outcome).toMatchObject({after: 'head-2', isCommitted: true});
  });

  test.each<[string, Partial<World>]>([
    ['the remote branch moved', {remote: ok('head-2\trefs/heads/feat/x\n')}],
    ['the remote has no such branch', {remote: ok('')}],
    [
      'only another ref sits where the fix started',
      {remote: ok('head-1\trefs/heads/other/refs/heads/feat/x\n')},
    ],
    [
      'the remote cannot be read',
      {
        remote: {
          exitCode: 128,
          stderr: 'unreachable',
          stdout: 'head-1\trefs/heads/feat/x\n',
        },
      },
    ],
    // The server may still apply a push that outran its deadline.
    ['the push timed out', {pushExit: TIMED_OUT_EXIT}],
    [
      'the connection dropped',
      {
        pushOutput:
          "FAIL  knip\nfatal: the remote end hung up\nerror: failed to push some refs to 'o'",
      },
    ],
    ['git never said it was refused', {pushOutput: 'FAIL  knip'}],
  ])('parks with its commit kept when %s', async (_name, overrides) => {
    const {context, minor, world} = minorsFix(overrides);

    await expect(runFix(context, 'review', [minor])).rejects.toThrow(
      COULD_NOT_PUSH
    );
    expect(world.head).toBe('head-2');
  });

  test('parks when something committed on top of the fix', async () => {
    const {context, minor, world} = minorsFix();

    afterPush(context, () => {
      world.head = 'head-9';
    });

    await expect(runFix(context, 'review', [minor])).rejects.toThrow(
      COULD_NOT_PUSH
    );
    expect(world.head).toBe('head-9');
  });

  test('parks when the fix commit does not sit on the commit the fix started from', async () => {
    const {context, minor, world} = minorsFix({
      remote: ok('head-1\trefs/heads/feat/x\n'),
    });

    afterPush(context, () => {
      world.parent = 'head-9';
    });

    await expect(runFix(context, 'review', [minor])).rejects.toThrow(
      COULD_NOT_PUSH
    );
    expect(world.head).toBe('head-2');
  });

  test('parks when the branch does not go back', async () => {
    const {context, minor} = minorsFix();
    const {run} = context.effects;

    context.effects.run = (command, args, options) =>
      args.includes('--hard') && args.at(-1) === 'head-1' ?
        ok()
      : run(command, args, options);

    await expect(runFix(context, 'review', [minor])).rejects.toThrow(
      COULD_NOT_PUSH
    );
  });

  test('still parks for a Major, or in the full loop', async () => {
    const major = minorsFix();
    const loop = minorsFix(
      {},
      {loop: {isAuthored: () => true, isUnacceptedAuthored: () => true}}
    );

    await expect(
      runFix(major.context, 'review', [major.minor, finding({id: 'review#2'})])
    ).rejects.toThrow(COULD_NOT_PUSH);
    await expect(runFix(loop.context, 'review', [loop.minor])).rejects.toThrow(
      COULD_NOT_PUSH
    );
    expect([major.world.head, loop.world.head]).toEqual(['head-2', 'head-2']);
  });
});
