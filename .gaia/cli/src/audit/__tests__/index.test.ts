import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {execFileSync} from 'node:child_process';
import {
  mkdirSync,
  readdirSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {registerTemporaryDirectories} from '../../fitness/check-support.js';
import {parseAuditArguments} from '../arguments.js';
import {auditFlow} from '../audit-flow.js';
import {AuditStop, unfinishedPark} from '../audit-stop.js';
import {waitForCi} from '../ci.js';
import {offerLine} from '../closing-lines.js';
import {realEffects, withTemporaryRoot} from '../effects.js';
import {FixAbandoned} from '../fix-abandoned.js';
import {resetAfterFix} from '../fix-reset.js';
import type {FixSession} from '../fix-session.js';
import {declaredPaths, restoreFromTree} from '../fix-session.js';
import {callWriter} from '../fix-writer.js';
import {runBoundedAsync} from '../gate.js';
import type {AuditFlow} from '../index.js';
import {runAudit} from '../index.js';
import type {PreexistingProof} from '../preexisting-check.js';
import type {AuditOptions} from '../preflight.js';
import {stageOf} from '../progress.js';
import type {AuditState, Finding, FlowContext} from '../state.js';
import {emptyAuditState, timeStage} from '../state.js';
import {succeeded, waitForHookScripts} from '../step-helpers.js';
import {callEditor} from '../undo-work.js';
import {finding as findingWith} from './comment-fixtures.js';
import type {FakeEffects, RunAsyncHandler, RunCall} from './fake-effects.js';
import {argvOf, fail, fakeEffects, ok, pendingChild} from './fake-effects.js';
import {flowContext} from './fix-world.js';

const HEAD = 'a'.repeat(40);
const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '../../../../..');
const temporaryDirectory = registerTemporaryDirectories('gaia-driver-');
const OPTIONS: AuditOptions = {
  driver: '/main/.gaia/cli/gaia',
  isKeepTemp: false,
  isLoop: false,
  isProgress: false,
  isSpecialist: false,
  mainDriver: '/main/.gaia/cli/gaia',
  mainRoot: '/main',
  pr: 12,
  root: '/tree',
};
const TEMP_ROOT = '/audit-temp-root';
const RECORD = `/main/.gaia/local/protected/audit/record-${HEAD}.json`;

const isGh = (call: RunCall, ...head: string[]): boolean => {
  const [command, ...args] = argvOf(call);

  return command === 'gh' && head.every((part, index) => args[index] === part);
};

const bashScript = (call: RunCall): string =>
  call.command === 'bash' ? call.args.join(' ') : '';

// A recent claude, and a running bundle that is the default branch's own.
// The run's temp root answers `mktemp`.
const toolAnswer = (call: RunCall): ReturnType<typeof ok> | undefined => {
  if (call.command === 'claude') return ok('2.1.400 (Claude Code)\n');

  if (call.command === 'mktemp') return ok(`${TEMP_ROOT}\n`);

  return (
      call.command === 'git' &&
        (call.args.includes('hash-object') ||
          call.args.at(-1) === 'origin/main:.gaia/cli/gaia')
    ) ?
      ok('bundle-blob\n')
    : undefined;
};

const isCheckRunsRead = (call: RunCall): boolean =>
  isGh(call, 'api') && call.args.some((arg) => arg.endsWith('/check-runs'));

// The required checks the preflight reads: `test` has passed on base `main`,
// and the audit's own GAIA-Audit, required too, has no row yet.
const requiredCheckAnswer = (
  call: RunCall
): ReturnType<typeof ok> | undefined => {
  if (isGh(call, 'pr', 'view') && call.args.includes('baseRefName')) {
    return ok('main\n');
  }

  if (bashScript(call).includes('resolve_declared_required')) {
    return ok(JSON.stringify(['test', 'GAIA-Audit']));
  }

  return isCheckRunsRead(call) ?
      ok(JSON.stringify({id: 1, name: 'test', state: 'success', url: ''}))
    : undefined;
};

const gitAnswer = ({
  args,
  command,
}: RunCall): ReturnType<typeof ok> | undefined => {
  if (command !== 'git') return undefined;

  if (args.includes('--show-current')) return ok('feat/x\n');

  if (args.includes('ls-tree')) return ok('src/a.ts\0');

  return args.at(-1) === 'HEAD' ? ok(`${HEAD}\n`) : undefined;
};

// Answers every preflight, settings and publish call for an audit that may
// proceed; `overrides` answers first.
const passingEffects = (
  overrides: (call: RunCall) => ReturnType<typeof ok> | undefined = () =>
    undefined,
  onRunAsync?: RunAsyncHandler
): FakeEffects => {
  const effects = fakeEffects({
    onRun: (call) => {
      const answered = overrides(call);

      if (answered !== undefined) return answered;
      const tool = toolAnswer(call);

      if (tool !== undefined) return tool;

      const read = gitAnswer(call);

      if (read !== undefined) return read;

      if (
        isGh(call, 'pr', 'view') &&
        call.args.includes('baseRefName,headRefOid,state')
      ) {
        return ok(
          JSON.stringify({baseRefName: 'main', headRefOid: HEAD, state: 'OPEN'})
        );
      }

      if (isGh(call, 'pr', 'view') && call.args.includes('headRefOid')) {
        return ok(`${HEAD}\n`);
      }

      if (isGh(call, 'repo', 'view')) return ok('o/r\n');

      const checks = requiredCheckAnswer(call);

      if (checks !== undefined) return checks;

      if (bashScript(call).includes('gaia_pr_is_cross_repository')) {
        return fail('', 1);
      }

      if (bashScript(call).includes('gaia_branch_normalize')) {
        return ok('feat/x\n');
      }

      if (bashScript(call).includes('print_child_settings')) {
        return ok('{"permissions":{}}\n');
      }

      return undefined;
    },
    onRunAsync,
  });

  return effects;
};

const callSpec = (step: string) => ({
  kind: 'review',
  label: 'Review',
  prompt: 'p',
  shape: 'readOnly' as const,
  step,
});

const output = {stderr: '', stdout: ''};

const UNTRACKED = 'owner-access.tmp.ts';
const FIX_FOLDER = '/audit/fix-1';

type LaterStop = (
  later: FixSession,
  appear: () => void,
  audit: Parameters<AuditFlow>[0]
) => unknown;

type SecurityWork = (session: FixSession) => unknown;

const editorDone = async (): ReturnType<FlowContext['call']> =>
  ({isOk: true, record: {sessionId: 'w'}}) as Awaited<
    ReturnType<FlowContext['call']>
  >;

const securityWork: [string, SecurityWork][] = [
  [
    'declared security behaviors',
    (session) => {
      session.context.effects.writeFile(
        session.resultFile,
        JSON.stringify({
          security_behaviors: [{behavior: 'rule', kind: 'access'}],
        })
      );
      declaredPaths(session);
    },
  ],
  [
    'ran a security test writer',
    async (session) => {
      await callWriter(
        {...session.context, call: editorDone},
        {
          label: 'Write',
          prompt: 'p',
          report: `${FIX_FOLDER}/writer.json`,
          step: 'writer-1-1',
        }
      );
    },
  ],
];

const laterStops: [string, LaterStop][] = [
  [
    'the reset after a later fix',
    (later, appear) => {
      appear();

      throw resetAfterFix(later, new FixAbandoned('raw', 'it ended'));
    },
  ],
  [
    'the put-back of a later fix',
    (later, appear) => {
      appear();
      restoreFromTree(later, 'tree-1', [UNTRACKED]);
    },
  ],
  [
    'the undo of a later unfinished call',
    async (later, appear) =>
      callEditor(
        {
          ...later.context,
          call: async (spec) => {
            appear();
            spec.prepareRetry?.();

            return editorDone();
          },
        },
        {
          kind: 'fixer',
          label: 'Fix',
          model: 'sonnet',
          prompt: '',
          step: 'fixer-2-1',
          tools: '',
        },
        {
          folder: later.folder,
          isSecurityWork: false,
          reportFile: later.resultFile,
          title: 'fixer',
        }
      ),
  ],
  [
    'a later read-only call',
    async (_later, _appear, audit) => audit.call(callSpec('judge-2')),
  ],
];

beforeEach(() => {
  output.stderr = '';
  output.stdout = '';
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    output.stderr += String(chunk);

    return true;
  });
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    output.stdout += String(chunk);

    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const parkCall = (effects: FakeEffects): RunCall | undefined =>
  effects.runs.find(
    (run) =>
      run.command === 'bash' &&
      run.args.some((arg) => arg.endsWith('autonomy-park.sh'))
  );

const recordOf = (effects: FakeEffects): {reason: string; verdict: string} =>
  JSON.parse(effects.files.get(RECORD) ?? '{}') as {
    reason: string;
    verdict: string;
  };

const eventsOf = (effects: FakeEffects): string =>
  [...effects.files].find(([file]) => file.endsWith('events.jsonl'))?.[1] ?? '';

const throwing =
  (error: Error): AuditFlow =>
  async () => {
    throw error;
  };

describe('parseAuditArguments', () => {
  test.each<[string[], string]>([
    [['review'], 'expected `run`'],
    [['run'], '--pr needs a PR number'],
    [['run', '--pr', '0'], '--pr needs a PR number'],
    [
      ['run', '--pr', '5', '--root', 'relative'],
      '--root needs an absolute path',
    ],
  ])('%j is refused', (argv, message) => {
    expect(parseAuditArguments(argv, '/x')).toEqual({message, ok: false});
  });

  test('takes the PR, root and base', () => {
    expect(
      parseAuditArguments(
        ['run', '--pr', '5', '--root', '/tree', '--base', 'dev'],
        '/x'
      )
    ).toEqual({
      ok: true,
      value: {
        baseBranch: 'dev',
        isKeepTemp: false,
        isLoop: false,
        isProgress: false,
        isSpecialist: false,
        pr: 5,
        root: '/tree',
      },
    });
  });

  test('--specialist asks for the specialist audit instead of the default one', () => {
    expect(
      parseAuditArguments(
        ['run', '--specialist', '--pr', '5', '--root', '/t'],
        '/x'
      )
    ).toEqual({
      ok: true,
      value: {
        isKeepTemp: false,
        isLoop: false,
        isProgress: false,
        isSpecialist: true,
        pr: 5,
        root: '/t',
      },
    });
  });

  test('--progress asks for stage lines on stderr', () => {
    expect(
      parseAuditArguments(
        ['run', '--pr', '5', '--progress', '--root', '/t'],
        '/x'
      )
    ).toEqual({
      ok: true,
      value: {
        isKeepTemp: false,
        isLoop: false,
        isProgress: true,
        isSpecialist: false,
        pr: 5,
        root: '/t',
      },
    });
  });

  test('--keep-temp asks to keep the run temp root', () => {
    expect(
      parseAuditArguments(
        ['run', '--keep-temp', '--pr', '5', '--root', '/t'],
        '/x'
      )
    ).toMatchObject({ok: true, value: {isKeepTemp: true}});
  });
});

const state = (overrides: Partial<AuditState>): AuditState => ({
  ...emptyAuditState(),
  ...overrides,
});

const PROOF: PreexistingProof = {
  base: 'b'.repeat(40),
  edits: [{file: 'src/a.ts', find: '=> 3', replace: '=> 5'}],
  head: HEAD,
  method: 'calls limit()',
  results: {
    base: 'present',
    edited: 'absent',
    empty: 'absent',
    head: 'present',
  },
  script: '# harmless',
};

const NO_COUNTS = {
  findingCounts: {critical: 0, major: 0, security: 0},
  firedPaths: [],
};

describe('offerLine', () => {
  test('an audit names what fired, or that nothing did', () => {
    expect(
      offerLine(
        state({
          route: 'default',
          specialistAuditSignal: {
            ...NO_COUNTS,
            isFired: true,
            reasons: ['a changed', 'b changed'],
          },
        })
      )
    ).toBe('specialist audit offered: a changed; b changed');
    expect(
      offerLine(
        state({
          route: 'default',
          specialistAuditSignal: {...NO_COUNTS, isFired: false, reasons: []},
        })
      )
    ).toBe('specialist audit not offered');
  });

  test('an escalated or specialist audit, or one stopped before the signal, prints no offer', () => {
    expect(
      offerLine(
        state({
          route: 'specialist',
          specialistAuditSignal: {...NO_COUNTS, isFired: true, reasons: ['x']},
        })
      )
    ).toBeUndefined();
    expect(offerLine(state({route: 'default'}))).toBeUndefined();
  });
});

const driverReason = (errorClass: string): string =>
  `driver error: ${errorClass}, details recorded locally`;

describe('runAudit', () => {
  test('a refused preflight exits 2 before any model call or GitHub write', async () => {
    const effects = passingEffects((call) =>
      call.command === 'claude' ? ok('2.1.100\n') : undefined
    );

    await expect(runAudit(effects, OPTIONS, async () => {})).resolves.toBe(2);
    expect(output.stderr).toContain(
      'gaia audit: refused: claude 2.1.100; the audit needs 2.1.296 or later'
    );
    expect(effects.spawned).toEqual([]);
    expect(
      effects.runs.some((run) => run.command === 'gh' && run.args[0] === 'api')
    ).toBe(false);
  });

  test.each<
    [string, (call: RunCall) => ReturnType<typeof ok> | undefined, string]
  >([
    [
      'dirty tree',
      (call) =>
        call.args.includes('--untracked-files=no') ? ok(' M a') : undefined,
      'commit or discard tracked changes first',
    ],
    [
      'closed PR',
      (call) =>
        isGh(call, 'pr', 'view') ?
          ok(
            JSON.stringify({
              baseRefName: 'main',
              headRefOid: HEAD,
              state: 'MERGED',
            })
          )
        : undefined,
      'PR 12 is not open',
    ],
    [
      'fork PR',
      (call) =>
        bashScript(call).includes('gaia_pr_is_cross_repository') ?
          ok()
        : undefined,
      'GAIA never audits a fork PR locally',
    ],
    [
      'stale head',
      (call) =>
        isGh(call, 'pr', 'view') ?
          ok(
            JSON.stringify({
              baseRefName: 'main',
              headRefOid: 'c'.repeat(40),
              state: 'OPEN',
            })
          )
        : undefined,
      'push or pull first',
    ],
    [
      'red required check',
      (call) =>
        isCheckRunsRead(call) ?
          ok(JSON.stringify({id: 1, name: 'test', state: 'failure', url: ''}))
        : undefined,
      'required check test is red or cancelled on the head',
    ],
    [
      'pending required check',
      (call) =>
        isCheckRunsRead(call) ?
          ok(JSON.stringify({id: 1, name: 'test', state: null, url: ''}))
        : undefined,
      'required check test has not passed on the head yet',
    ],
    [
      'head whose checks gh cannot read',
      (call) => (isCheckRunsRead(call) ? fail('', 1) : undefined),
      "cannot read PR 12's required checks with gh",
    ],
  ])('refuses a %s', async (_title, override, message) => {
    const effects = passingEffects(override);

    await expect(runAudit(effects, OPTIONS, async () => {})).resolves.toBe(2);
    expect(output.stderr).toContain(message);
  });

  test.each<[string, string]>([
    ['no run', ''],
    ['a red run', 'failure'],
    ['a running run', 'running'],
  ])(
    'refuses an accepted park whose head has %s of a required check',
    async (_title, conclusion) => {
      const effects = passingEffects((call) => {
        if (call.command === 'git' && call.args.includes('merge-base')) {
          return ok(`${'b'.repeat(40)}\n`);
        }

        if (!isCheckRunsRead(call)) return undefined;

        return ok(
          conclusion === '' ? '' : (
            JSON.stringify({
              id: 1,
              name: 'test',
              state: conclusion === 'running' ? null : conclusion,
              url: '',
            })
          )
        );
      });
      const stopping = {
        file: 'src/a.ts',
        id: 'review#1',
        isSecurity: false,
        number: 1,
        severity: 'Major',
        summary: 'a null id crashes the reader',
      };
      const records = '/main/.gaia/local/protected/audit';

      effects.files.set(
        `${records}/stopping-12.json`,
        JSON.stringify({
          base: 'b'.repeat(40),
          findings: [stopping],
          head: HEAD,
          isEveryStageRun: true,
          pr: 12,
          schema: 1,
        })
      );
      effects.files.set(
        `${records}/accept-${HEAD}.json`,
        JSON.stringify({
          accepted: [
            {
              at: '2026-12-08T00:00:00Z',
              finding: stopping,
              reason: 'by design',
            },
          ],
          head: HEAD,
          pr: 12,
          schema: 1,
        })
      );

      await expect(runAudit(effects, OPTIONS, async () => {})).resolves.toBe(2);
      expect(output.stderr).toContain('required check test');
    }
  );

  // `test` passes in every case, so only the second required check can refuse.
  test.each<[string, null | string | undefined]>([
    ['no run', undefined],
    ['a red run', 'failure'],
    ['a cancelled run', 'cancelled'],
    ['a running run', null],
  ])(
    'refuses an accepted park whose head passes one required check and has %s of another',
    async (_title, lintConclusion) => {
      const effects = passingEffects((call) => {
        if (call.command === 'git' && call.args.includes('merge-base')) {
          return ok(`${'b'.repeat(40)}\n`);
        }

        if (bashScript(call).includes('resolve_declared_required')) {
          return ok(JSON.stringify(['test', 'lint', 'GAIA-Audit']));
        }

        if (!isCheckRunsRead(call)) return undefined;

        const rows = [
          {id: 1, name: 'test', state: 'success', url: ''},
          ...(lintConclusion === undefined ?
            []
          : [{id: 2, name: 'lint', state: lintConclusion, url: ''}]),
        ];

        return ok(rows.map((row) => JSON.stringify(row)).join('\n'));
      });
      const stopping = {
        file: 'src/a.ts',
        id: 'review#1',
        isSecurity: false,
        number: 1,
        severity: 'Major',
        summary: 'a null id crashes the reader',
      };
      const records = '/main/.gaia/local/protected/audit';

      effects.files.set(
        `${records}/stopping-12.json`,
        JSON.stringify({
          base: 'b'.repeat(40),
          findings: [stopping],
          head: HEAD,
          isEveryStageRun: true,
          pr: 12,
          schema: 1,
        })
      );
      effects.files.set(
        `${records}/accept-${HEAD}.json`,
        JSON.stringify({
          accepted: [
            {
              at: '2026-12-08T00:00:00Z',
              finding: stopping,
              reason: 'by design',
            },
          ],
          head: HEAD,
          pr: 12,
          schema: 1,
        })
      );

      const flow = vi.fn<AuditFlow>(async () => {});

      await expect(runAudit(effects, OPTIONS, flow)).resolves.toBe(2);
      expect(output.stderr).toContain('required check lint');
      expect(flow).not.toHaveBeenCalled();
      expect(effects.spawned).toEqual([]);
      expect(effects.files.has(RECORD)).toBe(false);
    }
  );

  // The flow ignores such an accept and waits for CI itself.
  test('starts on an accepted park with an unstarted required check when the branch changes the accept recorder', async () => {
    const effects = passingEffects((call) => {
      if (call.command === 'git' && call.args.includes('merge-base')) {
        return ok(`${'b'.repeat(40)}\n`);
      }

      if (call.command === 'git' && call.args.includes('--quiet')) {
        return call.args.includes('diff') ? fail('', 1) : undefined;
      }

      return bashScript(call).includes('resolve_declared_required') ?
          ok(JSON.stringify(['test', 'lint']))
        : undefined;
    });
    const stopping = {
      file: 'src/a.ts',
      id: 'review#1',
      isSecurity: false,
      number: 1,
      severity: 'Major',
      summary: 'a null id crashes the reader',
    };
    const records = '/main/.gaia/local/protected/audit';

    effects.files.set(
      `${records}/stopping-12.json`,
      JSON.stringify({
        base: 'b'.repeat(40),
        findings: [stopping],
        head: HEAD,
        isEveryStageRun: true,
        pr: 12,
        schema: 1,
      })
    );
    effects.files.set(
      `${records}/accept-${HEAD}.json`,
      JSON.stringify({
        accepted: [
          {at: '2026-12-08T00:00:00Z', finding: stopping, reason: 'by design'},
        ],
        head: HEAD,
        pr: 12,
        schema: 1,
      })
    );

    const flow = vi.fn<AuditFlow>(async () => {});

    await runAudit(effects, OPTIONS, flow);

    expect(flow.mock.calls).toHaveLength(1);
  });

  test.each(['{not json', JSON.stringify({specialist: ['a/**']})])(
    'only the default audit refuses a malformed path-class file, before any model call, naming --specialist and --loop: %s',
    async (signalFile) => {
      const effects = passingEffects();

      effects.files.set(
        '/main/.gaia/local/runs/feat/x/audit/2026-12-06T00-00-00.000Z/machinery/.gaia/audit/path-classes.json',
        signalFile
      );

      await expect(runAudit(effects, OPTIONS, async () => {})).resolves.toBe(2);
      expect(output.stderr).toContain('is not valid');
      expect(output.stderr).toContain('--specialist');
      expect(output.stderr).toContain('--loop');
      expect(effects.spawned).toEqual([]);

      output.stderr = '';

      await expect(
        runAudit(effects, {...OPTIONS, isSpecialist: true}, async () => {})
      ).resolves.toBe(0);

      await expect(
        runAudit(effects, {...OPTIONS, isLoop: true}, async () => {})
      ).resolves.toBe(0);
    }
  );

  test('refuses a --base that is not the pull request base', async () => {
    const effects = passingEffects();

    await expect(
      runAudit(effects, {...OPTIONS, baseBranch: 'dev'}, async () => {})
    ).resolves.toBe(2);
    expect(output.stderr).toContain("--base dev is not PR 12's base main");
  });

  test('normalizes the branch with the main checkout library, never the audited tree', async () => {
    const effects = passingEffects();

    await runAudit(effects, OPTIONS, async () => {});

    expect(
      effects.runs.find((run) =>
        bashScript(run).includes('gaia_branch_normalize')
      )?.args
    ).toContain('/main/.gaia/scripts/branch-name-lib.sh');
  });

  test.each(['../../escape', '/abs/key'])(
    'refuses a branch key that leaves the runs folder: %s',
    async (key) => {
      const effects = passingEffects((call) =>
        bashScript(call).includes('gaia_branch_normalize') ?
          ok(`${key}\n`)
        : undefined
      );

      await expect(runAudit(effects, OPTIONS, async () => {})).resolves.toBe(2);
      expect(output.stderr).toContain('cannot normalize branch');
    }
  );

  test.each([
    [
      "a branch's own bundle",
      '/main/.claude/worktrees/x/.gaia/cli/gaia',
      '/main/.gaia/cli/gaia',
      "run the main checkout's own driver, /main/.gaia/cli/gaia, not /main/.claude/worktrees/x/.gaia/cli/gaia",
    ],
    [
      'a main checkout with no bundle',
      '/main/.gaia/cli/gaia',
      '',
      "run the main checkout's own driver, <main checkout>/.gaia/cli/gaia, not /main/.gaia/cli/gaia",
    ],
  ])(
    'refuses %s before any git, GitHub or model call',
    async (_name, driver, mainDriver, message) => {
      const effects = passingEffects();

      await expect(
        runAudit(effects, {...OPTIONS, driver, mainDriver}, async () => {})
      ).resolves.toBe(2);
      expect(output.stderr).toContain(`gaia audit: refused: ${message}`);
      expect(effects.runs).toEqual([]);
    }
  );

  test('a clean flow publishes clean and exits 0', async () => {
    const effects = passingEffects();

    await expect(runAudit(effects, OPTIONS, async () => {})).resolves.toBe(0);
    expect(recordOf(effects).verdict).toBe('clean');
    expect(JSON.parse(effects.files.get(RECORD) ?? '{}')).toMatchObject({
      driver: '/main/.gaia/cli/gaia',
    });
    expect(output.stdout).toBe(`audit clean head ${HEAD}\n`);
    expect(parkCall(effects)).toBeUndefined();
  });

  test('a run that moved files aside says where, in the comment and in its closing lines', async () => {
    const effects = passingEffects(({command}) =>
      command === 'find' ? ok('/audit/set-aside/a/notes.txt\n') : undefined
    );

    await runAudit(effects, OPTIONS, async () => {});

    expect(output.stdout).toContain('moved to `set-aside`');
    expect(
      [...effects.files].find(([file]) => file.endsWith('pr-comment.md'))?.[1]
    ).toContain('moved to `set-aside`');
  });

  test('a clean run says where a security finding the merge base already has is recorded, and the comment does not', async () => {
    const effects = passingEffects();
    const file = path.join(path.dirname(RECORD), 'security-12.json');

    await expect(
      runAudit(effects, OPTIONS, async (session) => {
        session.state.findings.push(
          findingWith({
            isSecurity: true,
            outcome: 'recorded',
            preexisting: PROOF,
            summary: 'returns the wrong constant',
          })
        );
      })
    ).resolves.toBe(0);

    expect(output.stdout).toBe(
      `1 security finding the merge base already has, recorded and not fixed: ${file}\naudit clean head ${HEAD}\n`
    );
    expect(JSON.parse(effects.files.get(file) ?? '{}')).toMatchObject({
      findings: [{outcome: 'recorded', proof: PROOF}],
    });

    const comment =
      [...effects.files].find(([name]) =>
        name.endsWith('pr-comment.md')
      )?.[1] ?? '';

    expect(comment).toContain('Diverted security findings: 1, 1 not fixed');
    expect(comment).not.toContain('wrong constant');
    expect(comment).not.toContain(PROOF.method);
  });

  test('an interrupted run still counts the findings it recorded and names their proof files', async () => {
    const effects = passingEffects();

    await runAudit(effects, OPTIONS, async (session) => {
      session.state.findings.push(
        findingWith({
          isSecurity: true,
          outcome: 'recorded',
          preexisting: PROOF,
        })
      );

      throw new AuditStop('interrupted', 'rate limited');
    });

    expect(output.stdout).toContain(
      `1 security finding the merge base already has, recorded and not fixed: ${path.join(path.dirname(RECORD), 'security-preexisting-12-*.json')}\n`
    );
  });

  test('a run on accepts counts the findings its parked run recorded', async () => {
    const effects = passingEffects();
    const file = path.join(path.dirname(RECORD), 'security-12.json');

    effects.files.set(
      file,
      JSON.stringify({
        findings: [
          {file: 'src/a.ts', id: 'review#1', proof: PROOF, summary: 'wrong'},
        ],
      })
    );

    await expect(
      runAudit(effects, OPTIONS, async (session) => {
        session.state.accepted = [
          {
            at: '2026-12-08T00:00:00Z',
            finding: {...findingWith({id: 'review#2'}), number: 1},
            reason: 'by design',
          },
        ];
      })
    ).resolves.toBe(0);

    expect(output.stdout).toContain(
      `1 security finding the merge base already has, recorded and not fixed: ${file}\n`
    );
  });

  test('the driver check fetches the default branch before the threat model merge base is read', async () => {
    const effects = passingEffects();

    await runAudit(effects, OPTIONS, async () => {});

    const argvs = effects.runs.map((run) => argvOf(run).join(' '));
    const lastFetch = argvs.findLastIndex((argv) =>
      argv.includes(' fetch --no-tags origin main')
    );
    const threatModelBase = argvs.findIndex((argv) =>
      argv.endsWith(' merge-base HEAD origin/main')
    );

    expect(lastFetch).toBeGreaterThanOrEqual(0);
    expect(threatModelBase).toBeGreaterThan(lastFetch);
  });

  test('the record names a symlinked bundle as the merge gate does, not by its target', async () => {
    const effects = passingEffects();
    const target = '/main/.gaia/cli/dist/gaia';

    await runAudit(
      effects,
      {
        ...OPTIONS,
        driver: target,
        mainDriver: target,
        recordedDriver: '/main/.gaia/cli/gaia',
      },
      async () => {}
    );

    expect(JSON.parse(effects.files.get(RECORD) ?? '{}')).toMatchObject({
      driver: '/main/.gaia/cli/gaia',
    });
  });

  test('sources read to the end with no requirement in them warn on stderr too', async () => {
    const effects = passingEffects();

    await runAudit(effects, OPTIONS, async (session) => {
      session.state.sources = {
        captureRows: 29,
        droppedRows: 0,
        issues: [7],
        sessions: 2,
        usedPrDescription: true,
      };
    });
    expect(output.stderr).toContain(
      'gaia audit: No requirement found in 29 captured prompts, the PR description and 1 closing issue; the audit judged against the code alone.\n'
    );
  });

  test('a parking flow publishes the park and exits 3', async () => {
    const effects = passingEffects();
    const flow = throwing(
      new AuditStop('parked', 'the judge could not decide')
    );

    await expect(runAudit(effects, OPTIONS, flow)).resolves.toBe(3);
    expect(recordOf(effects)).toMatchObject({
      reason: 'the judge could not decide',
      verdict: 'parked',
    });
    expect(parkCall(effects)?.args).toEqual(
      expect.arrayContaining(['--detail', 'the judge could not decide'])
    );
  });

  test('an interrupted flow records interrupted, never parks and exits 4', async () => {
    const effects = passingEffects();
    const flow = throwing(new AuditStop('interrupted', 'rate limit'));

    await expect(runAudit(effects, OPTIONS, flow)).resolves.toBe(4);
    expect(recordOf(effects).verdict).toBe('interrupted');
    expect(parkCall(effects)).toBeUndefined();
    expect(output.stdout).toBe(`audit interrupted head ${HEAD}\n`);
  });

  test('an interrupted run names the CI run it left cancelled', async () => {
    const effects = passingEffects();

    await runAudit(effects, OPTIONS, async (session) => {
      session.state.ciLeftCancelled = ['99'];

      throw new AuditStop('interrupted', 'the driver received SIGTERM');
    });

    expect(recordOf(effects).reason).toBe(
      'the driver received SIGTERM; rerun GitHub Actions run(s) 99, which the audit cancelled and did not start again'
    );
  });

  test("an interrupted run records the earlier run's leftovers after its own", async () => {
    const effects = passingEffects();
    const own = {class: 'audit-x', line: 0, path: '-', summary: 'this run'};
    const earlier = {...own, summary: 'an earlier run'};

    await runAudit(effects, OPTIONS, async (session) => {
      session.state.leftovers.push(own);
      session.state.earlierLeftovers = [earlier, {...own}];

      throw new AuditStop('interrupted', 'rate limit');
    });

    expect(recordOf(effects)).toMatchObject({leftovers: [own, earlier]});
  });

  test('a driver error is still published as a park and exits 1', async () => {
    const effects = passingEffects();
    const flow = throwing(new TypeError('boom PLANTED-MARKER /private/a.ts'));

    await expect(runAudit(effects, OPTIONS, flow)).resolves.toBe(1);
    expect(recordOf(effects)).toMatchObject({
      reason: 'driver error: TypeError, details recorded locally',
      verdict: 'parked',
    });
    expect(parkCall(effects)).toBeDefined();

    // The raw message stays in the local event and on stderr, and nothing
    // else the run wrote or ran carries it.
    const published = [...effects.files]
      .filter(([file]) => !file.endsWith('events.jsonl'))
      .map(([, text]) => text);

    expect(published.length).toBeGreaterThan(0);
    expect(JSON.stringify([published, effects.runs])).not.toContain(
      'PLANTED-MARKER'
    );
    expect(eventsOf(effects)).toContain('PLANTED-MARKER');
    expect(output.stderr).toContain('PLANTED-MARKER');
  });

  // Raw output reaches the audit as a thrown error or as a failed step that
  // parks. Either way the published surfaces get none of it.
  const rawOutput = 'boom PLANTED-MARKER /private/a.ts';

  test.each<[string, number, string, boolean, AuditFlow]>([
    [
      'a driver error',
      1,
      driverReason('TypeError'),
      true,
      throwing(new TypeError(rawOutput)),
    ],
    [
      "a driver error carrying a failed command's stderr",
      1,
      driverReason('Error'),
      true,
      async () => {
        succeeded('gh pr view', fail(rawOutput));
      },
    ],
    [
      'a refused CI wait',
      3,
      'the CI wait was refused',
      false,
      async (session) => {
        await waitForCi({
          auditFolder: session.preflight.auditFolder,
          effects: session.effects,
          machineryRoot: session.preflight.machineryRoot,
          pr: session.options.pr,
          root: session.options.root,
          state: session.state,
        } as FlowContext);
      },
    ],
  ])(
    '%s parks with a published reason free of the raw output',
    async (_title, exitCode, reason, isDriverError, flow) => {
      const effects = passingEffects(undefined, (call) =>
        bashScript(call).includes('pr-wait-merge.sh') ?
          fail(rawOutput, 2)
        : undefined
      );

      await expect(runAudit(effects, OPTIONS, flow)).resolves.toBe(exitCode);
      expect(recordOf(effects)).toMatchObject({reason, verdict: 'parked'});
      expect(parkCall(effects)).toBeDefined();

      // The raw output stays in the local event (and, for a driver error, on
      // stderr), and nothing else the run wrote or ran carries it.
      const published = [...effects.files]
        .filter(([file]) => !file.endsWith('events.jsonl'))
        .map(([, text]) => text);

      expect(published.length).toBeGreaterThan(0);
      expect(JSON.stringify([published, effects.runs])).not.toContain(
        'PLANTED-MARKER'
      );
      expect(eventsOf(effects)).toContain('PLANTED-MARKER');
      expect(output.stderr.includes('PLANTED-MARKER')).toBe(isDriverError);
    }
  );

  test.each<[string, Error, boolean]>([
    ['an unfinished park', unfinishedPark('CI did not finish'), true],
    ['a driver error', new TypeError('boom'), true],
    ['an unmarked park', new AuditStop('parked', 'final gate: e2e'), false],
  ])(
    'after %s the comment says nothing blocks the merge only when the reason does not',
    async (_title, error, isSaid) => {
      const effects = passingEffects();

      await runAudit(effects, OPTIONS, async (session) => {
        session.state.reviewedHead = HEAD;

        throw error;
      });

      const comment = [...effects.files].find(([file]) =>
        file.endsWith('pr-comment.md')
      )?.[1];

      expect(comment).toContain('GAIA Audit: Parked');
      expect(
        comment?.includes('It found no problem that blocks the merge.')
      ).toBe(isSaid);
    }
  );

  // A diff with no text means the pull request did not change the file; one
  // git cannot read counts the finding as the pull request's own.
  test.each([
    ['outside the pull request', ok(''), 'Out of scope: needs its own issue'],
    ['it cannot place', fail('bad'), 'Would need another audit run'],
  ])(
    'a park tags an unfixed finding %s by whose lines it is on',
    async (_title, diff, tag) => {
      const effects = passingEffects((call) =>
        (
          call.command === 'git' &&
          call.args.some((argument) => argument.includes('src/a.ts'))
        ) ?
          diff
        : undefined
      );

      await runAudit(effects, OPTIONS, async (session) => {
        session.state.findings.push(
          findingWith({outcome: 'recorded', severity: 'Minor'})
        );

        throw unfinishedPark('CI did not finish');
      });

      expect(
        [...effects.files].find(([file]) => file.endsWith('pr-comment.md'))?.[1]
      ).toContain(tag);
    }
  );

  test.each([
    ['links a title at the audited head', {raisedAt: HEAD}, true],
    ['keeps a title plain when its commit is unknown', {}, false],
    [
      'links the file a citation with a line number names',
      {file: 'src/a.ts:4', raisedAt: HEAD},
      true,
    ],
    [
      'keeps a title plain when the head holds no such file',
      {file: 'src/gone.ts', raisedAt: HEAD},
      false,
    ],
  ])('the published comment %s', async (_title, fields, isLinked) => {
    const effects = passingEffects();

    await runAudit(effects, OPTIONS, async (session) => {
      session.state.findings.push(
        findingWith({outcome: 'recorded', ...fields})
      );

      throw unfinishedPark('CI did not finish');
    });

    const comment =
      [...effects.files].find(([file]) =>
        file.endsWith('pr-comment.md')
      )?.[1] ?? '';

    expect(
      comment.includes(`](https://github.com/o/r/blob/${HEAD}/src/a.ts#L4)`)
    ).toBe(isLinked);
    expect(comment.includes('](https://github.com/o/r/blob/')).toBe(isLinked);
  });

  test('an unattended run that fails in setup still says how to rerun it', async () => {
    const effects = passingEffects((call) => {
      if (bashScript(call).includes('autonomy_session_headless')) {
        return ok(' headless');
      }

      return bashScript(call).includes('print_child_settings') ?
          fail('no settings', 1)
        : undefined;
    });

    await runAudit(effects, OPTIONS, async () => {
      throw new Error('the flow ran');
    });

    const textOf = (name: string): string | undefined =>
      [...effects.files].find(([file]) => file.endsWith(name))?.[1];

    expect(textOf('park-comment.md')).toContain('gaia audit run');
    expect(textOf('pr-comment.md')).not.toContain(
      'The session that ran the audit offers'
    );
  });

  test("the comment's closing time is the run's own wall time across timed stages", async () => {
    const effects = passingEffects();

    const flow: AuditFlow = async (session) => {
      const context = {
        auditFolder: session.preflight.auditFolder,
        effects,
        state: session.state,
      };
      const stages = [
        ['Checks', 60_000],
        ['Security tests', 30_000],
        ['Waiting for CI', 120_000],
      ] as const;

      for (const [name, ms] of stages) {
        await timeStage(context, name, () => {
          effects.advance(ms);
        });
      }

      effects.advance(10_000);
    };

    await expect(runAudit(effects, OPTIONS, flow)).resolves.toBe(0);

    const comment =
      [...effects.files].find(([file]) =>
        file.endsWith('pr-comment.md')
      )?.[1] ?? '';

    expect(comment).toContain('## 🟢 GAIA Audit: Clean\n');
    expect(comment).toContain('Cost and time: $0.00, 3m40s');
    expect(comment).toContain('wall_seconds=220 ');
  });

  test('a signal to the driver kills every live child group and interrupts', async () => {
    const effects = passingEffects();

    const flow: AuditFlow = async (session) => {
      session.model.children.add(321);
      effects.raise('SIGTERM');
      await new Promise(() => {});
    };

    await expect(runAudit(effects, OPTIONS, flow)).resolves.toBe(4);
    expect(effects.signals).toEqual([{pid: 321, signal: 'SIGKILL'}]);
    expect(recordOf(effects)).toMatchObject({
      reason: 'the driver received SIGTERM',
      verdict: 'interrupted',
    });
  });

  test('a signal during a long step kills its group, the step settles, and no further step spawns', async () => {
    const effects = passingEffects(undefined, () => 'pending');
    const seen: {liveWhileRunning?: number[]; outcome?: unknown} = {};

    const flow: AuditFlow = async (session) => {
      const context = {effects: session.effects, root: OPTIONS.root};
      const step = runBoundedAsync(context, 900, ['pnpm', 'lint']);

      seen.liveWhileRunning = [...session.model.children];
      effects.raise('SIGINT');
      seen.outcome = await step.catch((error: unknown) => error);
      await runBoundedAsync(context, 900, ['pnpm', 'build']);
    };

    await expect(runAudit(effects, OPTIONS, flow)).resolves.toBe(4);
    expect(seen.liveWhileRunning).toEqual([9000]);
    expect(effects.signals).toEqual([{pid: 9000, signal: 'SIGKILL'}]);
    expect(seen.outcome).toBeInstanceOf(AuditStop);
    expect(effects.liveRuns).toEqual([]);
    expect(
      effects.runs.filter((run) => run.isAsync).map((run) => argvOf(run))
    ).toEqual([['pnpm', 'lint']]);
  });

  test('after a signal the flow can spawn no further call, and the killed call still joins the record', async () => {
    let finishChild: (() => void) | undefined;
    const effects = passingEffects();
    const recordSpawn = effects.spawnDetached;

    effects.spawnDetached = (spec) => {
      recordSpawn(spec);

      return {
        exited: new Promise((resolve) => {
          finishChild = () => resolve({code: 137, signal: null});
        }),
        pid: 777,
      };
    };

    const flow: AuditFlow = async (session) => {
      const first = session.call(callSpec('first'));

      effects.raise('SIGINT');
      finishChild?.();
      await first.catch(() => {});
      await session.call(callSpec('second'));
    };

    await expect(runAudit(effects, OPTIONS, flow)).resolves.toBe(4);
    expect(effects.spawned).toHaveLength(1);
    expect(
      [...effects.files.values()].some((text) => text.includes(' calls=1 '))
    ).toBe(true);
  });

  test('a flow that stops while a sibling call still runs kills that child before publishing', async () => {
    const effects = passingEffects();
    const recordSpawn = effects.spawnDetached;
    const recordKill = effects.killGroup;
    const children = [pendingChild(501), pendingChild(502)];
    let published = false;

    effects.spawnDetached = (spec) => {
      recordSpawn(spec);

      // The one that exits by itself printed its result.
      if (effects.spawned.length === 2) {
        effects.files.set(spec.stdoutFile, JSON.stringify({result: 'done'}));
      }

      return children[effects.spawned.length - 1] ?? pendingChild(0);
    };

    effects.killGroup = (pid, signal) => {
      recordKill(pid, signal);
      expect(published).toBe(false);
      children.find((child) => child.pid === pid)?.finish(137);
    };

    const flow: AuditFlow = async (session) => {
      const slow = session.call(callSpec('slow'));
      const quick = session.call(callSpec('quick'));

      children[1]?.finish(0);
      await quick;
      // The killed call returns after the flow ended, so it rejects; the
      // driver never awaits a call the flow abandoned.
      slow.catch(() => {});

      throw new AuditStop('parked', 'a finding stands');
    };

    const exitCode = await runAudit(effects, OPTIONS, flow);

    published = true;
    expect(exitCode).toBe(3);
    expect(effects.signals).toEqual([{pid: 501, signal: 'SIGKILL'}]);
    expect(recordOf(effects)).toMatchObject({
      reason: 'a finding stands',
      verdict: 'parked',
    });
    expect(
      [...effects.files.values()].some((text) => text.includes(' calls=2 '))
    ).toBe(true);
  });

  test.each(
    securityWork.flatMap(([work, doSecurityWork]) =>
      laterStops.map(
        ([stop, stopLater]) => [work, stop, doSecurityWork, stopLater] as const
      )
    )
  )(
    'once a fix %s, the park published by %s names no untracked file',
    async (_work, _stop, doSecurityWork, stopLater) => {
      let isInTree = false;

      const appear = (): void => {
        isInTree = true;
      };
      const effects = passingEffects((call) => {
        if (call.command === 'mv') return fail('busy', 1);

        if (call.command !== 'git') return undefined;

        if (call.args.includes('cat-file')) {
          return call.args.at(-1)?.endsWith(`:${UNTRACKED}`) === true ?
              fail('', 1)
            : undefined;
        }

        if (!isInTree) return undefined;

        if (call.args.includes('--others')) return ok(`${UNTRACKED}\0`);

        return call.args.includes('--porcelain') ?
            ok(`?? ${UNTRACKED}\0`)
          : undefined;
      });
      const recordSpawn = effects.spawnDetached;

      // Only the read-only call spawns: it leaves the file behind.
      effects.spawnDetached = (spec) => {
        appear();
        effects.files.set(
          spec.stdoutFile,
          JSON.stringify({result: 'done', type: 'result'})
        );

        return recordSpawn(spec);
      };

      const flow: AuditFlow = async (session) => {
        const context = flowContext(effects, session.call, {
          auditFolder: session.preflight.auditFolder,
          root: OPTIONS.root,
          state: session.state,
        });
        const sessionOfFix = (round: number): FixSession =>
          ({
            context,
            folder: FIX_FOLDER,
            resultFile: `${FIX_FOLDER}/fixer-result-${String(round)}.json`,
            round,
            securityPaths: [],
          }) as unknown as FixSession;

        await doSecurityWork(sessionOfFix(1));
        await stopLater(sessionOfFix(2), appear, session);
      };

      await expect(runAudit(effects, OPTIONS, flow)).resolves.toBe(3);

      // The file is there and the local record names it.
      expect(eventsOf(effects)).toContain(`"left":["${UNTRACKED}"]`);
      expect(recordOf(effects).reason).toContain(
        'an untracked file (recorded locally) could not be moved'
      );

      const published = [
        ...[...effects.files]
          .filter(([file]) => !file.endsWith('events.jsonl'))
          .map(([, text]) => text),
        ...effects.runs
          .filter((run) => run.command === 'gh' || run.command === 'bash')
          .map((run) => argvOf(run).join(' ')),
        output.stdout,
      ];

      expect(published.join('\n')).not.toContain(UNTRACKED);
    }
  );

  test('a failed publish exits 1 and says so', async () => {
    const effects = passingEffects((call) =>
      isGh(call, 'repo', 'view') ? fail('offline') : undefined
    );

    await expect(runAudit(effects, OPTIONS, async () => {})).resolves.toBe(1);
    expect(output.stderr).toContain('publishing failed');
    expect(output.stdout).toContain(`audit publish-failed head ${HEAD}\n`);
    expect(output.stdout).not.toContain('audit clean');
  });
});

// Real git for the driver's content check: a bare origin whose default branch
// holds the genuine bundle, and a main checkout of it. `GIT_*` is dropped so a
// hook's environment or the user's config cannot redirect these repositories.
const isolatedGitEnvironment = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))
  ),
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_AUTHOR_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'test',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
});

type MainCheckout = {
  bundle: string;
  git: (...args: string[]) => void;
  mainRoot: string;
};

const mainCheckout = (): MainCheckout => {
  const folder = realpathSync(temporaryDirectory());
  const origin = path.join(folder, 'origin.git');
  const mainRoot = path.join(folder, 'main');
  const bundle = path.join(mainRoot, '.gaia/cli/gaia');

  const git = (...args: string[]): void => {
    execFileSync('git', ['-C', mainRoot, ...args], {
      env: isolatedGitEnvironment(),
      stdio: 'pipe',
    });
  };

  mkdirSync(path.dirname(bundle), {recursive: true});
  mkdirSync(origin);
  execFileSync('git', ['init', '--bare', '--initial-branch=main', origin], {
    env: isolatedGitEnvironment(),
    stdio: 'pipe',
  });
  git('init', '--initial-branch=main');
  writeFileSync(bundle, 'genuine driver\n');
  git('add', '.');
  git('commit', '-m', 'genuine');
  git('remote', 'add', 'origin', origin);
  git('push', 'origin', 'main');
  git('remote', 'set-head', 'origin', 'main');

  return {
    bundle,
    git,
    mainRoot,
  };
};

// `passingEffects`, except that git in the main checkout is the real one.
const effectsOnCheckout = (mainRoot: string): FakeEffects => {
  const effects = passingEffects((call) => {
    const [command, ...args] = argvOf(call);

    return command === 'git' && args[1] === mainRoot ?
        realEffects.run(command, args, {env: isolatedGitEnvironment()})
      : undefined;
  });

  return effects;
};

const isRootRemoved = (effects: FakeEffects): boolean =>
  effects.runs.some((run) => argvOf(run).join(' ') === `rm -rf ${TEMP_ROOT}`);

const REAPER = 'bash /main/.gaia/scripts/state-reaper.sh';

// `ps` lists a reaper on every poll; `ps -E` shows `environment` after its
// command line, or nothing more when the environment is hidden.
const reaperEffects = (environment: string | undefined): FakeEffects => {
  const effects = passingEffects((call) => {
    if (call.command !== 'ps') return undefined;
    if (call.args.includes('-A')) return ok(`4242 ${REAPER}\n`);

    return ok(
      call.args.includes('-E') && environment !== undefined ?
        `${REAPER} ${environment}\n`
      : `${REAPER}\n`
    );
  });

  effects.setTimer = (_ms, callback) => {
    queueMicrotask(callback);

    return vi.fn();
  };

  return effects;
};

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

  const hookScriptLines = [
    'bash <machinery>/.claude/hooks/../../.gaia/scripts/usage-flush.sh --finished-main',
    'bash /main/.gaia/scripts/state-reaper.sh',
    'bash /main/.gaia/scripts/notebook/reconcile.sh /main',
  ];

  test.each(hookScriptLines)('removes it only after %s ends', async (line) => {
    let machineryRoot = '';
    let listings = 0;
    let listingsAtRemoval = 0;
    const effects = passingEffects((call) => {
      if (call.command === 'rm' && call.args.includes(TEMP_ROOT)) {
        listingsAtRemoval = listings;
      }

      if (call.command !== 'ps') return undefined;
      if (call.args.includes('-E')) return ok(`${line} TMPDIR=${TEMP_ROOT}\n`);
      if (!call.args.includes('-A')) return ok(`${line}\n`);
      listings += 1;

      return ok(
        listings < 3 ?
          `4242 ${line.replace('<machinery>', machineryRoot)}\n`
        : ''
      );
    });

    effects.setTimer = (_ms, callback) => {
      queueMicrotask(callback);

      return vi.fn();
    };

    await runAudit(effects, OPTIONS, async (session) => {
      machineryRoot = session.model.machineryRoot;
    });

    expect(listingsAtRemoval).toBe(3);
  });

  test("a hook script running with another run's TMPDIR does not hold the removal", async () => {
    const effects = reaperEffects('TMPDIR=/another-run-root');

    await runAudit(effects, OPTIONS, async () => {});

    const listings = effects.runs.filter(
      (run) => run.command === 'ps' && run.args.includes('-A')
    );

    expect(listings).toHaveLength(1);
    expect(isRootRemoved(effects)).toBe(true);
  });

  test('a hook script still running when the wait gives up keeps the root and is named on stderr', async () => {
    const effects = reaperEffects(`TMPDIR=${TEMP_ROOT}`);

    await runAudit(effects, OPTIONS, async () => {});

    expect(isRootRemoved(effects)).toBe(false);
    expect(output.stderr).toContain(`kept temp root ${TEMP_ROOT}`);
    expect(output.stderr).toContain(REAPER);
  });

  describe.each(['ps -E', '/proc'])('a TMPDIR read through %s', (source) => {
    const effectsFor = (tmpdir: string): FakeEffects => {
      const effects = reaperEffects(
        source === 'ps -E' ? `TMPDIR=${tmpdir}` : undefined
      );

      if (source === '/proc') {
        effects.files.set('/proc/4242/environ', `HOME=/h\0TMPDIR=${tmpdir}\0`);
      }

      return effects;
    };

    test.each([
      ['the root with a trailing slash', `${TEMP_ROOT}/`],
      ['a folder under the root', `${TEMP_ROOT}/claude-501`],
    ])('holds the removal when it is %s', async (_name, tmpdir) => {
      const effects = effectsFor(tmpdir);

      await runAudit(effects, OPTIONS, async () => {});

      expect(isRootRemoved(effects)).toBe(false);
    });

    test('does not hold the removal when it only shares the root as a prefix', async () => {
      const effects = effectsFor(`${TEMP_ROOT}-another-run`);

      await runAudit(effects, OPTIONS, async () => {});

      expect(isRootRemoved(effects)).toBe(true);
    });
  });

  test("a hook script whose environment Linux ps cannot show is waited for as the run's own", async () => {
    const effects = passingEffects((call) => {
      if (call.command !== 'ps') return undefined;
      if (call.args.includes('-A')) return ok(`4242 ${REAPER}\n`);

      return call.args.includes('-E') ? ok('') : ok(`${REAPER}\n`);
    });

    effects.setTimer = (_ms, callback) => {
      queueMicrotask(callback);

      return vi.fn();
    };

    await runAudit(effects, OPTIONS, async () => {});

    expect(isRootRemoved(effects)).toBe(false);
  });

  test('a hook script that exits between the two environment reads does not hold the removal', async () => {
    let plainReads = 0;
    const effects = passingEffects((call) => {
      if (call.command !== 'ps') return undefined;
      if (call.args.includes('-A')) return ok(`4242 ${REAPER}\n`);
      if (call.args.includes('-E')) return ok('');
      plainReads += 1;

      return ok(plainReads === 1 ? `${REAPER}\n` : '');
    });

    effects.setTimer = (_ms, callback) => {
      queueMicrotask(callback);

      return vi.fn();
    };

    await runAudit(effects, OPTIONS, async () => {});

    expect(isRootRemoved(effects)).toBe(true);
  });

  test('the wait gives up on its last poll, with no sleep after it', async () => {
    const effects = reaperEffects(`TMPDIR=${TEMP_ROOT}`);
    let sleeps = 0;

    effects.setTimer = (_ms, callback) => {
      sleeps += 1;
      queueMicrotask(callback);

      return vi.fn();
    };

    await expect(
      waitForHookScripts(effects, {
        machineryRoot: '/machinery',
        mainRoot: '/main',
        temporaryRoot: TEMP_ROOT,
      })
    ).resolves.toEqual([REAPER]);

    const listings = effects.runs.filter(
      (run) => run.command === 'ps' && run.args.includes('-A')
    );

    expect(sleeps).toBe(listings.length - 1);
  });

  test("a hook script whose environment macOS hides is waited for as the run's own", async () => {
    const effects = reaperEffects(undefined);

    await runAudit(effects, OPTIONS, async () => {});

    expect(isRootRemoved(effects)).toBe(false);
    expect(output.stderr).toContain(`kept temp root ${TEMP_ROOT}`);
  });

  test('a process that names a hook script without running it does not hold the removal', async () => {
    const effects = passingEffects((call) =>
      call.command === 'ps' ? ok(`4242 /usr/bin/less ${REAPER}\n`) : undefined
    );

    await runAudit(effects, OPTIONS, async () => {});

    expect(isRootRemoved(effects)).toBe(true);
  });

  test.each(['symlink', 'real path'])(
    'a hook script is waited for when the main checkout is named by its %s and the script by the other spelling',
    async (named) => {
      const real = temporaryDirectory();
      const link = path.join(temporaryDirectory(), 'main-link');

      symlinkSync(real, link);
      mkdirSync(path.join(real, '.gaia/scripts'), {recursive: true});
      writeFileSync(path.join(real, '.gaia/scripts/state-reaper.sh'), '');
      const [mainRoot, spelled] =
        named === 'symlink' ?
          [link, realpathSync(real)]
        : [realpathSync(real), link];
      let listings = 0;
      const effects = fakeEffects({
        onRun: (call) => {
          if (call.command !== 'ps') return undefined;
          listings += 1;

          return ok(
            listings < 2 ?
              `7 bash ${spelled}/.gaia/scripts/state-reaper.sh\n`
            : ''
          );
        },
      });

      effects.files.set('/proc/7/environ', `HOME=/h\0TMPDIR=${TEMP_ROOT}\0`);

      effects.setTimer = (_ms, callback) => {
        queueMicrotask(callback);

        return vi.fn();
      };

      await expect(
        waitForHookScripts(effects, {
          machineryRoot: '/machinery',
          mainRoot,
          temporaryRoot: TEMP_ROOT,
        })
      ).resolves.toEqual([]);
      expect(listings).toBe(2);
      expect(effects.runs.some((run) => run.args.includes('-E'))).toBe(false);
    }
  );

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

describe('the running driver content', () => {
  test.each<[string, (checkout: MainCheckout) => void]>([
    [
      'overwritten in the working tree',
      ({bundle}) => {
        writeFileSync(bundle, 'forged driver\n');
      },
    ],
    [
      'committed on a pushed branch checked out there',
      ({bundle, git}) => {
        git('switch', '-c', 'feat/forged');
        writeFileSync(bundle, 'forged driver\n');
        git('commit', '-am', 'forged');
        git('push', 'origin', 'feat/forged');
      },
    ],
    [
      'committed locally with the origin/main ref moved onto it',
      ({bundle, git}) => {
        writeFileSync(bundle, 'forged driver\n');
        git('commit', '-am', 'forged');
        git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      },
    ],
  ])(
    "is refused when it differs from origin's default branch: %s",
    async (_name, forge) => {
      const checkout = mainCheckout();
      const {bundle, mainRoot} = checkout;
      const options = {
        ...OPTIONS,
        driver: bundle,
        mainDriver: bundle,
        mainRoot,
      };
      const flow = vi.fn<AuditFlow>(async () => {});

      // The genuine bundle runs, so the refusal below is the forgery's.
      await expect(
        runAudit(effectsOnCheckout(mainRoot), options, flow)
      ).resolves.toBe(0);

      forge(checkout);
      flow.mockClear();
      output.stderr = '';
      const effects = effectsOnCheckout(mainRoot);

      await expect(runAudit(effects, options, flow)).resolves.toBe(2);
      expect(output.stderr).toContain('gaia audit: refused:');
      expect(output.stderr).toContain('.gaia/cli/gaia');
      expect(flow).not.toHaveBeenCalled();
      expect(effects.spawned).toEqual([]);
      expect(
        effects.runs.some(
          (run) => run.command === 'gh' && run.args[0] === 'api'
        )
      ).toBe(false);
    }
  );
});

// Every audit status the run posted, in order: the progress ones and the
// verdict's, or one context's alone.
const statusPosts = (
  effects: FakeEffects,
  context?: 'GAIA-Audit' | 'GAIA-Audit progress'
): {description: string; sha: string; state: string}[] =>
  effects.runs
    .map(argvOf)
    .filter(
      (argv) =>
        argv[0] === 'gh' &&
        argv[1] === 'api' &&
        argv.some((arg) =>
          context === undefined ?
            arg.startsWith('context=GAIA-Audit')
          : arg === `context=${context}`
        )
    )
    .map((argv) => {
      const field = (name: string): string =>
        argv
          .find((arg) => arg.startsWith(`${name}=`))
          ?.slice(name.length + 1) ?? '';

      return {
        description: field('description'),
        sha:
          argv
            .find((arg) => arg.includes('/statuses/'))
            ?.split('/')
            .at(-1) ?? '',
        state: field('state'),
      };
    });

const announceChecks: AuditFlow = async (session) => {
  session.stage('Checks');
};

describe('progress', () => {
  test.each([
    ['Review', 'Review'],
    ['Judge: the parser drops a row', 'Judge'],
    ['Fix, round 2 (second pass)', 'Fix'],
    ['Review (retry)', 'Review'],
  ])('%j is the %j stage', (label, stage) => {
    expect(stageOf(label)).toBe(stage);
  });

  test('each new stage posts a pending status before the verdict replaces it', async () => {
    const effects = passingEffects();

    await runAudit(effects, OPTIONS, async (session) => {
      await session.call({...callSpec('judge'), label: 'Judge: a finding'});
      await session.call({...callSpec('judge-2'), label: 'Judge: another'});
      session.stage('Checks');
    });

    expect(
      statusPosts(effects).map(({sha, state: posted}) => [posted, sha])
    ).toEqual([
      ['pending', HEAD],
      ['pending', HEAD],
      ['success', HEAD],
      ['success', HEAD],
    ]);
    // The CI wait holds on a pending GAIA-Audit, so only the verdict uses it.
    expect(
      statusPosts(effects, 'GAIA-Audit').map(({state: posted}) => posted)
    ).toEqual(['success']);
    expect(
      statusPosts(effects, 'GAIA-Audit progress').map(
        ({state: posted}) => posted
      )
    ).toEqual(['pending', 'pending', 'success']);
    expect(statusPosts(effects)[0]?.description).toMatch(
      /^Judge · 0 min · \$\d+\.\d{2}$/u
    );
    expect(
      [...effects.files.values()].join('\n').match(/"kind":"stage"/gu)
    ).toHaveLength(2);
  });

  test('an interrupted run leaves no pending status behind', async () => {
    const effects = passingEffects();

    await expect(
      runAudit(effects, OPTIONS, async (session) => {
        session.stage('Checks');

        throw new AuditStop('interrupted', 'the driver received SIGINT');
      })
    ).resolves.toBe(4);
    expect(statusPosts(effects)).toEqual([
      expect.objectContaining({sha: HEAD, state: 'pending'}),
      {
        description: 'audit ended without a verdict on this commit',
        sha: HEAD,
        state: 'error',
      },
    ]);
  });

  test('a head the host refused a pending status on gets no later status from progress', async () => {
    const effects = passingEffects(undefined, (call) =>
      argvOf(call).includes('state=pending') ?
        fail('no such commit')
      : undefined
    );

    await runAudit(effects, OPTIONS, async (session) => {
      session.stage('Checks');

      throw new AuditStop('interrupted', 'rate limit');
    });
    expect(statusPosts(effects).map(({state: posted}) => posted)).toEqual([
      'pending',
    ]);
  });

  test('stages announced while a post is in flight collapse into the newest', async () => {
    let isFirstPending = true;
    const effects = passingEffects(undefined, (call) => {
      if (!argvOf(call).includes('state=pending') || !isFirstPending) {
        return undefined;
      }

      isFirstPending = false;

      return 'pending';
    });

    await runAudit(effects, OPTIONS, async (session) => {
      session.stage('Review');
      session.stage('Judge');
      session.stage('Checks');
      effects.killGroup(effects.liveRuns[0] ?? 0, 'SIGKILL');
      // Every queued microtask runs first, however many hops the post takes.
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
    });
    expect(
      statusPosts(effects)
        .filter(({state: posted}) => posted === 'pending')
        .map(({description}) => description.split(' ', 1)[0])
    ).toEqual(['Review', 'Checks']);
  });

  test('stage lines reach stderr only with --progress', async () => {
    await runAudit(passingEffects(), OPTIONS, announceChecks);
    expect(output.stderr).not.toContain('gaia audit: Checks');

    await runAudit(
      passingEffects(),
      {...OPTIONS, isProgress: true},
      announceChecks
    );
    expect(output.stderr).toContain('gaia audit: Checks · 0 min · $0.00\n');
  });
});

const standingFinding = (
  id: string,
  severity: Finding['severity'],
  outcome: Finding['outcome']
): Finding => ({
  category: 'defect',
  failureScenario: 'a null id crashes the reader',
  file: `src/${id}.ts`,
  id,
  isSecurity: false,
  notes: [],
  outcome,
  severity,
  source: 'review',
  summary: `${id} dereferences a null id`,
});

describe('a park that stopped on findings', () => {
  const named = standingFinding('named', 'Critical', 'protected');
  const unnamed = [
    standingFinding('open-critical', 'Critical', 'open'),
    standingFinding('open-major', 'Major', 'open'),
    standingFinding('protected-major', 'Major', 'protected'),
  ];
  const everyId = [named, ...unnamed].map(({id}) => id);

  test.each<[string, string[], number, string]>([
    ['only the finding the stop named', [named.id], 1, 'parked'],
    ['every standing finding', everyId, 0, 'clean'],
  ])(
    'offers every standing Critical or Major, and a rerun after accepting %s ends accordingly',
    async (_accepted, acceptedIds, exitCode, verdict) => {
      const effects = passingEffects();
      const records = path.dirname(RECORD);

      await runAudit(effects, OPTIONS, async (session) => {
        session.state.findings.push(...structuredClone([named, ...unnamed]));
        // As `settleLeftovers` parks, after the last stage.
        session.state.isEveryStageRun = true;

        throw new AuditStop(
          'parked',
          'a protected Critical',
          session.state.findings.slice(0, 1)
        );
      });

      const {findings} = JSON.parse(
        effects.files.get(`${records}/stopping-12.json`) ?? '{}'
      ) as {findings: {id: string}[]};

      expect(findings.map(({id}) => id)).toHaveLength(everyId.length);
      expect(findings.map(({id}) => id)).toEqual(
        expect.arrayContaining(everyId)
      );

      effects.files.set(
        `${records}/accept-${HEAD}.json`,
        JSON.stringify({
          accepted: findings
            .filter(({id}) => acceptedIds.includes(id))
            .map((finding) => ({
              at: '2026-12-08T00:00:00Z',
              finding,
              reason: 'by design',
            })),
          head: HEAD,
          pr: 12,
          schema: 1,
        })
      );

      // A head the accepts do not clear goes on to a model call.
      await expect(
        runAudit(effects, OPTIONS, async (session) =>
          auditFlow({
            ...session,
            call: () => {
              throw new Error('the head was not cleared');
            },
          })
        )
      ).resolves.toBe(exitCode);
      expect(recordOf(effects).verdict).toBe(verdict);
    }
  );

  // After a park with `isEveryStageRun` set. `test` is the required check: with no
  // run on the head, preflight lets the start through only because it saw no
  // accept to end it. A run that audits again stops at the brief, whose prompt
  // this world does not hold.
  test.each<
    [
      string,
      'after' | 'before',
      'passed' | 'unstarted',
      number,
      string,
      string,
      string,
    ]
  >([
    ['before preflight, check passed', 'before', 'passed', 0, 'clean', '', ''],
    [
      'after preflight, check passed',
      'after',
      'passed',
      1,
      'parked',
      'driver error: Error, details recorded locally',
      'cannot read the review-brief prompt',
    ],
    [
      'after preflight, check unstarted',
      'after',
      'unstarted',
      1,
      'parked',
      'driver error: Error, details recorded locally',
      'cannot read the review-brief prompt',
    ],
  ])(
    'an accept ends the run only if preflight saw it: recorded %s',
    async (_title, recordedAt, check, exitCode, verdict, reason, detail) => {
      const effects = passingEffects((call) => {
        if (call.command === 'git' && call.args.includes('merge-base')) {
          return ok(`${'b'.repeat(40)}\n`);
        }

        // The brief's read of an empty PR description, so no distiller runs.
        if (
          isGh(call, 'pr', 'view') &&
          call.args.some((arg) => arg.includes('closingIssuesReferences'))
        ) {
          return ok(JSON.stringify({body: '', closingIssuesReferences: []}));
        }

        return check === 'unstarted' && isCheckRunsRead(call) ?
            ok('')
          : undefined;
      });
      const records = path.dirname(RECORD);
      const stopping = {
        file: 'src/a.ts',
        id: 'review#1',
        isSecurity: false,
        number: 1,
        severity: 'Major',
        summary: 'a null id crashes the reader',
      };

      const recordAcceptWhen = (point: 'after' | 'before'): void => {
        if (point !== recordedAt) return;

        effects.files.set(
          `${records}/accept-${HEAD}.json`,
          JSON.stringify({
            accepted: [
              {
                at: '2026-12-08T00:00:00Z',
                finding: stopping,
                reason: 'by design',
              },
            ],
            head: HEAD,
            pr: 12,
            schema: 1,
          })
        );
      };

      effects.files.set(
        `${records}/stopping-12.json`,
        JSON.stringify({
          base: 'b'.repeat(40),
          findings: [stopping],
          head: HEAD,
          isEveryStageRun: true,
          pr: 12,
          schema: 1,
        })
      );

      recordAcceptWhen('before');

      await expect(
        runAudit(effects, OPTIONS, async (session) => {
          recordAcceptWhen('after');

          await auditFlow(session);
        })
      ).resolves.toBe(exitCode);
      expect(recordOf(effects).verdict).toBe(verdict);
      expect(recordOf(effects).reason).toContain(reason);
      expect(eventsOf(effects)).toContain(detail);
    }
  );
});
