import {execFileSync} from 'node:child_process';
import type {ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {describeHeldLock} from './storybook-lock';
import type {StorybookLock} from './storybook-lock';
import {isProcessAlive} from './worker-server';

// What `storybook-run.ts` decides and drives once it has asked for the lock.

export type StorybookMode = 'build' | 'test';

/**
 * The `pnpm` commands each kind of run takes, in order. A run builds first:
 * `storybook-static` is gitignored, so a fresh checkout has none to serve.
 */
export const storybookSteps = (
  mode: StorybookMode,
  extraArguments: string[]
): string[][] =>
  mode === 'build' ?
    [['exec', 'storybook', 'build', '--test', ...extraArguments]]
  : [['build-storybook'], ['exec', 'playwright', 'test', ...extraArguments]];

/**
 * Why a run must not start, or undefined when it may. Another holder's lock
 * refuses every run; a build also refuses under a server that is serving. No
 * `lock` means the run inherited its parent's.
 */
export const findRefusal = async ({
  findServingRun,
  lock,
  mode,
}: {
  findServingRun: () => Promise<string | undefined>;
  lock: StorybookLock | undefined;
  mode: StorybookMode;
}): Promise<string | undefined> => {
  if (lock?.kind === 'held') {
    return describeHeldLock(lock.holderPid, lock.entry);
  }

  return mode === 'build' ? findServingRun() : undefined;
};

// A terminal's Ctrl-C reaches the whole process group, and a second SIGINT
// makes Playwright quit without cleaning up, so only these are passed on.
const FORWARDED_SIGNALS = ['SIGHUP', 'SIGTERM'] as const;

type SignalListener = (signal: NodeJS.Signals) => void;

type SignalSource = {
  off: (signal: NodeJS.Signals, listener: SignalListener) => unknown;
  on: (signal: NodeJS.Signals, listener: SignalListener) => unknown;
};

const EXIT_POLL_INTERVAL_MILLISECONDS = 100;
const EXIT_TIMEOUT_MILLISECONDS = 10_000;

/** A process and every descendant of it, or it alone when `ps` cannot say. */
const listProcessTree = (rootId: number): number[] => {
  const processIds = [rootId];
  let table: string;

  try {
    table = execFileSync('/bin/ps', ['-A', '-o', 'pid=,ppid='], {
      encoding: 'utf8',
    });
  } catch {
    return processIds;
  }

  const rows = table
    .split('\n')
    .map((line) => line.trim().split(/\s+/).map(Number));

  for (const processId of processIds) {
    for (const [childId, parentId] of rows) {
      if (parentId === processId) processIds.push(childId);
    }
  }

  return processIds;
};

// A `pnpm` launcher dies without passing a signal on, so each process below it
// gets the signal directly.
const signalProcessTree = (
  rootId: number,
  signal: NodeJS.Signals
): number[] => {
  const processIds = listProcessTree(rootId);

  for (const processId of processIds) {
    try {
      process.kill(processId, signal);
    } catch {
      // Already gone.
    }
  }

  return processIds;
};

const waitForExit = async (processIds: number[]): Promise<void> => {
  const deadline = Date.now() + EXIT_TIMEOUT_MILLISECONDS;

  while (processIds.some(isProcessAlive) && Date.now() < deadline) {
    await sleep(EXIT_POLL_INTERVAL_MILLISECONDS);
  }
};

/**
 * Runs the steps in order and resolves with the exit code. It outlives a
 * signaled child so that one can clean up before the lock is released, and
 * starts no further step.
 */
export const runSteps = async ({
  signals = process,
  startStep,
  steps,
}: {
  signals?: SignalSource;
  startStep: (step: string[]) => ChildProcess;
  steps: string[][];
}): Promise<number> => {
  let child: ChildProcess | undefined;
  const interruption = new AbortController();
  const signaledIds: number[] = [];

  const markInterrupted = () => {
    interruption.abort();
  };

  const forwardSignal = (signal: NodeJS.Signals) => {
    interruption.abort();

    if (child?.pid !== undefined) {
      signaledIds.push(...signalProcessTree(child.pid, signal));
    }
  };
  signals.on('SIGINT', markInterrupted);

  for (const signal of FORWARDED_SIGNALS) signals.on(signal, forwardSignal);

  try {
    for (const step of steps) {
      child = startStep(step);
      const [code] = (await once(child, 'exit')) as [null | number];

      // A step that ends well after a signal still fails the run.
      if (code === 0 && interruption.signal.aborted) return 1;
      if (code !== 0) return code ?? 1;
    }

    return 0;
  } finally {
    await waitForExit(signaledIds);
    signals.off('SIGINT', markInterrupted);

    for (const signal of FORWARDED_SIGNALS) signals.off(signal, forwardSignal);
  }
};
