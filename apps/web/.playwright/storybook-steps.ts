import {execFileSync, spawn} from 'node:child_process';
import type {ChildProcess, SpawnOptions} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import {setTimeout as sleep} from 'node:timers/promises';
import {describeHeldLock} from './storybook-lock';
import type {StorybookLock} from './storybook-lock';
import {isProcessAlive, readProcessStatFields} from './worker-server';

// What `storybook-run.ts` decides and drives around the lock. Run as a script,
// this file is the supervisor `startSupervisedStep` starts.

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

/**
 * A `pid ppid command` line for every process, read from /proc on Linux, where
 * a slim image has no `ps`. Throws when it cannot say.
 */
const readProcessTable = (): string => {
  if (process.platform !== 'linux') {
    return execFileSync('/bin/ps', ['-A', '-o', 'pid=,ppid=,command='], {
      encoding: 'utf8',
      // Every command line on the machine can pass the 1 MiB default.
      maxBuffer: 64 * 1024 * 1024,
    });
  }

  return fs
    .readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .map((name) => {
      try {
        const [, parentId] = readProcessStatFields(Number(name));
        const command = fs.readFileSync(`/proc/${name}/cmdline`, 'utf8');

        return `${name} ${parentId} ${command.replaceAll(/[\0\s]+/g, ' ')}`;
      } catch {
        // Exited since the listing.
        return '';
      }
    })
    .join('\n');
};

/** A process and every descendant of it, or it alone when that is unknown. */
const listProcessTree = (rootId: number): number[] => {
  const processIds = [rootId];
  let table: string;

  try {
    table = readProcessTable();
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

const OWNER_PIPE_DESCRIPTOR = 3;

/**
 * Starts a command under a supervisor that stops the command's process tree once
 * the caller is gone. The caller holds the other end of a pipe, which the kernel
 * closes even on SIGKILL, where no handler in the caller runs.
 */
export const startSupervisedStep = (
  command: string[],
  options: Pick<SpawnOptions, 'cwd' | 'env'> = {}
): ChildProcess =>
  spawn(
    process.execPath,
    ['--import', 'tsx', import.meta.filename, ...command],
    {...options, stdio: ['inherit', 'inherit', 'inherit', 'pipe']}
  );

// The supervisor stays in the terminal's process group, so Ctrl-C and a closed
// terminal reach the command. It outlives those signals, so the tree stays listed
// under it while the command cleans up. SIGHUP and SIGTERM are also passed on:
// the caller cannot list the command without `ps`, or before it has started.
const supervise = ([executable, ...commandArguments]: string[]): void => {
  let child: ChildProcess | undefined;
  process.on('SIGINT', () => {});

  // A listener runs only after this function returns, so `child` is set.
  const passOn = (signal: NodeJS.Signals) => {
    if (child?.pid !== undefined) signalProcessTree(child.pid, signal);
  };

  for (const signal of FORWARDED_SIGNALS) process.on(signal, passOn);

  child = spawn(executable, commandArguments, {stdio: 'inherit'});
  const ownerPipe = new net.Socket({fd: OWNER_PIPE_DESCRIPTOR});

  const stopCommand = () => {
    if (child.pid !== undefined) signalProcessTree(child.pid, 'SIGTERM');
  };
  ownerPipe.on('end', stopCommand);
  ownerPipe.on('error', stopCommand);
  ownerPipe.resume();

  child.once('error', (error) => {
    process.stderr.write(`${String(error)}\n`);
    process.exitCode = 127;
    ownerPipe.destroy();
  });
  child.once('exit', (code) => {
    process.exitCode = code ?? 1;
    ownerPipe.destroy();
  });
};

const LAUNCHER_CHECK_INTERVAL_MILLISECONDS = 500;

// `pnpm`, its native binary, or `node` running it.
const PNPM_COMMAND =
  /^(?:\S*\/)?(?:node\s+(?:--\S+\s+)*(?:\S*\/)?)?pnpm[\w.-]*(?:\s|$)/;

/**
 * The ancestors of a process up to its outermost `pnpm`, read from a
 * `ps -o pid=,ppid=,command=` table: the processes a user or a supervisor kills
 * to stop the run. Empty without a `pnpm` above. Undefined when `userAgent` says
 * `pnpm` started the run, yet the whole chain up to PID 1 holds none: that
 * `pnpm` is already dead.
 */
export const findLaunchers = (
  table: string,
  processId: number,
  userAgent?: string
): number[] | undefined => {
  const rows = new Map(
    table.split('\n').map((line) => {
      const [id, parentId, ...command] = line.trim().split(/\s+/);

      return [
        Number(id),
        {command: command.join(' '), parentId: Number(parentId)},
      ];
    })
  );
  const ancestors: number[] = [];
  let launcherCount = 0;
  let current = rows.get(processId)?.parentId ?? 0;

  while (current > 1 && rows.has(current) && !ancestors.includes(current)) {
    const {command, parentId} = rows.get(current)!;
    ancestors.push(current);
    if (PNPM_COMMAND.test(command)) launcherCount = ancestors.length;
    current = parentId;
  }

  // PID 1 is never watched, but a container can run `pnpm` as it.
  const isOrphaned =
    userAgent?.startsWith('pnpm/') === true &&
    launcherCount === 0 &&
    rows.has(processId) &&
    current <= 1 &&
    !PNPM_COMMAND.test(rows.get(1)?.command ?? '');

  return isOrphaned ? undefined : ancestors.slice(0, launcherCount);
};

/**
 * This process's launchers, or none when the process table is unreadable.
 * Undefined when they died before it could read them.
 */
export const readLaunchers = (): number[] | undefined => {
  let table: string;

  try {
    table = readProcessTable();
  } catch {
    return [];
  }

  return findLaunchers(table, process.pid, process.env.npm_config_user_agent);
};

// Off Linux `isProcessAlive` spawns a `ps` per process, too many for a poll.
const areAllAlive = (processIds: number[]): boolean => {
  if (process.platform === 'linux' || processIds.length === 0) {
    return processIds.every(isProcessAlive);
  }

  try {
    const states = execFileSync(
      '/bin/ps',
      ['-o', 'stat=', '-p', processIds.join(',')],
      {encoding: 'utf8'}
    );

    // An exited process has no line, and a zombie's starts with Z.
    return (
      states.split('\n').filter((state) => /^\s*[^\sZ]/.test(state)).length ===
      processIds.length
    );
  } catch (error) {
    // `ps` exits 1 when none of them exists; another failure says nothing.
    return (error as {status?: number}).status !== 1;
  }
};

/**
 * Calls `onGone` once a launcher has died, again on each check until it returns
 * true. A killed `pnpm` passes nothing on, so nothing else tells the run.
 * Returns what stops the watch.
 */
export const watchLaunchers = (
  launchers: number[],
  onGone: () => boolean
): (() => void) => {
  const watch = setInterval(() => {
    if (areAllAlive(launchers)) return;
    if (onGone()) clearInterval(watch);
  }, LAUNCHER_CHECK_INTERVAL_MILLISECONDS);
  watch.unref();

  return () => {
    clearInterval(watch);
  };
};

/**
 * Runs the steps in order and resolves with the exit code. It outlives a
 * signaled child so that one can clean up before the lock is released, and
 * starts no further step. A step still running `interruptGraceMilliseconds`
 * after a SIGINT gets a SIGTERM: a SIGINT sent to this process alone never
 * reached it. A dead launcher stops the run as a SIGTERM does, except after a
 * SIGINT: Ctrl-C reaches `pnpm` too, and must not cut that grace short.
 */
export const runSteps = async ({
  interruptGraceMilliseconds = EXIT_TIMEOUT_MILLISECONDS,
  launchers = [],
  signals = process,
  startStep,
  steps,
}: {
  interruptGraceMilliseconds?: number;
  launchers?: number[];
  signals?: SignalSource;
  startStep: (step: string[]) => ChildProcess;
  steps: string[][];
}): Promise<number> => {
  let child: ChildProcess | undefined;
  const interruption = new AbortController();
  const signaledIds: number[] = [];
  let escalation: NodeJS.Timeout | undefined;

  const forwardSignal = (signal: NodeJS.Signals) => {
    interruption.abort();

    if (child?.pid !== undefined) {
      signaledIds.push(...signalProcessTree(child.pid, signal));
    }
  };

  let isInterruptedBySigint = false;

  const markInterrupted = () => {
    isInterruptedBySigint = true;
    interruption.abort();

    if (child?.pid === undefined) return;

    // Listed, not signaled, so cleanup is waited for even once the launcher
    // above it is gone.
    signaledIds.push(...listProcessTree(child.pid));
    escalation ??= setTimeout(
      forwardSignal,
      interruptGraceMilliseconds,
      'SIGTERM'
    );
  };
  signals.on('SIGINT', markInterrupted);

  for (const signal of FORWARDED_SIGNALS) signals.on(signal, forwardSignal);

  const stopWatching = watchLaunchers(launchers, () => {
    if (!isInterruptedBySigint) forwardSignal('SIGTERM');

    return true;
  });

  try {
    for (const step of steps) {
      child = startStep(step);
      const [code] = (await once(child, 'exit')) as [null | number];

      // A step that exits 0 after a signal still fails the run.
      if (code === 0 && interruption.signal.aborted) return 1;
      if (code !== 0) return code ?? 1;
    }

    return 0;
  } finally {
    stopWatching();
    clearTimeout(escalation);
    await waitForExit(signaledIds);
    signals.off('SIGINT', markInterrupted);

    for (const signal of FORWARDED_SIGNALS) signals.off(signal, forwardSignal);
  }
};

if (process.argv[1] === import.meta.filename) supervise(process.argv.slice(2));
