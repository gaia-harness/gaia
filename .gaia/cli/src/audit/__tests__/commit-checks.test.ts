import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {ProcessResult} from '../../util/run-process.js';
import {
  recordCommitChecks,
  RELATED_TESTS_STEP,
  settleCheckedTree,
  startCheckedTree,
} from '../commit-checks.js';
import {realEffects} from '../effects.js';
import {runFixGate} from '../gate.js';
import {recordDirectory} from '../record.js';
import type {FlowContext} from '../state.js';
import {fakeEffects, ok} from './fake-effects.js';
import {committedFiles, fixRound, writeResult} from './fix-round-repo.js';
import {flowContext, scriptedCalls} from './fix-world.js';
import {
  git,
  REAL_CLI_TIMEOUT_MILLISECONDS,
  write,
} from './gate-manifest-repo.js';

// This checkout's copy of the script the commit hook asks.
const HOOK_SCRIPT = path.resolve(
  import.meta.dirname,
  '../../../../scripts/audited-commit-check.sh'
);

const TYPECHECK = 'typecheck\tapps/web\n';
const TESTS = 'test:lint-staged\tapps/web\n';

const ROOT_SCRIPTS = {
  'test:ci':
    'pnpm -r --if-present --no-bail --workspace-concurrency=1 run test:ci',
  typecheck: 'pnpm -r --if-present --no-bail run typecheck',
};

const WEB_SCRIPTS = {
  'test:ci': 'vitest --run --passWithNoTests --coverage --bail 1',
  'test:lint-staged': 'vitest --run --changed --passWithNoTests --bail 1',
  typecheck: 'tsc',
};

const writeWorkspace = (
  root: string,
  {
    packages = ['apps/*'],
    rootScripts = {},
    webScripts = {},
  }: {
    packages?: readonly string[];
    rootScripts?: Record<string, string>;
    webScripts?: Record<string, string>;
  } = {}
): void => {
  write(
    root,
    'package.json',
    JSON.stringify({scripts: {...ROOT_SCRIPTS, ...rootScripts}})
  );
  write(root, 'pnpm-workspace.yaml', JSON.stringify({packages}));
  write(root, '.gaia/packages.json', '[{"name":"web","path":"apps/web"}]');
  write(
    root,
    'apps/web/package.json',
    JSON.stringify({scripts: {...WEB_SCRIPTS, ...webScripts}})
  );
};

let scratch = '';

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'commit-checks-'));
});

afterEach(() => {
  rmSync(scratch, {force: true, recursive: true});
});

const APP_FILE = 'apps/web/app/a.ts';

// A repository whose fix changed one line of the app's code. `onCheck` answers
// each gate step.
const setup = (
  workspace: Parameters<typeof writeWorkspace>[1] = {},
  onCheck: (args: readonly string[]) => ProcessResult = () => ok()
): FlowContext => {
  const root = path.join(scratch, 'repo');

  git(scratch, 'init', '-q', '-b', 'main', root);
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'commit.gpgsign', 'false');
  writeWorkspace(root, workspace);
  write(root, APP_FILE, 'export const one = 1;\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init');
  write(root, APP_FILE, '// First\nexport const one = 2;\n');
  mkdirSync(path.join(scratch, 'audit'));

  return flowContext(fakeEffects(), scriptedCalls([]).call, {
    auditFolder: path.join(scratch, 'audit'),
    base: 'HEAD',
    effects: {
      ...realEffects,
      runAsync: async (_command, args) => onCheck(args),
    },
    mainRoot: path.join(scratch, 'main'),
    root,
  });
};

const passGate = async (context: FlowContext): Promise<boolean> => {
  const {isPassing} = await runFixGate(context, 'fix-1-1', {
    manifestStep: () => {
      throw new Error('no manifest step outside the maintainer repository');
    },
    newFiles: [],
  });

  return isPassing;
};

// What the record of a commit of everything in the working tree says, if one
// is written.
const recordOf = (context: FlowContext): string => {
  git(context.root, 'add', '-A');
  recordCommitChecks(context);

  const tree = git(context.root, 'write-tree').trim();

  return (
    realEffects.readFile(
      path.join(recordDirectory(context.mainRoot), `commit-checks-${tree}`)
    ) ?? ''
  );
};

describe(
  'the record of the checks a commit need not repeat',
  {timeout: REAL_CLI_TIMEOUT_MILLISECONDS},
  () => {
    test('names both checks for the tree the gate passed on', async () => {
      const context = setup();

      expect(await passGate(context)).toBe(true);
      expect(recordOf(context)).toBe(TYPECHECK + TESTS);
    });

    test('names the tests when the gate ran the related ones in place of the suite', async () => {
      const context = setup({rootScripts: {'test:ci': 'pnpm -r run other'}});

      startCheckedTree(context);
      settleCheckedTree(context, {
        isPassing: true,
        passed: [RELATED_TESTS_STEP],
      });

      expect(recordOf(context)).toBe(TESTS);
    });

    test('names both checks when only a comment changed since they passed', async () => {
      const context = setup();

      await passGate(context);
      write(context.root, APP_FILE, '// Second\nexport const one = 2;\n');

      expect(recordOf(context)).toBe(TYPECHECK + TESTS);
    });

    test('names none when code changed since they passed', async () => {
      const context = setup();

      await passGate(context);
      write(context.root, APP_FILE, '// First\nexport const one = 3;\n');

      expect(recordOf(context)).toBe('');
    });

    test('names none when a file changed while the checks ran, even one put back later', async () => {
      const context = setup({}, (args) => {
        if (args[0] === 'typecheck') {
          write(context.root, APP_FILE, 'export const one = 3;\n');
        }

        return ok();
      });
      const checked = readFileSync(path.join(context.root, APP_FILE), 'utf8');

      await passGate(context);
      write(context.root, APP_FILE, checked);

      expect(recordOf(context)).toBe('');
    });

    test('names none after a gate that failed', async () => {
      const context = setup({}, (args) =>
        args[0] === 'test:ci' ? {exitCode: 1, stderr: '', stdout: ''} : ok()
      );

      expect(await passGate(context)).toBe(false);
      expect(recordOf(context)).toBe('');
    });

    test('names only the typecheck when the suite runs outside the gate', async () => {
      const context = setup();

      context.suite = {} as FlowContext['suite'];
      await passGate(context);

      expect(recordOf(context)).toBe(TYPECHECK);
    });

    test.each([
      [
        'the root typecheck leaves members out',
        {
          rootScripts: {
            typecheck: 'pnpm -r --filter ./packages/a run typecheck',
          },
        },
        TESTS,
      ],
      [
        'the root suite runs another script',
        {rootScripts: {'test:ci': 'pnpm -r run test:fast'}},
        TYPECHECK,
      ],
      [
        "the package's suite leaves tests out",
        {webScripts: {'test:ci': 'vitest --run --project unit'}},
        TYPECHECK,
      ],
      [
        "the hook's tests use another configuration",
        {webScripts: {'test:lint-staged': 'vitest --run -c hook.config.ts'}},
        TYPECHECK,
      ],
      [
        'the workspace excludes the package',
        {packages: ['apps/*', '!apps/web']},
        '',
      ],
    ])('leaves a check out when %s', async (_reason, workspace, expected) => {
      const context = setup(workspace);

      await passGate(context);

      expect(recordOf(context)).toBe(expected);
    });

    test("is there for the hook of the fix's own commit, and gone after it", async () => {
      const {before, root} = await fixRound(scratch, 'app/b.ts', {
        steps: (repository) => {
          const answers = path.join(scratch, 'hook-answers');
          const hook = path.join(repository, '.git/hooks/pre-commit');

          write(repository, '.git/info/exclude', '.gaia/cli/\n.gaia/local/\n');
          writeWorkspace(repository);
          git(repository, 'add', '-A');
          git(repository, 'commit', '-q', '-m', 'workspace');
          mkdirSync(path.dirname(hook), {recursive: true});
          writeFileSync(
            hook,
            `#!/bin/sh
for check in typecheck test:lint-staged lint-staged; do
  bash '${HOOK_SCRIPT}' "$PWD" "$check" apps/web && echo "$check" >> '${answers}'
done
exit 0
`
          );
          chmodSync(hook, 0o755);

          return [
            (spec) => {
              write(repository, 'app/b.ts', 'export const b = 1;\n');
              writeResult(spec.prompt, ['app/b.ts']);

              return undefined;
            },
          ];
        },
      });

      expect(committedFiles(root, before)).toStrictEqual(['app/b.ts']);
      expect(readFileSync(path.join(scratch, 'hook-answers'), 'utf8')).toBe(
        'typecheck\ntest:lint-staged\n'
      );
      expect(
        readdirSync(recordDirectory(root)).filter((name) =>
          name.startsWith('commit-checks-')
        )
      ).toStrictEqual([]);
    });
  }
);
