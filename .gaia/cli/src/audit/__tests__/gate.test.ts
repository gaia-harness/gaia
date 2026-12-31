import {describe, expect, test} from 'vitest';
import {readFileSync} from 'node:fs';
import {runOracles} from '../gate-oracles.js';
import {GATE_PATH_PATTERN} from '../gate-path-pattern.js';
import {lintStep, runFixGate, runGate} from '../gate.js';
import {argvOf, ok} from './fake-effects.js';
import {AUDIT, ranGateSteps} from './fix-world.js';
import {readEvents} from './gate-events.js';
import {gateIn} from './gate-world.js';

const stageNames = (
  files: ReadonlyMap<string, string>,
  auditFolder: string
): string[] =>
  readEvents(files, auditFolder)
    .filter(({kind}) => kind === 'stage-time')
    .map(({name}) => name ?? '');

describe('runGate fix tier', () => {
  test('a markdown-only fix runs value sets alone', async () => {
    const {context, world} = gateIn(['wiki/page.md', '.claude/rules/x.md']);

    const result = await runGate(context, 'fix', 'fix-1-1');

    expect(result.isPassing).toBe(true);
    expect(ranGateSteps(world)).toEqual(['value-sets']);
  });

  test('a source change runs lint before the steps that read what it writes', async () => {
    const {context, world} = gateIn(['src/a.ts']);

    await runGate(context, 'fix', 'fix-1-1');

    expect(ranGateSteps(world)).toEqual([
      'lint',
      'value-sets',
      'typecheck',
      'knip',
      'unit',
    ]);
  });

  test('route types are generated ahead of the lint that reads them, in the folder of a React Router config', async () => {
    const {context, effects} = gateIn(['apps/web/app/routes/new.tsx']);
    const {run, runs} = effects;

    effects.run = (command, args, options) =>
      args.includes(':(glob)**/react-router.config.*') ?
        ok('apps/web/react-router.config.ts\0')
      : run(command, args, options);

    await runGate(context, 'fix', 'fix-1-1');

    const ran = runs.map((call) => argvOf(call).join(' '));
    const typegen = ran.findIndex((argv) =>
      argv.includes('pnpm --filter ./apps/web exec react-router typegen')
    );

    expect(typegen).toBeGreaterThan(-1);
    expect(typegen).toBeLessThan(
      ran.findIndex((argv) => argv.includes('frontend-lint-delta.sh'))
    );
  });

  test('route types are generated once per React Router folder, found by its config or by its Vite plugin', async () => {
    const {context, effects} = gateIn(['apps/web/app/routes/new.tsx']);
    const {run, runs} = effects;

    effects.run = (command, args, options) => {
      if (args.includes(':(glob)**/react-router.config.*')) {
        return ok('apps/web/react-router.config.ts\0');
      }

      if (args.includes('grep') && args.includes('@react-router/dev/vite')) {
        return ok('apps/admin/vite.config.ts\0apps/web/vite.config.ts\0');
      }

      return run(command, args, options);
    };

    await runGate(context, 'fix', 'fix-1-1');

    expect(
      runs
        .map((call) => argvOf(call).join(' '))
        .filter((argv) => argv.includes('react-router typegen'))
        .map((argv) => /--filter (\S+)/.exec(argv)?.[1])
    ).toEqual(['./apps/web', './apps/admin']);
  });

  test('a gate-affecting config change runs the full tier', async () => {
    const {context, world} = gateIn([
      'apps/web/vitest.config.ts',
      'packages/x/gaia.package.json',
    ]);

    await runGate(context, 'fix', 'fix-1-1');

    expect(ranGateSteps(world)).toContain('unit');
  });

  test('the maintainer repo runs the harness round beside typecheck, ahead of unit', async () => {
    const {context, world} = gateIn(['src/a.ts'], {isMaintainerRepo: true});

    await runGate(context, 'fix', 'fix-1-1');

    expect(ranGateSteps(world)).toEqual([
      'lint',
      'value-sets',
      'typecheck',
      'knip',
      'verify-harness',
      'unit',
    ]);
  });

  test('a maintainer fix to CLI source rebuilds the bundles before value sets runs one', async () => {
    const {context, world} = gateIn(['.gaia/cli/src/audit/x.ts'], {
      isMaintainerRepo: true,
    });

    await runGate(context, 'fix', 'fix-1-1');

    expect(ranGateSteps(world).slice(0, 3)).toEqual([
      'cli-bundle',
      'lint',
      'value-sets',
    ]);
  });

  test('a maintainer fix to the CLI package or its TypeScript config rebuilds the bundles too', async () => {
    for (const file of ['.gaia/cli/package.json', '.gaia/cli/tsconfig.json']) {
      const {context, world} = gateIn([file], {isMaintainerRepo: true});

      await runGate(context, 'fix', 'fix-1-1');

      expect(ranGateSteps(world)[0]).toBe('cli-bundle');
    }
  });

  test('a failed bundle build fails the gate before value sets', async () => {
    const {context, world} = gateIn(['.gaia/cli/src/audit/x.ts'], {
      gate: {'cli-bundle': [1]},
      isMaintainerRepo: true,
    });

    const result = await runGate(context, 'fix', 'fix-1-1');

    expect(result).toMatchObject({failedStep: 'cli-bundle', isPassing: false});
    expect(ranGateSteps(world)).toEqual(['cli-bundle']);
  });

  test('a fix outside the CLI inputs, or an adopter fix to CLI source, never rebuilds the bundles', async () => {
    const maintainer = gateIn(['src/a.ts', '.gaia/scripts/x.sh'], {
      isMaintainerRepo: true,
    });
    const adopter = gateIn(['.gaia/cli/src/audit/x.ts']);

    await runGate(maintainer.context, 'fix', 'fix-1-1');
    await runGate(adopter.context, 'fix', 'fix-1-1');

    expect(ranGateSteps(maintainer.world)).not.toContain('cli-bundle');
    expect(ranGateSteps(adopter.world)).not.toContain('cli-bundle');
  });

  test('the maintainer fix tier runs the manifest step after value sets and ahead of the harness round', async () => {
    const {context, effects} = gateIn(['src/a.ts'], {isMaintainerRepo: true});

    await runFixGate(context, 'fix-1-1', {
      manifestStep: () => ({
        args: ['manifest-check'],
        command: 'node',
        name: 'release-manifest',
        timeoutSeconds: 1,
      }),
      newFiles: [],
    });

    const order = effects.runs
      .filter((run) => run.isAsync)
      .map((run) => [run.command, ...run.args].join(' '));

    // The undeclared-files listing opens the tier.
    expect(order.slice(1, 7)).toEqual([
      `bash .gaia/scripts/frontend-lint-delta.sh --root . --working-tree --base ${context.base}`,
      '.gaia/cli/gaia value-sets',
      'node manifest-check',
      'pnpm typecheck',
      'bash .gaia/scripts/push-knip.sh --working-tree .',
      'bash .gaia/tests/verify-harness.sh round',
    ]);
  });

  test('an adopter fix tier never builds the manifest step', async () => {
    const {context} = gateIn(['src/a.ts']);

    await expect(
      runFixGate(context, 'fix-1-1', {
        manifestStep: () => {
          throw new Error('built');
        },
        newFiles: [],
      })
    ).resolves.toMatchObject({isPassing: true});
  });

  test('the manifest step is built only at its turn, after the steps before it pass', async () => {
    const cases: {
      gate: Record<string, number[]>;
      ranBeforeBuild: string[] | undefined;
    }[] = [
      {gate: {}, ranBeforeBuild: ['cli-bundle', 'lint', 'value-sets']},
      {gate: {'cli-bundle': [1]}, ranBeforeBuild: undefined},
      {gate: {'value-sets': [1]}, ranBeforeBuild: undefined},
    ];

    for (const {gate, ranBeforeBuild} of cases) {
      const {context, world} = gateIn(['.gaia/cli/src/audit/x.ts'], {
        gate,
        isMaintainerRepo: true,
      });
      let ranAtBuild: string[] | undefined;

      await runFixGate(context, 'fix-1-1', {
        manifestStep: () => {
          ranAtBuild = ranGateSteps(world);

          return {
            args: ['manifest-check'],
            command: 'node',
            name: 'release-manifest',
            timeoutSeconds: 1,
          };
        },
        newFiles: [],
      });

      expect(ranAtBuild).toEqual(ranBeforeBuild);
    }
  });

  test("the harness round measures line growth from the PR base and is told the audit's starting head", async () => {
    const {context, effects} = gateIn(['src/a.ts'], {isMaintainerRepo: true});

    await runGate(context, 'fix', 'fix-1-1');

    const harness = effects.runs.find((run) =>
      run.args.includes('.gaia/tests/verify-harness.sh')
    );

    expect(harness?.options?.env).toMatchObject({
      GAIA_VERIFY_LINE_LIMIT_AUDITED_HEAD: context.preAuditHead,
      GAIA_VERIFY_LINE_LIMIT_BASE: context.preAuditHead,
      GAIA_VERIFY_LINE_LIMIT_PULL_REQUEST_BASE: context.base,
    });
    expect(context.preAuditHead).not.toBe(context.base);
  });

  test('the maintainer repo runs the harness round on a shell-only fix', async () => {
    const {context, world} = gateIn(['.gaia/scripts/x.sh'], {
      isMaintainerRepo: true,
    });

    await runGate(context, 'fix', 'fix-1-1');

    expect(ranGateSteps(world)).toEqual(['value-sets', 'verify-harness']);
  });

  // A security writer's test named in the log takes the repair from the fixer.
  test('a failing step is logged without naming the declared files', async () => {
    const {context, effects} = gateIn(['src/a.ts'], {gate: {typecheck: [1]}});

    const {failedStep, logFile} = await runFixGate(context, 'fix-1-1', {
      manifestStep: () => ({
        args: [],
        command: 'true',
        name: 'manifest',
        timeoutSeconds: 1,
      }),
      newFiles: ['src/a.ts', 'test/auth.test.ts'],
    });

    expect(failedStep).toBe('typecheck');
    expect(effects.files.get(logFile)).not.toContain('test/auth.test.ts');
  });

  test('the first failing step stops the gate and is logged under its header', async () => {
    const {context, effects, world} = gateIn(['src/a.ts'], {gate: {lint: [1]}});
    const result = await runGate(context, 'fix', 'fix-1-1');

    expect(result).toEqual({
      failedLog: expect.stringContaining('===== lint exit 1'),
      failedStep: 'lint',
      isPassing: false,
      logFile: `${AUDIT}/gate-fix-1-1.log`,
    });
    expect(ranGateSteps(world)).toEqual(['lint']);
    expect(effects.files.get(result.logFile)).toMatch(
      /===== lint: bash \S+frontend-lint-delta\.sh[\s\S]*===== lint exit 1\n$/
    );
  });

  test.each([
    ['is replaced by a full lint', 'unknown argument: --working-tree', true],
    ['fails the gate', 'could not read the diff', false],
  ])(
    'a lint script that exits 2 %s when it says: %s',
    async (_outcome, stderr, isPassing) => {
      const {context, effects} = gateIn(['src/a.ts']);
      const {runAsync} = effects;

      effects.runAsync = async (command, args, options) =>
        args.includes(lintStep.args[0] ?? '') ?
          {exitCode: 2, stderr, stdout: ''}
        : runAsync(command, args, options);

      const result = await runGate(context, 'fix', 'fix-1-1');

      expect(result.isPassing).toBe(isPassing);
    }
  );

  test('a branch without the lint script is not failed for that', async () => {
    const {context, effects} = gateIn(['src/a.ts']);
    const {runAsync} = effects;

    effects.runAsync = async (command, args, options) =>
      args.includes(lintStep.args[0] ?? '') ?
        {
          exitCode: 127,
          stderr: 'bash: frontend-lint-delta.sh: No such file or directory',
          stdout: '',
        }
      : runAsync(command, args, options);

    const result = await runGate(context, 'fix', 'fix-1-1');

    expect(result.isPassing).toBe(true);
  });

  test.each([
    [2, 'unknown argument: --working-tree'],
    [127, 'bash: frontend-lint-delta.sh: No such file or directory'],
  ])(
    'a lint script too old or missing (exit %i) is replaced by a full lint that can fail',
    async (exitCode, stderr) => {
      const {context, effects} = gateIn(['src/a.ts']);
      const {runAsync} = effects;

      effects.runAsync = async (command, args, options) => {
        if (args.includes(lintStep.args[0] ?? '')) {
          return {exitCode, stderr, stdout: ''};
        }

        return command === 'pnpm' && args.join(' ') === 'lint' ?
            {exitCode: 1, stderr: 'lint error in packages/lib', stdout: ''}
          : runAsync(command, args, options);
      };

      const result = await runGate(context, 'fix', 'fix-1-1');

      expect(result).toMatchObject({failedStep: 'lint', isPassing: false});
      expect(result.failedLog).toContain('===== lint: pnpm lint\n');
      expect(result.failedLog).toContain('lint error in packages/lib');
    }
  );

  test('the gate page names the command the lint step runs', () => {
    const page = readFileSync(
      new URL('../../../../../wiki/decisions/Quality Gate.md', import.meta.url),
      'utf8'
    );

    expect(page).toContain([lintStep.command, ...lintStep.args].join(' '));
  });

  test('every step runs under a deadline', async () => {
    const {context, effects} = gateIn(['src/a.ts']);

    await runGate(context, 'fix', 'fix-1-1');

    const bounded = effects.runs.filter((run) => run.isAsync);

    expect(bounded).toHaveLength(5);
    expect(bounded.every((run) => (run.options?.timeoutSeconds ?? 0) > 0)).toBe(
      true
    );
  });
});

describe('runGate final tier', () => {
  test('an audited source change runs e2e, dev smoke and build', async () => {
    const {context, world} = gateIn([], {auditChanged: ['apps/web/app/x.tsx']});

    await runGate(context, 'final', 'final-1');

    expect(ranGateSteps(world)).toEqual(['e2e', 'dev-smoke', 'build']);
  });

  test('a dev smoke step that says it skipped is logged as skipped, never as passed', async () => {
    const {context, effects} = gateIn([], {
      auditChanged: ['apps/web/app/x.tsx'],
    });
    const {files, runAsync} = effects;

    effects.runAsync = async (command, args, options) => {
      const result = await runAsync(command, args, options);

      return args.includes('.gaia/scripts/dev-smoke.sh') ?
          {
            ...result,
            stdout: 'GAIA dev smoke: skipped, no server was tested.\n',
          }
        : result;
    };

    const result = await runGate(context, 'final', 'final-1');
    const gateEvent = readEvents(files, AUDIT).find(
      ({kind}) => kind === 'gate'
    );

    expect(result.isPassing).toBe(true);
    expect(gateEvent).toMatchObject({
      passed: 'e2e,build',
      skipped: 'dev-smoke',
    });
  });

  test('an audited change with no source runs nothing', async () => {
    const {context, world} = gateIn([], {auditChanged: ['wiki/x.md']});

    const result = await runGate(context, 'final', 'final-1');

    expect(result.isPassing).toBe(true);
    expect(ranGateSteps(world)).toEqual([]);
  });

  test('in the maintainer repo a CLI-only change skips the web steps', async () => {
    const {context, world} = gateIn([], {
      auditChanged: ['.gaia/cli/src/audit/fix.ts'],
      isMaintainerRepo: true,
    });

    await runGate(context, 'final', 'final-1');

    expect(ranGateSteps(world)).toEqual([]);
  });
});

test('the path pattern matches the page skip list', () => {
  const matches = [
    'a.tsx',
    'x/y.css',
    'package.json',
    'apps/web/package.json',
    'pnpm-lock.yaml',
    'tsconfig.base.json',
    'apps/web/eslint.config.mjs',
    '.gaia/packages.json',
  ];

  expect(matches.filter((file) => GATE_PATH_PATTERN.test(file))).toEqual(
    matches
  );
  expect(
    ['README.md', 'wiki/a.md', 'image.png'].some((file) =>
      GATE_PATH_PATTERN.test(file)
    )
  ).toBe(false);
});

test('runOracles runs the trusted script and writes its table beside the outputs', async () => {
  const {context, effects} = gateIn([]);
  const table = '| Oracle | Status | Result | Output |';

  effects.runAsync = async (command, args) => {
    effects.runs.push({args, command});

    return {exitCode: 0, stderr: '', stdout: `${table}\n`};
  };

  await runOracles(context);

  expect(effects.files.get(`${AUDIT}/oracles/results.md`)).toBe(`${table}\n`);
  expect(stageNames(effects.files, context.auditFolder)).toEqual(['Oracles']);
  expect(argvOf(effects.runs[0] ?? {args: [], command: ''})).toEqual([
    'bash',
    '/machinery/.gaia/scripts/audit-frontend-oracles.sh',
    '--root',
    '/tree',
    '--base',
    'base',
    '--out',
    `${AUDIT}/oracles`,
  ]);
});

test('runOracles records a script that did not finish', async () => {
  const {context, effects} = gateIn([]);

  effects.runAsync = async () => ({
    exitCode: 124,
    stderr: 'timed out',
    stdout: '',
  });

  await runOracles(context);

  expect(effects.files.get(`${AUDIT}/oracles/results.md`)).toBe(
    'The oracle script did not finish (exit 124); an oracle it did not reach did not run.\n'
  );
});

const ORACLE_TABLE = (rows: {advisories: string; knip: string}): string =>
  [
    '| Oracle | Status | Result | Output |',
    '|---|---|---|---|',
    '| react-doctor | skipped: no .ts or .tsx change | - | /out/r.txt |',
    `| knip | ${rows.knip} | /out/knip.json |`,
    `| advisories | ${rows.advisories} | /out/advisories.json |`,
  ].join('\n');

const CLEAN_KNIP = 'ran (exit 1) | 3 issues';
const NO_ADVISORY = 'ran (exit 0) | No high/critical advisories';

test.each([
  ['nothing to tell', {advisories: NO_ADVISORY, knip: CLEAN_KNIP}, 0, []],
  [
    'advisories',
    {
      advisories:
        'ran (exit 0) | 2 high/critical surfaced; 1 acknowledged suppressed',
      knip: CLEAN_KNIP,
    },
    2,
    [],
  ],
  [
    'only acknowledged advisories',
    {
      advisories:
        'ran (exit 0) | 0 high/critical surfaced; 2 acknowledged suppressed',
      knip: CLEAN_KNIP,
    },
    0,
    [],
  ],
  [
    'a failed oracle and no advisory source',
    {
      advisories: 'ran (exit 0) | source unavailable',
      knip: 'failed (exit 2) | see output',
    },
    0,
    ['knip', 'advisories'],
  ],
  [
    'a payload it could not read',
    {advisories: 'ran (exit 0) | see output', knip: CLEAN_KNIP},
    0,
    ['advisories'],
  ],
])(
  'runOracles keeps for the summary %s',
  async (_case, rows, advisories, unfinished) => {
    const {context, effects} = gateIn([]);

    effects.runAsync = async () => ({
      exitCode: 0,
      stderr: '',
      stdout: ORACLE_TABLE(rows),
    });

    await runOracles(context);

    expect(context.state.oracles).toEqual({advisories, unfinished});
  }
);

test('runOracles names every oracle a stopped script printed no row for', async () => {
  const {context, effects} = gateIn([]);

  effects.runAsync = async () => ({exitCode: 124, stderr: '', stdout: ''});

  await runOracles(context);

  expect(context.state.oracles).toEqual({
    advisories: 0,
    unfinished: ['react-doctor', 'knip', 'advisories'],
  });
});
