import {describe, expect, test, vi} from 'vitest';
/** The record of an owed full test suite, the suite step itself, and the end of a run that finds one owed. */
import {auditFlow} from '../audit-flow.js';
import {runFix} from '../fix.js';
import {isSuiteLeftToCi} from '../left-to-ci.js';
import {emptyAuditState} from '../state.js';
import {
  owedCommit,
  owedFile,
  owedSuiteLine,
  settleSuiteOwed,
} from '../suite-owed.js';
import {newSuiteState, requireOwedSuite, runSuite} from '../suite.js';
import {argvOf, fail, fakeEffects, ok} from './fake-effects.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {
  finding,
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';
import type {World} from './fix-world.js';
import {FOLDER, HEAD, isGh} from './publish-world.js';

vi.mock(import('../default-flow.js'), async (importOriginal) => ({
  ...(await importOriginal()),
  runDefaultFlow: async () => {},
}));

vi.mock(import('../left-to-ci.js'), async (importOriginal) => {
  const original = await importOriginal();

  return {
    ...original,
    isSuiteLeftToCi: vi.fn<typeof original.isSuiteLeftToCi>(
      original.isSuiteLeftToCi
    ),
  };
});

const owedFileOf = (pr: number): string => owedFile({mainRoot: '/main', pr});

const isSuite = (call: RunCall): boolean => argvOf(call).includes('test:ci');

const suiteRuns = (effects: FakeEffects): number =>
  effects.runs.filter(isSuite).length;

const pushedFix = async (
  overrides: Partial<World>,
  {hasSuiteState}: {hasSuiteState: boolean}
) => {
  const world = newWorld({fixChanged: ['src/a.ts'], ...overrides});
  const effects = worldEffects(world);
  const {call} = scriptedCalls([fixer(world, effects)]);
  const context = flowContext(effects, call, {
    isUnacceptedAuthored: () => true,
    ...(hasSuiteState && {suite: newSuiteState()}),
  });
  const {files, runAsync} = effects;
  let atPush: string | undefined;

  effects.runAsync = async (command, args, options) => {
    if (args.includes('push')) atPush = files.get(owedFileOf(7));

    return runAsync(command, args, options);
  };

  await runFix(context, 'round-1', [finding({severity: 'Minor'})]);

  return {atPush, context, effects};
};

describe('the record of an owed suite', () => {
  test('names the fix commit before that commit is pushed, and no suite ran before it', async () => {
    const {atPush, effects} = await pushedFix({}, {hasSuiteState: true});

    expect(atPush).toBe('head-2\n');
    expect(suiteRuns(effects)).toBe(0);
  });

  test.each([
    {
      name: 'a fix with nothing a suite could test',
      overrides: {fixChanged: ['wiki/a.md']},
    },
    {
      name: 'a refused push that took its commit back',
      overrides: {
        pushExit: 1,
        pushOutput: "FAIL  knip\nerror: failed to push some refs to 'o'",
      },
    },
  ])('$name owes none', async ({overrides}) => {
    const {context} = await pushedFix(overrides, {hasSuiteState: true});

    expect(owedCommit(context)).toBeUndefined();
  });

  test('a fix whose suite CI runs owes none, not even as it is pushed', async () => {
    vi.mocked(isSuiteLeftToCi).mockReturnValue(true);

    try {
      const {atPush, context, effects} = await pushedFix(
        {},
        {hasSuiteState: true}
      );

      expect(effects.runs.some(({args}) => args.includes('push'))).toBe(true);
      expect(atPush).toBeUndefined();
      expect(owedCommit(context)).toBeUndefined();
    } finally {
      vi.mocked(isSuiteLeftToCi).mockReset();
    }
  });

  test('a flow with no fix review to run it beside runs the suite before the commit and owes none', async () => {
    const {context, effects} = await pushedFix({}, {hasSuiteState: false});

    expect(suiteRuns(effects)).toBe(1);
    expect(owedCommit(context)).toBeUndefined();
  });

  test('a run stopped as the commit lands leaves the suite owed', async () => {
    const world = newWorld({fixChanged: ['src/a.ts']});
    const effects = worldEffects(world);
    const {call} = scriptedCalls([fixer(world, effects)]);
    const context = flowContext(effects, call, {
      isUnacceptedAuthored: () => true,
      suite: newSuiteState(),
    });
    const {runAsync} = effects;

    effects.runAsync = async (command, args, options) => {
      const result = await runAsync(command, args, options);

      if (args.includes('commit')) throw new Error('stopped');

      return result;
    };

    await expect(
      runFix(context, 'round-1', [finding({severity: 'Minor'})])
    ).rejects.toThrow('stopped');
    expect(owedCommit(context)).toBe('');
  });

  // `isLater`: whether `head` is a later commit than the owed one.
  test.each([
    {commit: 'head-1', head: 'head-1', isLater: false, isOwed: false},
    {commit: 'head-1', head: 'head-2', isLater: true, isOwed: false},
    {commit: 'head-2', head: 'head-1', isLater: false, isOwed: true},
    {commit: 'head-2', head: 'diverged', isLater: false, isOwed: true},
    {commit: 'head-1', head: '', isLater: true, isOwed: true},
    {commit: '', head: 'head-1', isLater: false, isOwed: false},
  ])(
    'owed on "$commit", a pass on "$head" leaves it owed: $isOwed',
    ({commit, head, isLater, isOwed}) => {
      const effects = fakeEffects({
        onRun: ({args}) =>
          args.includes('--is-ancestor') && !isLater ? fail() : undefined,
      });
      const context = {effects, mainRoot: '/main', pr: 7, root: '/tree'};

      effects.files.set(owedFileOf(7), `${commit}\n`);
      settleSuiteOwed(context, head);

      expect(owedCommit(context) !== undefined).toBe(isOwed);
    }
  );

  test('a record that is there but cannot be read counts as owed', () => {
    const effects = fakeEffects({
      onRun: ({command}) => (command === 'test' ? fail() : undefined),
    });

    expect(owedCommit({effects, mainRoot: '/main', pr: 7, root: '/tree'})).toBe(
      ''
    );
  });
});

const suiteOf = async (answer: {
  exitCode: number;
  /** Whether the suite moves HEAD. */
  isCommitting?: boolean;
  status?: string[];
  stdout?: string;
}) => {
  const statuses = [...(answer.status ?? [])];
  let head = 'head-1';
  const effects = fakeEffects({
    onRun: (call) => {
      if (call.args.at(-1) === 'HEAD') return ok(`${head}\n`);

      if (isSuite(call)) {
        if (answer.isCommitting === true) head = 'head-2';

        return {
          exitCode: answer.exitCode,
          stderr: '',
          stdout: answer.stdout ?? '',
        };
      }

      return call.args.includes('--porcelain') ?
          ok(statuses.shift() ?? '')
        : undefined;
    },
  });

  return runSuite(
    flowContext(effects, async () => {
      throw new Error('no model call');
    }),
    'x'
  );
};

describe('runSuite', () => {
  test.each([
    {exitCode: 0, isPassing: true, isTimedOut: false, stdout: ''},
    {exitCode: 1, isPassing: false, isTimedOut: false, stdout: 'expected 1'},
    {
      exitCode: 1,
      isPassing: false,
      isTimedOut: true,
      stdout: 'Error: Test timed out in 5000ms.',
    },
    {
      exitCode: 1,
      isPassing: false,
      isTimedOut: true,
      stdout: 'Error: Hook timed out in 10000ms.',
    },
    {exitCode: 124, isPassing: false, isTimedOut: true, stdout: ''},
    {
      exitCode: 0,
      isPassing: true,
      isTimedOut: false,
      stdout: 'Test timed out in 5000ms, then passed on its retry',
    },
  ])(
    'exit $exitCode with "$stdout" passes: $isPassing, timed out: $isTimedOut',
    async ({exitCode, isPassing, isTimedOut, stdout}) => {
      expect(await suiteOf({exitCode, stdout})).toMatchObject({
        isPassing,
        isTimedOut,
      });
    }
  );

  test('a suite that leaves a file in the tree parks the run', async () => {
    await expect(
      suiteOf({exitCode: 0, status: ['', '?? left.txt\0']})
    ).rejects.toMatchObject({
      message: 'the test suite changed the tree it ran in: left.txt',
      verdict: 'parked',
    });
  });

  test('a suite that renames a staged file names both paths, and no file that was changed before it', async () => {
    await expect(
      suiteOf({
        exitCode: 0,
        status: [' M a.md\0', 'R  new.md\0Config/old.md\0 M a.md\0'],
      })
    ).rejects.toMatchObject({
      message:
        'the test suite changed the tree it ran in: new.md, Config/old.md',
    });
  });

  test('a suite that moves HEAD parks the run and names no file', async () => {
    await expect(
      suiteOf({exitCode: 0, isCommitting: true})
    ).rejects.toMatchObject({
      message: 'the test suite changed the tree it ran in',
    });
  });

  test('a failing suite that leaves a file says both, as more than unfinished', async () => {
    await expect(
      suiteOf({exitCode: 1, status: ['', '?? left.txt\0']})
    ).rejects.toMatchObject({
      isUnfinishedOnly: false,
      message: 'the test suite failed and changed the tree it ran in: left.txt',
      verdict: 'parked',
    });
  });

  test.each([
    {
      exitCode: 124,
      message:
        'the test suite reached its time limit of 1800 seconds and changed the tree it ran in: left.txt, a.md',
      stdout: '',
    },
    {
      exitCode: 1,
      message:
        'the test suite had a test reach its time limit and changed the tree it ran in: left.txt, a.md',
      stdout: 'Error: Test timed out in 5000ms.',
    },
  ])(
    'a suite that times out (exit $exitCode) and leaves files names the time limit and the files',
    async ({exitCode, message, stdout}) => {
      await expect(
        suiteOf({exitCode, status: ['', '?? left.txt\0 M a.md\0'], stdout})
      ).rejects.toMatchObject({
        isUnfinishedOnly: true,
        message,
        verdict: 'parked',
      });
    }
  );
});

const defaultRun = async (suiteExit: number) => {
  const effects = fakeEffects({
    onRun: (call) => {
      if (isSuite(call)) return suiteExit === 0 ? ok() : fail();

      if (call.args.at(-1) === 'HEAD') return ok(`${HEAD}\n`);

      return isGh(call, 'pr', 'view') ?
          ok(JSON.stringify({body: '', closingIssuesReferences: []}))
        : undefined;
    },
  });
  const state = emptyAuditState();

  effects.files.set(owedFileOf(12), `${HEAD}\n`);
  effects.files.set(
    '/machinery/.gaia/audit/prompts/review-brief.md',
    'Brief the review.'
  );

  const stop = await auditFlow({
    call: () => {
      throw new Error('no model call may run');
    },
    effects,
    options: {isSpecialist: false, mainRoot: '/main', pr: 12, root: '/x'},
    preflight: {
      auditFolder: FOLDER,
      base: 'b'.repeat(40),
      isEndedByAccept: false,
      machineryRoot: '/machinery',
      preAuditHead: HEAD,
      runFolder: '/main/.gaia/local/runs/feat/x',
    },
    state,
  } as unknown as Parameters<typeof auditFlow>[0]).then(
    () => undefined,
    (error: unknown) => error
  );
  const line = owedSuiteLine(
    {effects, mainRoot: '/main', pr: 12, root: '/x'},
    state
  );

  return {effects, line, stop};
};

describe('a default audit after a run that left a suite owed', () => {
  test('ends clean once the suite passes, and says so', async () => {
    const {effects, line, stop} = await defaultRun(0);

    expect(stop).toBeUndefined();
    expect(suiteRuns(effects)).toBe(1);
    expect(line).toContain('this run ran the suite and it passed');
  });

  test('a pass on a head without the owed commit is said so, and runs once', async () => {
    const effects = fakeEffects({
      onRun: (call) => {
        if (call.args.includes('--is-ancestor')) return fail();

        return call.args.at(-1) === 'HEAD' ? ok(`${HEAD}\n`) : undefined;
      },
    });
    const state = {...emptyAuditState(), owedSuiteCommit: 'gone'};
    const context = {
      auditFolder: FOLDER,
      effects,
      mainRoot: '/main',
      pr: 12,
      root: '/x',
      state,
    };

    effects.files.set(owedFileOf(12), 'gone\n');
    await requireOwedSuite(context);
    await requireOwedSuite(context);

    expect(suiteRuns(effects)).toBe(1);
    expect(owedCommit(context)).toBe('gone');
    expect(owedSuiteLine(context, state)).toContain(
      'passed on this head, which does not hold that commit'
    );
  });

  test('parks when the suite fails, and leaves it owed', async () => {
    const {line, stop} = await defaultRun(1);

    expect(stop).toMatchObject({
      message: 'the full test suite fails',
      verdict: 'parked',
    });
    expect(line).toContain('the suite has still not passed');
  });
});
