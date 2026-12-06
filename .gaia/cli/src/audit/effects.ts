/**
 * The audit driver's one seam to the outside world: processes, files, the
 * clock, timers and signals. Every audit module that touches the outside
 * world takes an `Effects`, so vitest drives each branch with a fake. The
 * shipped bundle builds only `realEffects`, and nothing in it reads an
 * environment variable that swaps a model call, the gate or GitHub for a
 * stub: a seam a session could set would let it forge a clean record.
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
import type {ProcessResult, RunOptions} from '../util/run-process.js';
import {run} from '../util/run-process.js';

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
  /** Calls `callback` after `ms`; returns the canceller. */
  setTimer: (ms: number, callback: () => void) => () => void;
  /** Starts `command` as the leader of its own process group, stdin closed. */
  spawnDetached: (spec: DetachedSpec) => DetachedChild;
  /** `mode` is the file's permission bits; unset leaves the default 0o644. */
  writeFile: (filePath: string, text: string, mode?: number) => void;
};

export type GroupSignal = 'SIGINT' | 'SIGKILL' | 'SIGTERM';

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
  // A pid that never spawned is -1; a negative pid of it would signal every
  // process this user may signal.
  if (pid <= 1) return;

  try {
    process.kill(-pid, signal);
  } catch {
    // The group is already gone.
  }
};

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
