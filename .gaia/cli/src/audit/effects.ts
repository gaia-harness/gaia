/**
 * The audit driver's seam to the outside world: processes, files, the clock,
 * timers and signals. A module that reaches it through an `Effects` can be
 * driven by vitest with a fake; a few direct filesystem and output calls
 * bypass it. The shipped bundle builds only `realEffects`, and nothing in it
 * reads an environment variable that swaps a model call, the gate or GitHub
 * for a stub: a seam a session could set would let it forge a clean record.
 */
import {spawn} from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
} from 'node:fs';
import {atomicWriteFileSync} from '../util/atomic-write.js';
import {withExclusiveFileLock} from '../util/exclusive-file-lock.js';
import {MAX_GIT_BUFFER_BYTES} from '../util/git-buffer.js';
import type {ProcessResult, RunOptions} from '../util/run-process.js';
import {run} from '../util/run-process.js';
import type {ChildRegistry} from './supervise.js';

/** A long step's options: `children` holds its group while it runs. */
export type AsyncRunOptions = RunOptions & {children?: ChildRegistry};

export type DetachedChild = {exited: Promise<ChildExit>; pid: number};

export type DetachedSpec = {
  args: readonly string[];
  command: string;
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
  stderrFile: string;
  stdoutFile: string;
};

export type Effects = {
  appendFile: (filePath: string, text: string) => void;
  /** Runs `section` while holding `lockFile` against every other process. */
  exclusively: <Result>(lockFile: string, section: () => Result) => Result;
  /** Whether any process of the group `pid` leads is left. */
  isGroupAlive: (pid: number) => boolean;
  /** Set for one audit run: whether its flow ended or was interrupted, so a wait starts nothing more. */
  isStopped?: () => boolean;
  /** Sends `signal` to the process group `pid` leads, and to nothing else. */
  killGroup: (pid: number, signal: GroupSignal) => void;
  mkdir: (directory: string) => void;
  now: () => Date;
  /** Calls `handler` on SIGINT or SIGTERM to the driver; returns the remover. */
  onSignal: (handler: (signal: GroupSignal) => void) => () => void;
  readFile: (filePath: string) => string | undefined;
  run: (
    command: string,
    args: readonly string[],
    options?: RunOptions
  ) => ProcessResult;
  /**
   * Runs a long step as the leader of its own process group, so the driver's
   * signal handler can run, and kill the group, while it waits.
   */
  runAsync: (
    command: string,
    args: readonly string[],
    options?: AsyncRunOptions
  ) => Promise<ProcessResult>;
  /** Calls `callback` after `ms`; returns the canceller. */
  setTimer: (ms: number, callback: () => void) => () => void;
  /** Starts `command` as the leader of its own process group, stdin closed. */
  spawnDetached: (spec: DetachedSpec) => DetachedChild;
  /** `mode` is the file's permission bits; unset keeps a replaced file's own, and gives a new one 0o644. */
  writeFile: (filePath: string, text: string, mode?: number) => void;
};

export type GroupSignal = 'SIGINT' | 'SIGKILL' | 'SIGTERM';

/**
 * `effects` with `TMPDIR` and `CLAUDE_CODE_TMPDIR` set to `directory` for every
 * process it starts. Claude Code puts its session folders under the second,
 * never under `TMPDIR`.
 */
export const withTemporaryRoot = (
  effects: Effects,
  directory: string
): Effects => {
  const withRoot = (
    env: Readonly<Record<string, string | undefined>> | undefined
  ): Record<string, string | undefined> => ({
    ...(env ?? process.env),
    CLAUDE_CODE_TMPDIR: directory,
    TMPDIR: directory,
  });

  return {
    ...effects,
    run: (command, args, options) =>
      effects.run(command, args, {...options, env: withRoot(options?.env)}),
    runAsync: async (command, args, options) =>
      effects.runAsync(command, args, {
        ...options,
        env: withRoot(options?.env),
      }),
    spawnDetached: (spec) =>
      effects.spawnDetached({...spec, env: withRoot(spec.env)}),
  };
};

type ChildExit = {code: null | number; signal: null | string};

const spawnDetachedReal = (spec: DetachedSpec): DetachedChild => {
  const stdoutDescriptor = openSync(spec.stdoutFile, 'w');
  const stderrDescriptor = openSync(spec.stderrFile, 'w');
  const child = spawn(spec.command, [...spec.args], {
    cwd: spec.cwd,
    detached: true,
    env: spec.env,
    stdio: ['ignore', stdoutDescriptor, stderrDescriptor],
  });

  closeSync(stdoutDescriptor);
  closeSync(stderrDescriptor);

  const exited = new Promise<ChildExit>((resolve) => {
    child.on('error', () => {
      resolve({code: 127, signal: null});
    });
    child.on('exit', (code, signal) => {
      resolve({code, signal});
    });
  });

  return {exited, pid: child.pid ?? -1};
};

const killGroupReal = (pid: number, signal: GroupSignal): void => {
  // A child that never spawned has pid -1, which negates to process 1 rather
  // than a group; pid 1 negates to -1, every process this user may signal.
  if (pid <= 1) return;

  try {
    process.kill(-pid, signal);
  } catch {
    // The group is already gone.
  }
};

/** A deadline's exit code, as `timeout(1)` reports one. */
export const TIMED_OUT_EXIT = 124;

// Long enough for a test runner or dev server to flush and exit on TERM,
// short enough that a wedged group stops soon after.
const GROUP_KILL_GRACE_MILLISECONDS = 5000;

export const GROUP_POLL_MILLISECONDS = 100;

// Past the KILL by a second: a group still answering then is only waiting to
// be reaped, and the step settles rather than hang on it.
export const MAXIMUM_GROUP_POLLS =
  (GROUP_KILL_GRACE_MILLISECONDS + 1000) / GROUP_POLL_MILLISECONDS;

const isGroupAlive = (pid: number): boolean => {
  if (pid <= 1) return false;

  try {
    process.kill(-pid, 0);

    return true;
  } catch {
    return false;
  }
};

// The group is signalled again once the command itself exits: a grandchild
// left in it (a test worker, a dev server) would hold the output pipes open,
// and `close` would wait on it past any deadline. The step settles, and the
// group leaves `children`, only once the group is gone: one that ignores TERM
// with its output redirected closes no pipe, and only the KILL ends it.
const runAsyncReal = async (
  command: string,
  args: readonly string[],
  options: AsyncRunOptions = {}
): Promise<ProcessResult> =>
  new Promise((resolve) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd ?? process.cwd(),
      detached: true,
      env: options.env ?? process.env,
      stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    const pid = child.pid ?? -1;
    const output = {stderr: '', stdout: ''};
    const step: {
      deadline?: NodeJS.Timeout;
      exitCode?: number;
      hasOverflowed: boolean;
      hasTimedOut: boolean;
      isSettled: boolean;
    } = {hasOverflowed: false, hasTimedOut: false, isSettled: false};
    const timers: NodeJS.Timeout[] = [];

    const stopGroup = (): void => {
      killGroupReal(pid, 'SIGTERM');
      timers.push(
        setTimeout(() => {
          killGroupReal(pid, 'SIGKILL');
        }, GROUP_KILL_GRACE_MILLISECONDS)
      );
    };

    const settle = (result: ProcessResult): void => {
      if (step.isSettled) return;
      step.isSettled = true;
      clearTimeout(step.deadline);
      for (const timer of timers) clearTimeout(timer);
      options.children?.delete(pid);
      resolve(result);
    };

    const whenGroupGone = (done: () => void, polls = 0): void => {
      if (!isGroupAlive(pid) || polls >= MAXIMUM_GROUP_POLLS) {
        done();

        return;
      }

      timers.push(
        setTimeout(() => {
          whenGroupGone(done, polls + 1);
        }, GROUP_POLL_MILLISECONDS)
      );
    };

    if (pid > 1) options.children?.add(pid);

    if (options.timeoutSeconds !== undefined) {
      step.deadline = setTimeout(() => {
        step.hasTimedOut = true;
        stopGroup();
      }, options.timeoutSeconds * 1000);
    }

    // The same cap `run` puts on a stream: past it the output is dropped and
    // the step stopped, so a flooding command cannot exhaust the driver.
    const held = {stderr: 0, stdout: 0};

    const collect =
      (stream: 'stderr' | 'stdout') =>
      (chunk: string): void => {
        held[stream] += Buffer.byteLength(chunk);

        if (held[stream] <= MAX_GIT_BUFFER_BYTES) {
          output[stream] += chunk;
        } else if (!step.hasOverflowed) {
          step.hasOverflowed = true;
          stopGroup();
        }
      };

    child.stdout?.setEncoding('utf8').on('data', collect('stdout'));
    child.stderr?.setEncoding('utf8').on('data', collect('stderr'));
    child.on('error', (error: Error) => {
      settle({exitCode: 127, stderr: error.message, stdout: ''});
    });
    child.on('exit', (code) => {
      // A timeout is reported only when the command itself was still running
      // at the deadline, never for a leftover the group stop below catches.
      clearTimeout(step.deadline);
      // A signal-terminated command has no code; it is no success.
      step.exitCode = code ?? 1;
      stopGroup();
    });

    const settleClosed = (): void => {
      if (step.hasTimedOut) {
        settle({
          exitCode: TIMED_OUT_EXIT,
          stderr: `${output.stderr}timed out after ${options.timeoutSeconds}s\n`,
          stdout: output.stdout,
        });

        return;
      }

      if (step.hasOverflowed) {
        settle({
          exitCode: 1,
          stderr: `${output.stderr}output passed ${MAX_GIT_BUFFER_BYTES} bytes\n`,
          stdout: output.stdout,
        });

        return;
      }

      settle({exitCode: step.exitCode ?? 1, ...output});
    };

    child.on('close', () => {
      whenGroupGone(settleClosed);
    });

    // A command that exits without reading its stdin must not fail the step.
    child.stdin?.on('error', () => {});
    child.stdin?.end(options.input);
  });

const onSignalReal = (handler: (signal: GroupSignal) => void): (() => void) => {
  const onInterrupt = (): void => {
    handler('SIGINT');
  };

  const onTerminate = (): void => {
    handler('SIGTERM');
  };

  process.on('SIGINT', onInterrupt);
  process.on('SIGTERM', onTerminate);

  return () => {
    process.off('SIGINT', onInterrupt);
    process.off('SIGTERM', onTerminate);
  };
};

export const realEffects: Effects = {
  appendFile: (filePath, text) => {
    appendFileSync(filePath, text);
  },
  exclusively: withExclusiveFileLock,
  isGroupAlive,
  killGroup: killGroupReal,
  mkdir: (directory) => {
    mkdirSync(directory, {recursive: true});
  },
  now: () => new Date(),
  onSignal: onSignalReal,
  readFile: (filePath) => {
    try {
      return readFileSync(filePath, 'utf8');
    } catch {
      return undefined;
    }
  },
  run,
  runAsync: runAsyncReal,
  setTimer: (ms, callback) => {
    const timer = setTimeout(callback, ms);

    return () => {
      clearTimeout(timer);
    };
  },
  spawnDetached: spawnDetachedReal,
  writeFile: (filePath, text, mode) => {
    atomicWriteFileSync(
      filePath,
      text,
      mode === undefined ? undefined : {mode}
    );
  },
};
