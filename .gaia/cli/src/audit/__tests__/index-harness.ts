import {afterEach, beforeEach, vi} from 'vitest';
import {registerTemporaryDirectories} from '../../fitness/check-support.js';
import type {AuditFlow} from '../index.js';
import type {AuditOptions} from '../preflight.js';
import type {FakeEffects, RunAsyncHandler, RunCall} from './fake-effects.js';
import {argvOf, fail, fakeEffects, ok} from './fake-effects.js';

export const HEAD = 'a'.repeat(40);

export const OPTIONS: AuditOptions = {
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

export const TEMP_ROOT = '/audit-temp-root';

export const RECORD = `/main/.gaia/local/protected/audit/record-${HEAD}.json`;

export const isGh = (call: RunCall, ...head: string[]): boolean => {
  const [command, ...args] = argvOf(call);

  return command === 'gh' && head.every((part, index) => args[index] === part);
};

export const bashScript = (call: RunCall): string =>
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

export const isCheckRunsRead = (call: RunCall): boolean =>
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
export const passingEffects = (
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
        call.args.includes('baseRefName,headRefOid,id,state')
      ) {
        return ok(
          JSON.stringify({
            baseRefName: 'main',
            headRefOid: HEAD,
            id: 'PR',
            state: 'OPEN',
          })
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

export const callSpec = (step: string) => ({
  kind: 'review',
  label: 'Review',
  prompt: 'p',
  shape: 'readOnly' as const,
  step,
});

export const output = {stderr: '', stdout: ''};

export const captureOutput = (): void => {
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
};

export const parkCall = (effects: FakeEffects): RunCall | undefined =>
  effects.runs.find(
    (run) =>
      run.command === 'bash' &&
      run.args.some((arg) => arg.endsWith('autonomy-park.sh'))
  );

export const recordOf = (
  effects: FakeEffects
): {reason: string; verdict: string} =>
  JSON.parse(effects.files.get(RECORD) ?? '{}') as {
    reason: string;
    verdict: string;
  };

export const eventsOf = (effects: FakeEffects): string =>
  [...effects.files].find(([file]) => file.endsWith('events.jsonl'))?.[1] ?? '';

export const throwing =
  (error: Error): AuditFlow =>
  async () => {
    throw error;
  };

export const isRootRemoved = (effects: FakeEffects): boolean =>
  effects.runs.some((run) => argvOf(run).join(' ') === `rm -rf ${TEMP_ROOT}`);

export const registerDriverDirectories = (): (() => string) =>
  registerTemporaryDirectories('gaia-driver-');
