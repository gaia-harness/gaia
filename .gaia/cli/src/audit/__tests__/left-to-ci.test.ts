// gaia-line-limit: exempt until this file is split
import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {mkdirSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {Effects} from '../effects.js';
import {realEffects} from '../effects.js';
import {commitAndPush} from '../fix-commit.js';
import {
  runKeepingPlaywrightOwed,
  runOwedPlaywright,
} from '../fix-final-gate.js';
import type {FixSession} from '../fix-session.js';
import {runGate} from '../gate.js';
import {isSuiteLeftToCi, requiredCommands} from '../left-to-ci.js';
import type {FixRecord, FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import {owedCommit} from '../suite-owed.js';
import {newSuiteState, requireOwedSuite} from '../suite.js';
import {fakeEffects, ok} from './fake-effects.js';
import {flowContext, scriptedCalls} from './fix-world.js';
import {
  declare,
  git,
  REAL_CLI_TIMEOUT_MILLISECONDS,
  write,
} from './gate-manifest-repo.js';

const REQUIRED = 'Vitest and Playwright';
const PLAYWRIGHT = 'pnpm -C apps/web exec playwright test --pass-with-no-tests';
const INTO_MAIN = {baseBranch: 'main'};
const WORKFLOW = '.github/workflows/tests.yml';
const APP_FILE = 'apps/web/app/a.ts';
const RELATED =
  'pnpm -r --if-present --no-bail --workspace-concurrency=1 run test:lint-staged';

// One leg for each suite, behind the job that carries the required name.
const SPLIT = `
on:
  pull_request:
    branches: [main]
jobs:
  tests:
    name: App suite (\${{ matrix.suite }})
    if: github.event_name == 'pull_request' || github.event_name == 'push'
    strategy:
      matrix:
        suite: [vitest, playwright]
    steps:
      - uses: actions/checkout@v7
      - if: matrix.suite == 'vitest'
        run: pnpm test:ci
      - if: matrix.suite == 'playwright'
        run: ${PLAYWRIGHT}
  gather:
    name: ${REQUIRED}
    needs: [tests]
    if: always()
    steps:
      - env:
          RESULT: \${{ needs.tests.result }}
        run: test "$RESULT" = success
  other:
    name: Not required
    steps:
      - run: pnpm other
`;

describe('the commands a required check stands for', () => {
  test("GAIA's own workflow runs both suites under its required check", () => {
    const text = readFileSync(
      path.resolve(import.meta.dirname, '../../../../..', WORKFLOW),
      'utf8'
    );

    expect(requiredCommands(text, [REQUIRED])).toEqual(
      expect.arrayContaining(['pnpm test:ci', PLAYWRIGHT])
    );
  });

  test('a job that needs a matrix stands for each leg, and for no other job', () => {
    expect(requiredCommands(SPLIT, [REQUIRED])).toEqual([
      'test "$RESULT" = success',
      'pnpm test:ci',
      PLAYWRIGHT,
    ]);
  });

  test.each([
    ['no check of it is required', SPLIT, ['Another check']],
    ['it does not parse', 'jobs: [', [REQUIRED]],
    [
      'a path filter can keep it from starting',
      SPLIT.replace('branches: [main]', 'paths: [apps/**]'),
      [REQUIRED],
    ],
    [
      'no pull request starts it',
      SPLIT.replace('pull_request:', 'push:'),
      [REQUIRED],
    ],
  ])('a workflow stands for nothing when %s', (_name, text, required) => {
    expect(requiredCommands(text, required)).toEqual([]);
  });

  test.each([
    ['names another branch', 'branches: [release]'],
    ['takes a branch back', "branches: ['**', '!main']"],
    ['ignores branches', 'branches-ignore: [release]'],
    ['leaves out later commits', 'types: [opened]'],
  ])('a pull_request trigger that %s proves nothing', (_name, filter) => {
    const text = SPLIT.replace('branches: [main]', filter);

    expect(requiredCommands(text, [REQUIRED], INTO_MAIN)).toEqual([]);
  });

  test.each([
    'branches: [main]',
    'branches: ["**"]',
    'types: [opened, synchronize, reopened]',
  ])('a pull_request trigger with %s still starts', (filter) => {
    const text = SPLIT.replace('branches: [main]', filter);

    expect(requiredCommands(text, [REQUIRED], INTO_MAIN)).toContain(
      'pnpm test:ci'
    );
  });

  test.each([
    "steps.filter.outputs.code != 'false'",
    'steps.filter.outputs.code',
  ])('a step gated on %s is taken as running', (condition) => {
    const text = SPLIT.replace("matrix.suite == 'vitest'", condition);

    expect(requiredCommands(text, [REQUIRED])).toContain('pnpm test:ci');
  });

  test('a step gated on another matrix test than equality stands for nothing', () => {
    const text = SPLIT.replace(
      "matrix.suite == 'vitest'",
      "matrix.suite != 'playwright'"
    );

    expect(requiredCommands(text, [REQUIRED])).not.toContain('pnpm test:ci');
  });

  test('a required job that only prints a needed result does not stand for that job', () => {
    const text = SPLIT.replace(
      'run: test "$RESULT" = success',
      'run: echo "$RESULT"'
    );

    expect(requiredCommands(text, [REQUIRED])).toEqual(['echo "$RESULT"']);
  });

  test.each([
    ['may fail', 'continue-on-error: true'],
    ['never runs', 'if: false'],
    ['runs only by hand', "if: github.event_name == 'workflow_dispatch'"],
    ['runs only on main', "if: github.ref == 'refs/heads/main'"],
    ['skips pull requests', "if: github.event_name != 'pull_request'"],
    [
      'waits for a label',
      "if: contains(github.event.pull_request.labels.*.name, 'e2e')",
    ],
    [
      'joins a holding term to an unknown one',
      "if: always() && (github.ref == 'refs/heads/main')",
    ],
    ['runs in one package', 'working-directory: apps/web'],
  ])('a step that %s stands for nothing', (_name, line) => {
    const text = SPLIT.replace("if: matrix.suite == 'vitest'", line);

    expect(requiredCommands(text, [REQUIRED])).not.toContain('pnpm test:ci');
  });

  test.each([
    [
      'the job',
      '  tests:\n',
      '  tests:\n    defaults: {run: {working-directory: apps/web}}\n',
    ],
    [
      'the workflow',
      'jobs:\n',
      'defaults: {run: {working-directory: apps/web}}\njobs:\n',
    ],
  ])(
    'a step stands for nothing when %s sets another working directory',
    (_name, at, replacement) => {
      const text = SPLIT.replace(at, replacement);

      expect(requiredCommands(text, [REQUIRED])).not.toContain('pnpm test:ci');
    }
  );

  test.each([
    ['has no condition', 'if: always()', 'timeout-minutes: 2'],
    ['never reads its result', 'needs.tests.result', 'github.sha'],
  ])(
    'a needed job stands for nothing when the required job %s',
    (_name, at, replacement) => {
      const text = SPLIT.replace(at, replacement);

      expect(requiredCommands(text, [REQUIRED])).toEqual([
        'test "$RESULT" = success',
      ]);
    }
  );

  test('a required job that a failed needed job skips does not stand for its own suite', () => {
    const text = `
on: [pull_request]
jobs:
  lint:
    steps:
      - run: pnpm lint
  test:
    name: ${REQUIRED}
    needs: [lint]
    steps:
      - run: pnpm test:ci
`;

    expect(requiredCommands(text, [REQUIRED])).toEqual([]);
  });

  test.each(["steps.check.outputs.skip != 'true'", "matrix.suite == 'vitest'"])(
    'a needed job stands for nothing when its result step is gated on %s',
    (condition) => {
      const text = SPLIT.replace(
        '      - env:\n',
        `      - if: ${condition}\n        env:\n`
      );

      expect(requiredCommands(text, [REQUIRED])).not.toContain('pnpm test:ci');
    }
  );

  const guardScript = (...lines: string[]): string =>
    SPLIT.replace(
      'run: test "$RESULT" = success',
      ['run: |', ...lines].join('\n          ')
    );
  const GUARD = 'if [ "$RESULT" != "success" ]; then';

  test('a needed job counts when a top-level guard on its result exits non-zero', () => {
    const text = guardScript(GUARD, '  echo "failed"', '  exit 1', 'fi');

    expect(requiredCommands(text, [REQUIRED])).toContain('pnpm test:ci');
  });

  test.each([
    [
      'exits green mid-line',
      ['[ "$RESULT" = cancelled ] && exit 0', GUARD, '  exit 1', 'fi'],
    ],
    ['has a bare exit', ['true || exit', GUARD, '  exit 1', 'fi']],
    [
      'exits only in a nested block',
      [GUARD, '  if [ -n "$CI" ]; then', '    exit 1', '  fi', 'fi'],
    ],
  ])(
    'a needed job stands for nothing when the guard script %s',
    (_name, lines) => {
      expect(requiredCommands(guardScript(...lines), [REQUIRED])).not.toContain(
        'pnpm test:ci'
      );
    }
  );

  test('one required job that runs both suites itself stands for both', () => {
    const text = `
on: [pull_request]
jobs:
  vitest-and-playwright:
    name: ${REQUIRED}
    steps:
      - if: steps.filter.outputs.code == 'true'
        run: pnpm test:ci
      - if: steps.filter.outputs.code == 'true'
        run: ${PLAYWRIGHT}
`;

    expect(requiredCommands(text, [REQUIRED])).toEqual([
      'pnpm test:ci',
      PLAYWRIGHT,
    ]);
  });
});

let scratch = '';

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'left-to-ci-'));
});

afterEach(() => {
  rmSync(scratch, {force: true, recursive: true});
});

const WEB_SCRIPTS = {
  'test:ci': 'vitest --run --passWithNoTests --bail 1',
  'test:lint-staged': 'vitest --run --changed --passWithNoTests --bail 1',
};

/** A pull request that changed one app file, with one more change to it uncommitted. */
const setup = ({
  branchFiles = {},
  fixFiles = {},
  required = [REQUIRED],
  webScripts = WEB_SCRIPTS,
}: {
  branchFiles?: Record<string, string>;
  fixFiles?: Record<string, string>;
  required?: readonly string[];
  webScripts?: Record<string, string>;
} = {}): {context: FlowContext; ran: string[]} => {
  const root = path.join(scratch, 'repo');
  const ran: string[] = [];

  git(scratch, 'init', '-q', '-b', 'main', root);
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'commit.gpgsign', 'false');
  write(
    root,
    'package.json',
    JSON.stringify({scripts: {pw: 'pnpm -C apps/web pw'}})
  );
  write(root, '.gaia/packages.json', '[{"name":"web","path":"apps/web"}]');
  write(root, 'apps/web/package.json', JSON.stringify({scripts: webScripts}));
  write(root, WORKFLOW, SPLIT);
  write(root, APP_FILE, 'export const one = 1;\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init');

  const base = git(root, 'rev-parse', 'HEAD').trim();

  for (const [file, text] of Object.entries({
    [APP_FILE]: 'export const one = 2;\n',
    ...branchFiles,
  })) {
    write(root, file, text);
  }

  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'change');

  for (const [file, text] of Object.entries({
    [APP_FILE]: 'export const one = 3;\n',
    ...fixFiles,
  })) {
    write(root, file, text);
  }

  mkdirSync(path.join(scratch, 'audit'));

  const run: Effects['run'] = (command, args, options) => {
    if (command === 'gh') return ok('main\n');

    return args.includes('read-required') ?
        ok(`${JSON.stringify(required)}\nno\n`)
      : realEffects.run(command, args, options);
  };
  const context = flowContext(fakeEffects(), scriptedCalls([]).call, {
    auditFolder: path.join(scratch, 'audit'),
    base,
    branch: 'main',
    effects: {
      ...realEffects,
      run,
      runAsync: async (command, args) => {
        ran.push([command, ...args].join(' '));

        return ok();
      },
    },
    mainRoot: path.join(scratch, 'main'),
    preAuditHead: git(root, 'rev-parse', 'HEAD').trim(),
    root,
  });

  return {context, ran};
};

/** Commits what the tree holds as a fix that declares `paths`. */
const commitFix = async (
  context: FlowContext,
  paths: string[]
): Promise<void> => {
  const session = {
    context,
    folder: context.auditFolder,
    resultFile: path.join(context.auditFolder, 'fixer-result.json'),
    securityPaths: [],
  } as unknown as FixSession;

  const before = git(context.root, 'rev-parse', 'HEAD').trim();
  const record = {after: before, before} as FixRecord;

  declare(session, paths);
  await commitAndPush(session, [], {label: 'round-1', record});
  context.state.fixes.push(record);
};

const hasRun = (ran: readonly string[], command: string): boolean =>
  ran.some((line) => line.endsWith(command));

describe(
  'a check the audit leaves to CI',
  {timeout: REAL_CLI_TIMEOUT_MILLISECONDS},
  () => {
    test('is the full suite of a fix, which runs its related tests here', async () => {
      const {context, ran} = setup();

      await runGate(context, 'fix', 'fix-1-1');

      expect(hasRun(ran, RELATED)).toBe(true);
      expect(hasRun(ran, 'pnpm test:ci')).toBe(false);
    });

    test('is the suite beside a fix review too, with the related tests in the gate', async () => {
      const {context, ran} = setup();

      context.suite = newSuiteState();
      await runGate(context, 'fix', 'fix-1-1');

      expect(hasRun(ran, RELATED)).toBe(true);
    });

    test('is Playwright in the final tier, which still builds', async () => {
      const {context, ran} = setup();

      await runGate(context, 'final', 'final-1');

      expect(hasRun(ran, 'pnpm pw')).toBe(false);
      expect(hasRun(ran, 'pnpm build')).toBe(true);
    });

    test.each([
      ['no required check runs them', {required: ['Another check']}],
      ['nothing is required', {required: []}],
      [
        'the pull request changes a workflow',
        {branchFiles: {'.github/workflows/other.yml': 'on: push\n'}},
      ],
    ])('is none when %s', async (_name, options) => {
      const {context, ran} = setup(options);

      await runGate(context, 'fix', 'fix-1-1');
      await runGate(context, 'final', 'final-1');

      expect(hasRun(ran, 'pnpm test:ci')).toBe(true);
      expect(hasRun(ran, 'pnpm pw')).toBe(true);
      expect(hasRun(ran, RELATED)).toBe(false);
    });

    test('is not Playwright when the pull request changes code outside the app folders', async () => {
      const {context, ran} = setup({
        branchFiles: {'tools/build.ts': 'export {};\n'},
      });

      await runGate(context, 'final', 'final-1');

      expect(hasRun(ran, 'pnpm pw')).toBe(true);
    });

    test('is not Playwright when the pull request changes a root data file', async () => {
      const {context, ran} = setup({branchFiles: {'config/flags.json': '{}'}});

      await runGate(context, 'final', 'final-1');

      expect(hasRun(ran, 'pnpm pw')).toBe(true);
    });

    test('is owed again, and run, once a later fix edits a workflow', async () => {
      const {context, ran} = setup();
      const {root} = context;

      await runGate(context, 'final', 'final-1');
      await runOwedPlaywright(context);

      expect(hasRun(ran, 'pnpm pw')).toBe(false);

      write(root, WORKFLOW, SPLIT.replace(PLAYWRIGHT, 'pnpm x'));
      git(root, 'commit', '-q', '-a', '-m', 'fix');
      await runOwedPlaywright(context);

      expect(hasRun(ran, 'pnpm pw')).toBe(true);
    });

    test.each([
      [
        'does not count as every stage run while Playwright is owed',
        'tools/build.ts',
        false,
      ],
      [
        'counts as every stage run when Playwright is not owed',
        'apps/web/app/b.ts',
        true,
      ],
    ])('a park %s', async (_name, file, isEveryStageRun) => {
      const {context} = setup();
      const {root, state} = context;

      await runGate(context, 'final', 'final-1');
      write(root, file, 'export {};\n');
      git(root, 'add', '-A');
      git(root, 'commit', '-q', '-m', 'fix');

      await expect(
        runKeepingPlaywrightOwed(context, async () => {
          state.isEveryStageRun = true;

          throw new Error('parked');
        })
      ).rejects.toThrow('parked');

      expect(state.isEveryStageRun).toBe(isEveryStageRun);
    });

    test('is not run again at the end once a later final tier has passed it', async () => {
      const {context, ran} = setup();
      const {root} = context;

      await runGate(context, 'final', 'final-1');
      write(root, 'tools/build.ts', 'export {};\n');
      git(root, 'add', '-A');
      git(root, 'commit', '-q', '-m', 'fix');
      await runGate(context, 'final', 'final-2');
      await runOwedPlaywright(context);

      expect(ran.filter((line) => line.endsWith('pnpm pw'))).toHaveLength(1);
    });

    test('is owed again when app code changes after a later final tier passed it', async () => {
      const {context, ran} = setup();
      const {root} = context;

      const commit = (file: string): void => {
        write(root, file, 'export {};\n');
        git(root, 'add', '-A');
        git(root, 'commit', '-q', '-m', 'fix');
      };

      await runGate(context, 'final', 'final-1');
      commit('tools/build.ts');
      await runGate(context, 'final', 'final-2');
      commit('apps/web/app/b.ts');
      await runOwedPlaywright(context);
      await runOwedPlaywright(context);

      expect(ran.filter((line) => line.endsWith('pnpm pw'))).toHaveLength(2);
    });

    test('is owed again when app code changes after it passed here and no required check runs it', async () => {
      const {context, ran} = setup({required: ['Another check']});
      const {root} = context;

      await runGate(context, 'final', 'final-1');
      await runOwedPlaywright(context);

      expect(ran.filter((line) => line.endsWith('pnpm pw'))).toHaveLength(1);

      write(root, 'apps/web/app/b.ts', 'export {};\n');
      git(root, 'add', '-A');
      git(root, 'commit', '-q', '-m', 'fix');
      await runOwedPlaywright(context);

      expect(ran.filter((line) => line.endsWith('pnpm pw'))).toHaveLength(2);
    });

    test('is not the suite owed again when the gate of the fix that edits `.github/` ran it', async () => {
      const {context} = setup();
      const {effects, root} = context;
      const script = '.github/audit/check.sh';
      let suites = 0;

      effects.runAsync = async (command, args, options) => {
        if (args.includes('commit')) {
          return realEffects.run(command, args, options);
        }

        suites += Number(args.includes('test:ci'));

        return ok();
      };

      await runGate(context, 'fix', 'fix-1-1');
      await commitFix(context, [APP_FILE]);
      write(root, script, 'exit 0\n');
      write(root, APP_FILE, 'export const one = 4;\n');
      git(root, 'add', '--intent-to-add', script);
      await runGate(context, 'fix', 'fix-2-1');
      await commitFix(context, [APP_FILE, script]);

      expect(suites).toBe(1);
      expect(owedCommit(context)).toBeUndefined();
    });

    test.each([
      ['a shell file', '.github/audit/check.sh', 'exit 0\n'],
      ['only a comment in a workflow', WORKFLOW, `# Why.\n${SPLIT}`],
    ])(
      'is the suite owed again once a later fix edits %s under .github, by every run until it passes',
      async (_name, file, text) => {
        const {context} = setup();
        const {effects, root} = context;
        const suiteExits = [1, 1, 0];
        let suites = 0;

        effects.runAsync = async (command, args, options) => {
          if (args.includes('commit')) {
            return realEffects.run(command, args, options);
          }

          if (!args.includes('test:ci')) return ok();

          suites += 1;

          return {...ok(), exitCode: suiteExits.shift() ?? 0};
        };

        await runGate(context, 'fix', 'fix-1-1');
        await commitFix(context, [APP_FILE]);

        expect(owedCommit(context)).toBeUndefined();

        write(root, file, text);
        await commitFix(context, [file]);

        expect(owedCommit(context)).toBe(git(root, 'rev-parse', 'HEAD').trim());

        const nextRun = async (): Promise<void> =>
          requireOwedSuite({...context, state: emptyAuditState()});

        await expect(requireOwedSuite(context)).rejects.toMatchObject({
          verdict: 'parked',
        });
        await expect(nextRun()).rejects.toMatchObject({verdict: 'parked'});
        await nextRun();
        await nextRun();

        expect(suites).toBe(3);
      }
    );

    test.each([
      ['app code', 'apps/web/app/b.ts', 1],
      ['a harness file', '.claude/hooks/x.sh', 0],
    ])(
      'is run once a later fix changes %s, when the final tier had nothing to run and no required check runs it: %#',
      async (_kind, file, runs) => {
        const {context, ran} = setup({
          branchFiles: {
            [APP_FILE]: 'export const one = 1;\n',
            'config/flags.json': '{}\n',
          },
          fixFiles: {[APP_FILE]: 'export const one = 1;\n'},
          required: ['Another check'],
        });
        const {root} = context;

        await runGate(context, 'final', 'final-1');
        expect(ran).toEqual([]);

        write(root, file, 'export {};\n');
        git(root, 'add', '-A');
        git(root, 'commit', '-q', '-m', 'fix');
        await runOwedPlaywright(context);

        expect(ran.filter((line) => line.endsWith('pnpm pw'))).toHaveLength(
          runs
        );
      }
    );

    test('is not owed again when only a harness file changes after it passed here', async () => {
      const {context, ran} = setup({required: ['Another check']});
      const {root} = context;

      await runGate(context, 'final', 'final-1');
      write(root, '.claude/hooks/x.sh', 'exit 0\n');
      git(root, 'add', '.claude/hooks/x.sh');
      git(root, 'commit', '-q', '-m', 'fix');
      await runOwedPlaywright(context);

      expect(ran.filter((line) => line.endsWith('pnpm pw'))).toHaveLength(1);
    });

    test('is owed again, and run, once a later fix changes code outside the app folders', async () => {
      const {context, ran} = setup();
      const {root} = context;

      await runGate(context, 'final', 'final-1');
      write(root, 'tools/build.ts', 'export {};\n');
      git(root, 'add', '-A');
      git(root, 'commit', '-q', '-m', 'fix');
      await runOwedPlaywright(context);

      expect(hasRun(ran, 'pnpm pw')).toBe(true);
    });

    test('is Playwright when the pull request changes only comments in the app', async () => {
      const {context, ran} = setup({
        branchFiles: {
          [APP_FILE]: '// Why it is one.\nexport const one = 1;\n',
        },
        fixFiles: {[APP_FILE]: '// Why it is one.\nexport const one = 1;\n'},
      });

      await runGate(context, 'final', 'final-1');

      expect(hasRun(ran, 'pnpm pw')).toBe(false);
    });

    test.each([
      [
        'the fix changes code outside the app folders',
        {fixFiles: {'tools/build.ts': 'export {};\n'}},
      ],
      [
        'the package has no related-tests script',
        {webScripts: {'test:ci': 'vitest --run'}},
      ],
      [
        "the fix changes only a manifest, which CI's suite can skip",
        {
          fixFiles: {
            [APP_FILE]: 'export const one = 2;\n',
            'apps/web/package.json': JSON.stringify({
              dependencies: {a: '1'},
              scripts: WEB_SCRIPTS,
            }),
          },
        },
      ],
    ])('is not the suite when %s', (_name, options) => {
      expect(isSuiteLeftToCi(setup(options).context)).toBe(false);
    });

    test('is no longer the suite once a fix of this run has edited a workflow', () => {
      const {context} = setup();
      const {root} = context;

      expect(isSuiteLeftToCi(context)).toBe(true);

      write(root, WORKFLOW, SPLIT.replace('run: pnpm test:ci', 'run: pnpm x'));
      git(root, 'commit', '-q', '-a', '-m', 'fix');
      write(root, APP_FILE, 'export const one = 4;\n');

      expect(isSuiteLeftToCi(context)).toBe(false);
    });

    test('is still the suite when the fix also edits docs elsewhere', () => {
      const {context} = setup({fixFiles: {'wiki/page.md': 'Text.\n'}});

      expect(isSuiteLeftToCi(context)).toBe(true);
    });
  }
);
