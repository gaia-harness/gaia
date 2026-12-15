import {describe, expect, test} from 'vitest';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {realEffects} from '../effects.js';
import {FixAbandoned} from '../fix-abandoned.js';
import {GATE_PATH_PATTERN} from '../gate-path-pattern.js';
import {runBounded, runFixGate, runGate, runOracles} from '../gate.js';
import {argvOf, fakeEffects} from './fake-effects.js';
import {
  AUDIT,
  flowContext,
  newWorld,
  ranGateSteps,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

const gateIn = (
  changed: string[],
  options: {
    auditChanged?: string[];
    gate?: Record<string, number[]>;
    gateOutput?: Record<string, string[]>;
    isMaintainerRepo?: boolean;
  } = {}
) => {
  const world = newWorld({
    auditChanged: options.auditChanged ?? changed,
    changed,
    gate: options.gate ?? {},
    gateOutput: options.gateOutput ?? {},
  });
  const effects = worldEffects(world);
  const context = flowContext(effects, scriptedCalls([]).call, {
    isMaintainerRepo: options.isMaintainerRepo ?? false,
  });

  return {context, effects, world};
};

// The manifest check's `--json` report with these files missing and extra.
const driftReport = (missing: string[], extra: string[] = []): string =>
  JSON.stringify({
    drift: [],
    extra: extra.map((file) => ({actual: 'shipped', file})),
    missing: missing.map((file) => ({expected: 'shipped', file})),
    regionDrift: [],
  });

// The report with one region missing these files.
const regionReport = (missing: string[]): string =>
  JSON.stringify({
    drift: [],
    extra: [],
    missing: [],
    regionDrift: [{extra: [], missing, regionId: 'docs'}],
  });

describe('runGate fix tier', () => {
  test('a markdown-only fix runs value sets alone', async () => {
    const {context, world} = gateIn(['wiki/page.md', '.claude/rules/x.md']);

    const result = await runGate(context, 'fix', 'fix-1-1');

    expect(result.isPassing).toBe(true);
    expect(ranGateSteps(world)).toEqual(['value-sets']);
  });

  test('a source change runs value sets, typecheck, lint and unit', async () => {
    const {context, world} = gateIn(['src/a.ts']);

    await runGate(context, 'fix', 'fix-1-1');

    expect(ranGateSteps(world)).toEqual([
      'value-sets',
      'typecheck',
      'lint',
      'unit',
    ]);
  });

  test('a gate-affecting config change runs the full tier', async () => {
    const {context, world} = gateIn([
      'apps/web/vitest.config.ts',
      'packages/x/gaia.package.json',
    ]);

    await runGate(context, 'fix', 'fix-1-1');

    expect(ranGateSteps(world)).toContain('unit');
  });

  test('the maintainer repo runs the harness round and the manifest check ahead of typecheck, lint and unit', async () => {
    const {context, world} = gateIn(['src/a.ts'], {isMaintainerRepo: true});

    await runGate(context, 'fix', 'fix-1-1');

    expect(ranGateSteps(world)).toEqual([
      'value-sets',
      'verify-harness',
      'release-manifest',
      'typecheck',
      'lint',
      'unit',
    ]);
  });

  test("the harness round measures line growth from the audit's starting head, not the PR base", async () => {
    const {context, effects} = gateIn(['src/a.ts'], {isMaintainerRepo: true});

    await runGate(context, 'fix', 'fix-1-1');

    const harness = effects.runs.find((run) =>
      run.args.includes('.gaia/tests/verify-harness.sh')
    );

    expect(harness?.options?.env?.GAIA_VERIFY_LINE_LIMIT_BASE).toBe(
      context.preAuditHead
    );
    expect(context.preAuditHead).not.toBe(context.base);
  });

  test('the maintainer repo runs the harness round on a shell-only fix', async () => {
    const {context, world} = gateIn(['.gaia/scripts/x.sh'], {
      isMaintainerRepo: true,
    });

    await runGate(context, 'fix', 'fix-1-1');

    expect(ranGateSteps(world)).toEqual([
      'value-sets',
      'verify-harness',
      'release-manifest',
    ]);
  });

  test("the manifest check reads an index copy holding the fixer's new files", async () => {
    const {context, effects} = gateIn(['.gaia/audit/prompts/new.md'], {
      isMaintainerRepo: true,
    });

    await runGate(context, 'fix', 'fix-1-1');

    const indexFile = `${AUDIT}/index-gate`;
    const staged = effects.runs.find(
      (run) => run.command === 'git' && run.args.at(-2) === 'add'
    );
    const manifest = effects.runs.find((run) =>
      run.args.includes('.gaia/cli/gaia-maintainer')
    );

    expect(staged?.args.at(-1)).toBe('-A');
    expect(staged?.options?.env?.GIT_INDEX_FILE).toBe(indexFile);
    expect(manifest?.options?.env?.GIT_INDEX_FILE).toBe(indexFile);
  });

  test('the manifest check stages only the paths the commit will stage', async () => {
    const {context, effects} = gateIn(['src/a.ts', 'notes.tmp.md'], {
      isMaintainerRepo: true,
    });

    await runFixGate(context, 'fix-1-1', ['src/a.ts']);

    const staged = effects.runs.find(
      (run) => run.command === 'git' && run.args.includes('add')
    );

    expect(staged?.args.slice(-3)).toEqual(['-A', '--', 'src/a.ts']);
  });

  test('abandons the fix rather than check the manifest on the real index', async () => {
    const {context, world} = gateIn(['.gaia/audit/prompts/new.md'], {
      isMaintainerRepo: true,
    });

    world.addExit = 1;

    await expect(
      runFixGate(context, 'fix-1-1', ['.gaia/audit/prompts/new.md'])
    ).rejects.toBeInstanceOf(FixAbandoned);
    expect(ranGateSteps(world)).not.toContain('release-manifest');
  });

  test('a manifest gap the real index already reports passes as pre-existing', async () => {
    const {context} = gateIn(['src/x.ts'], {
      gate: {'release-manifest': [1, 1]},
      gateOutput: {
        'release-manifest': [
          driftReport(['app/a.ts']),
          driftReport(['app/a.ts']),
        ],
      },
      isMaintainerRepo: true,
    });

    const result = await runFixGate(context, 'fix-1-1', ['src/x.ts']);

    expect(result.isPassing).toBe(true);
  });

  test("a pre-existing gap passes beside the fix's own answered new file", async () => {
    const {context} = gateIn(['src/x.ts'], {
      gate: {'release-manifest': [1, 1]},
      gateOutput: {
        // The real index lists no file the fixer made, so its answer reads
        // as extra there.
        'release-manifest': [
          driftReport(['app/a.ts']),
          driftReport(['app/a.ts'], ['app/b.ts']),
        ],
      },
      isMaintainerRepo: true,
    });

    const result = await runFixGate(context, 'fix-1-1', ['src/x.ts']);

    expect(result.isPassing).toBe(true);
  });

  test('a manifest check whose staged run prints no report fails the gate', async () => {
    const {context} = gateIn(['src/x.ts'], {
      gate: {'release-manifest': [1, 1]},
      gateOutput: {'release-manifest': ['timed out', 'timed out']},
      isMaintainerRepo: true,
    });

    const result = await runFixGate(context, 'fix-1-1', ['src/x.ts']);

    expect(result).toMatchObject({
      failedStep: 'release-manifest',
      isPassing: false,
    });
  });

  test('ends the gate log with the manifest drift the fix made', async () => {
    const {context, effects} = gateIn(['src/x.ts'], {
      gate: {'release-manifest': [1, 1]},
      gateOutput: {
        'release-manifest': [
          driftReport(['app/a.ts', 'app/c.ts']),
          driftReport(['app/a.ts'], ['app/b.ts']),
        ],
      },
      isMaintainerRepo: true,
    });

    const {logFile} = await runFixGate(context, 'fix-1-1', ['src/x.ts']);
    const log = effects.files.get(logFile) ?? '';
    const tail = log.slice(log.lastIndexOf('(real index)'));

    expect(tail).toContain('app/c.ts');
    expect(tail).not.toContain('app/a.ts');
    expect(tail).not.toContain('app/b.ts');
  });

  test('a real index that gives no drift report fails the gate and says so, listing the staged drift', async () => {
    const {context, effects} = gateIn(['src/x.ts'], {
      gate: {'release-manifest': [1, 1]},
      gateOutput: {
        'release-manifest': [driftReport(['app/a.ts']), 'timed out'],
      },
      isMaintainerRepo: true,
    });

    const result = await runFixGate(context, 'fix-1-1', ['src/x.ts']);
    const log = effects.files.get(result.logFile) ?? '';
    const tail = log.slice(log.lastIndexOf('(real index)'));

    expect(result).toMatchObject({
      failedStep: 'release-manifest',
      isPassing: false,
    });
    expect(tail).toContain('no drift report from the real index');
    expect(tail).toContain('app/a.ts');
    expect(tail).not.toContain('drift the fix made');
  });

  test('the gate log keeps what the real index run printed', async () => {
    const {context, effects} = gateIn(['src/x.ts'], {
      gate: {'release-manifest': [1, 1]},
      gateOutput: {
        'release-manifest': [driftReport(['app/a.ts']), 'manifest crashed'],
      },
      isMaintainerRepo: true,
    });

    const {logFile} = await runFixGate(context, 'fix-1-1', ['src/x.ts']);

    expect(effects.files.get(logFile)).toContain('manifest crashed');
  });

  test('a fix that narrows a region drift the real index already reports passes', async () => {
    const {context} = gateIn(['src/x.ts'], {
      gate: {'release-manifest': [1, 1]},
      gateOutput: {
        'release-manifest': [
          regionReport(['b.md']),
          regionReport(['a.md', 'b.md']),
        ],
      },
      isMaintainerRepo: true,
    });

    const result = await runFixGate(context, 'fix-1-1', ['src/x.ts']);

    expect(result.isPassing).toBe(true);
  });

  test("logs the real index's manifest run", async () => {
    const {context, effects} = gateIn(['src/x.ts'], {
      gate: {'release-manifest': [1, 1]},
      gateOutput: {
        'release-manifest': [
          driftReport(['app/a.ts']),
          driftReport(['app/a.ts']),
        ],
      },
      isMaintainerRepo: true,
    });

    const {logFile} = await runFixGate(context, 'fix-1-1', ['src/x.ts']);

    expect(effects.files.get(logFile)).toContain(
      '===== release-manifest (real index) exit 1'
    );
  });

  test('a manifest gap only the staged copy reports fails the gate', async () => {
    const {context} = gateIn(['src/x.ts'], {
      gate: {'release-manifest': [1, 0]},
      isMaintainerRepo: true,
    });

    const result = await runFixGate(context, 'fix-1-1', ['src/x.ts']);

    expect(result).toMatchObject({
      failedStep: 'release-manifest',
      isPassing: false,
    });
  });

  test('outside the maintainer repo no manifest check runs', async () => {
    const {context, effects, world} = gateIn(['src/a.ts']);

    await runGate(context, 'fix', 'fix-1-1');

    expect(ranGateSteps(world)).not.toContain('release-manifest');
    expect(
      effects.runs.some(
        (run) => run.command === 'git' && run.args.includes('add')
      )
    ).toBe(false);
  });

  test('the first failing step stops the gate and is logged under its header', async () => {
    const {context, effects, world} = gateIn(['src/a.ts'], {gate: {lint: [1]}});
    const result = await runGate(context, 'fix', 'fix-1-1');

    expect(result).toEqual({
      failedStep: 'lint',
      isPassing: false,
      logFile: `${AUDIT}/gate-fix-1-1.log`,
    });
    expect(ranGateSteps(world)).toEqual(['value-sets', 'typecheck', 'lint']);
    expect(effects.files.get(result.logFile)).toMatch(
      /===== lint: pnpm lint\n[\s\S]*===== lint exit 1\n$/
    );
  });

  test('every step runs under a deadline', async () => {
    const {context, effects} = gateIn(['src/a.ts']);

    await runGate(context, 'fix', 'fix-1-1');

    const bounded = effects.runs.filter((run) => run.isAsync);

    expect(bounded).toHaveLength(4);
    expect(bounded.every((run) => (run.options?.timeoutSeconds ?? 0) > 0)).toBe(
      true
    );
  });
});

describe('runBounded', () => {
  test('a run past its deadline exits 124 and says so on stderr', () => {
    const result = runBounded({effects: realEffects, root: tmpdir()}, 1, [
      'sleep',
      '10',
    ]);

    expect(result.exitCode).toBe(124);
    expect(result.stderr.trim()).toBe('timed out after 1s');
  });

  test('a run inside its deadline keeps its own exit status however far the shell second counter reads', () => {
    // bash seeds `$SECONDS` from the environment, which stands in for a
    // command that finishes just inside its bound across second boundaries.
    const result = runBounded({effects: realEffects, root: tmpdir()}, 5, {
      argv: ['false'],
      env: {...process.env, SECONDS: '100'},
    });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('');
  });

  test('a command that exited before the deadline is no timeout while it waits to be reaped', () => {
    // The command stops the wrapper, so it stays unreaped, with a grandchild
    // left in its group, when the watcher wakes. TERM is ignored before the
    // fork so the grandchild never has an untrapped moment, and the pause
    // before STOP lets the wrapper fork its watcher first. The grandchild
    // resumes the wrapper; the backstop, in a group of its own (`set -m`) that
    // the watcher cannot kill, keeps a lost resume from hanging this
    // synchronous run past any vitest timeout.
    const result = runBounded({effects: realEffects, root: tmpdir()}, 3, [
      'bash',
      '-c',
      [
        "trap '' TERM",
        'set -m',
        '(sleep 15; kill -CONT $PPID) >/dev/null 2>&1 &',
        'set +m',
        '(sleep 6; kill -CONT $PPID) >/dev/null 2>&1 &',
        'sleep 1',
        'kill -STOP $PPID',
      ].join('\n'),
    ]);

    expect(result.exitCode).toBe(0);
    // Not an empty stderr: bash's job control can warn there on its own.
    expect(result.stderr).not.toContain('timed out');
  }, 20_000);

  test('a grandchild left holding stdout does not hold the run past the bound', () => {
    // The bound is seconds wide against milliseconds of work, for a loaded CI
    // runner; the failure it catches is the grandchild's 30-second hang.
    const started = Date.now();
    const result = runBounded({effects: realEffects, root: tmpdir()}, 60, [
      'bash',
      '-c',
      '(sleep 30) & echo done',
    ]);

    expect(Date.now() - started).toBeLessThan(10_000);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('done\n');
  }, 40_000);

  test('a command runs when mktemp fails', () => {
    const stubs = mkdtempSync(path.join(tmpdir(), 'bounded-run-'));

    writeFileSync(path.join(stubs, 'mktemp'), '#!/bin/sh\nexit 1\n', {
      mode: 0o755,
    });

    const result = runBounded({effects: realEffects, root: tmpdir()}, 5, {
      argv: ['echo', 'ran'],
      env: {...process.env, PATH: `${stubs}:${process.env.PATH ?? ''}`},
    });

    rmSync(stubs, {force: true, recursive: true});

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('ran\n');
  });

  test('the bounded child reads the input on its stdin', () => {
    const result = runBounded({effects: realEffects, root: tmpdir()}, 5, {
      argv: ['cat'],
      input: 'scrubbed text',
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('scrubbed text');
  });

  test('takes the environment only from the command, never from the context', () => {
    const effects = fakeEffects();
    const context = {effects, env: {LEAKED: '1'}, root: '/tree'};

    runBounded(context, 5, ['true']);
    runBounded(context, 5, {argv: ['true'], env: {CHOSEN: '1'}, input: 'in'});

    expect(effects.runs.map((run) => run.options?.env)).toEqual([
      undefined,
      {CHOSEN: '1'},
    ]);
    expect(effects.runs[1]?.options?.input).toBe('in');
  });
});

describe('runGate final tier', () => {
  test('an audited source change runs e2e, dev smoke and build', async () => {
    const {context, world} = gateIn([], {auditChanged: ['apps/web/app/x.tsx']});

    await runGate(context, 'final', 'final-1');

    expect(ranGateSteps(world)).toEqual(['e2e', 'dev-smoke', 'build']);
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

test('runOracles runs the trusted script and stores its table', async () => {
  const {context, effects} = gateIn([]);
  const table = '| Oracle | Status | Result | Output |';

  effects.runAsync = async (command, args) => {
    effects.runs.push({args, command});

    return {exitCode: 0, stderr: '', stdout: `${table}\n`};
  };

  expect(await runOracles(context)).toBe(table);
  expect(context.state.oracles).toBe(table);
  expect(context.state.stageTimings.map(({name}) => name)).toEqual(['Oracles']);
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

  expect(context.state.oracles).toBe(
    'The oracle script did not finish (exit 124); an oracle it did not reach did not run.'
  );
});
