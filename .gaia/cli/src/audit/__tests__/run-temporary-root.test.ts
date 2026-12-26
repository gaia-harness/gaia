import {describe, expect, test, vi} from 'vitest';
import {readdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {AuditStop} from '../audit-stop.js';
import {realEffects, withTemporaryRoot} from '../effects.js';
import type {AuditFlow} from '../index.js';
import {runAudit} from '../index.js';
import {argvOf, fail, fakeEffects} from './fake-effects.js';
import {
  captureOutput,
  isRootRemoved,
  OPTIONS,
  output,
  passingEffects,
  registerDriverDirectories,
  TEMP_ROOT,
  throwing,
} from './index-harness.js';

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '../../../../..');
const temporaryDirectory = registerDriverDirectories();

captureOutput();

describe('the run temp root', () => {
  test.each<[string, AuditFlow]>([
    ['a clean', async () => {}],
    [
      'a parked',
      throwing(new AuditStop('parked', 'the judge could not decide')),
    ],
    ['an interrupted', throwing(new AuditStop('interrupted', 'rate limit'))],
    ['a failed', throwing(new TypeError('boom'))],
  ])('%s run removes it', async (_ending, flow) => {
    const effects = passingEffects();
    let seen = '';

    await runAudit(effects, OPTIONS, async (session) => {
      seen = session.temporaryRoot;
      await flow(session);
    });

    expect(seen).toBe(TEMP_ROOT);
    expect(isRootRemoved(effects)).toBe(true);
  });

  test('a step outside the flow that throws still removes it', async () => {
    const effects = passingEffects();
    const append = effects.appendFile;

    effects.appendFile = (filePath, text) => {
      if (text.includes('"kind":"start"')) throw new Error('disk full');
      append(filePath, text);
    };

    await expect(runAudit(effects, OPTIONS, async () => {})).rejects.toThrow(
      'disk full'
    );
    expect(isRootRemoved(effects)).toBe(true);
  });

  test('--keep-temp keeps it and names it on stderr', async () => {
    const effects = passingEffects();

    await runAudit(effects, {...OPTIONS, isKeepTemp: true}, async () => {});

    expect(isRootRemoved(effects)).toBe(false);
    expect(output.stderr).toContain(`kept temp root ${TEMP_ROOT}`);
  });

  test('every process the run starts gets it as TMPDIR', async () => {
    const effects = passingEffects();

    await runAudit(effects, OPTIONS, async (session) => {
      session.effects.run('true', []);
      await session.effects.runAsync('true', []);
    });

    const flowRuns = effects.runs.filter((run) => run.command === 'true');

    expect(flowRuns.map((run) => run.options?.env?.TMPDIR)).toEqual([
      TEMP_ROOT,
      TEMP_ROOT,
    ]);
  });

  test('the model context a run hands its calls starts children with it as TMPDIR', async () => {
    const effects = passingEffects();

    await runAudit(effects, OPTIONS, async (session) => {
      session.model.effects.spawnDetached({
        args: [],
        command: 'claude',
        cwd: '/tree',
        env: {},
        stderrFile: '/e',
        stdoutFile: '/o',
      });
    });

    expect(effects.spawned[0]?.env.TMPDIR).toBe(TEMP_ROOT);
  });

  test('every process after the root is made, publish included, gets it, and the root goes last', async () => {
    const effects = passingEffects();

    await runAudit(effects, OPTIONS, async () => {});

    const madeAt = effects.runs.findIndex((run) => run.command === 'mktemp');
    const afterRoot = effects.runs.slice(madeAt + 1, -1);

    expect(afterRoot.some((run) => argvOf(run)[0] === 'gh')).toBe(true);
    expect(
      afterRoot.filter((run) => run.options?.env?.TMPDIR !== TEMP_ROOT)
    ).toEqual([]);
    expect(argvOf(effects.runs.at(-1)!).join(' ')).toBe(`rm -rf ${TEMP_ROOT}`);
  });

  test('a signal listener stays installed from the flow end until the root is removed', async () => {
    let listeners = 0;
    let isFlowOver = false;
    const afterFlow: {command: string; listeners: number}[] = [];
    const effects = passingEffects((call) => {
      if (isFlowOver) afterFlow.push({command: argvOf(call)[0]!, listeners});

      return undefined;
    });
    const register = effects.onSignal;

    effects.onSignal = (handler) => {
      const remove = register(handler);

      listeners += 1;

      return () => {
        listeners -= 1;
        remove();
      };
    };

    await runAudit(effects, OPTIONS, async () => {
      isFlowOver = true;
    });

    expect(afterFlow.map((run) => run.command)).toEqual(
      expect.arrayContaining(['gh', 'rm'])
    );
    expect(afterFlow.filter((run) => run.listeners === 0)).toEqual([]);
    expect(listeners).toBe(0);
  });

  test('a root it cannot remove is named on stderr', async () => {
    const effects = passingEffects((call) =>
      call.command === 'rm' ? fail('busy', 1) : undefined
    );

    await runAudit(effects, OPTIONS, async () => {});

    expect(output.stderr).toContain(`could not remove temp root ${TEMP_ROOT}`);
  });

  test('a model child, started detached, gets it as TMPDIR too', () => {
    const effects = fakeEffects();

    withTemporaryRoot(effects, TEMP_ROOT).spawnDetached({
      args: [],
      command: 'claude',
      cwd: '/tree',
      env: {GAIA_AUDIT_CHILD: '1'},
      stderrFile: '/e',
      stdoutFile: '/o',
    });

    // Claude Code's own session folders follow `CLAUDE_CODE_TMPDIR`.
    expect(effects.spawned[0]?.env).toEqual({
      CLAUDE_CODE_TMPDIR: TEMP_ROOT,
      GAIA_AUDIT_CHILD: '1',
      TMPDIR: TEMP_ROOT,
    });
  });

  test("an audit script killed before its own cleanup leaves its folder inside the root, not the system's", async () => {
    const root = temporaryDirectory();
    const bin = temporaryDirectory();

    // The baseline's first git call follows its mktemp; this git kills the
    // script there, and SIGKILL skips its EXIT trap. Only the script's
    // template keeps the folder in the root: a bare macOS `mktemp -d` ignores TMPDIR.
    writeFileSync(path.join(bin, 'git'), '#!/bin/sh\nkill -KILL "$PPID"\n', {
      mode: 0o755,
    });

    await withTemporaryRoot(realEffects, root).runAsync(
      'bash',
      [
        path.join(REPOSITORY_ROOT, '.gaia/scripts/audit-fix-verify.sh'),
        'baseline',
        '--root',
        bin,
        '--round',
        '1',
        '--out',
        path.join(bin, 'baseline.json'),
      ],
      {env: {...process.env, PATH: `${bin}:${process.env.PATH}`}}
    );

    expect(
      readdirSync(root).filter((name) => name.startsWith('audit-fix-verify.'))
    ).toHaveLength(1);
  });

  test('a root that cannot be made refuses the run before any step', async () => {
    const effects = passingEffects((call) =>
      call.command === 'mktemp' ? fail('', 1) : undefined
    );
    const flow = vi.fn(async () => {});

    await expect(runAudit(effects, OPTIONS, flow)).resolves.toBe(2);
    expect(flow).not.toHaveBeenCalled();
    expect(output.stderr).toContain('could not make a temp root');
  });
});
