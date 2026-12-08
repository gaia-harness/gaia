import {describe, expect, test} from 'vitest';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {realEffects} from '../effects.js';
import {GATE_PATH_PATTERN, runBounded, runGate, runOracles} from '../gate.js';
import {fakeEffects} from './fake-effects.js';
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
    isMaintainerRepo?: boolean;
  } = {}
) => {
  const world = newWorld({
    auditChanged: options.auditChanged ?? changed,
    changed,
    gate: options.gate ?? {},
  });
  const effects = worldEffects(world);
  const context = flowContext(effects, scriptedCalls([]).call, {
    isMaintainerRepo: options.isMaintainerRepo ?? false,
  });

  return {context, effects, world};
};

describe('runGate fix tier', () => {
  test('a markdown-only fix runs value sets alone', () => {
    const {context, world} = gateIn(['wiki/page.md', '.claude/rules/x.md']);

    expect(runGate(context, 'fix', 'fix-1-1').isPassing).toBe(true);
    expect(ranGateSteps(world)).toEqual(['value-sets']);
  });

  test('a source change runs value sets, typecheck, lint and unit', () => {
    const {context, world} = gateIn(['src/a.ts']);

    runGate(context, 'fix', 'fix-1-1');

    expect(ranGateSteps(world)).toEqual([
      'value-sets',
      'typecheck',
      'lint',
      'unit',
    ]);
  });

  test('a gate-affecting config change runs the full tier', () => {
    const {context, world} = gateIn([
      'apps/web/vitest.config.ts',
      'packages/x/gaia.package.json',
    ]);

    runGate(context, 'fix', 'fix-1-1');

    expect(ranGateSteps(world)).toContain('unit');
  });

  test('the maintainer repo adds the harness round', () => {
    const {context, world} = gateIn(['src/a.ts'], {isMaintainerRepo: true});

    runGate(context, 'fix', 'fix-1-1');

    expect(ranGateSteps(world).at(-1)).toBe('verify-harness');
  });

  test('the maintainer repo runs the harness round on a shell-only fix', () => {
    const {context, world} = gateIn(['.gaia/scripts/x.sh'], {
      isMaintainerRepo: true,
    });

    runGate(context, 'fix', 'fix-1-1');

    expect(ranGateSteps(world)).toEqual(['value-sets', 'verify-harness']);
  });

  test('the first failing step stops the gate and is logged under its header', () => {
    const {context, effects, world} = gateIn(['src/a.ts'], {gate: {lint: [1]}});
    const result = runGate(context, 'fix', 'fix-1-1');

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

  test('every step runs under a deadline', () => {
    const {context, effects} = gateIn(['src/a.ts']);

    runGate(context, 'fix', 'fix-1-1');

    const bounded = effects.runs.filter((run) => run.args[2] === 'bounded-run');

    expect(bounded).toHaveLength(4);
    expect(bounded.every((run) => Number(run.args[3]) > 0)).toBe(true);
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
  test('an audited source change runs e2e, dev smoke and build', () => {
    const {context, world} = gateIn([], {auditChanged: ['apps/web/app/x.tsx']});

    runGate(context, 'final', 'final-1');

    expect(ranGateSteps(world)).toEqual(['e2e', 'dev-smoke', 'build']);
  });

  test('an audited change with no source runs nothing', () => {
    const {context, world} = gateIn([], {auditChanged: ['wiki/x.md']});

    expect(runGate(context, 'final', 'final-1').isPassing).toBe(true);
    expect(ranGateSteps(world)).toEqual([]);
  });

  test('in the maintainer repo a CLI-only change skips the web steps', () => {
    const {context, world} = gateIn([], {
      auditChanged: ['.gaia/cli/src/audit/fix.ts'],
      isMaintainerRepo: true,
    });

    runGate(context, 'final', 'final-1');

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

test('runOracles runs the trusted script and stores its table', () => {
  const {context, effects} = gateIn([]);
  const table = '| Oracle | Status | Result | Output |';

  effects.run = (command, args) => {
    effects.runs.push({args, command});

    return {exitCode: 0, stderr: '', stdout: `${table}\n`};
  };

  expect(runOracles(context)).toBe(table);
  expect(context.state.oracles).toBe(table);
  expect(effects.runs[0]?.args.slice(4)).toEqual([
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

test('runOracles records a script that did not finish', () => {
  const {context, effects} = gateIn([]);

  effects.run = () => ({exitCode: 124, stderr: 'timed out', stdout: ''});

  runOracles(context);

  expect(context.state.oracles).toBe(
    'The oracle script did not finish (exit 124); an oracle it did not reach did not run.'
  );
});
