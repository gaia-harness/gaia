import {spawn, spawnSync} from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {DEV_PORT_OVERRIDE_ENV, isPortTaken} from '../dev-ports';

/**
 * The one address a worker server binds, and the origin of its readiness
 * probe, `baseURL` and `SITE_URL`. Left to `localhost`, Vite can bind only
 * `::1` while Node's fetch connects to `127.0.0.1` and is refused.
 */
export const WORKER_SERVER_HOST = '127.0.0.1';

/** The start lock's file name inside the Playwright output folder. */
export const START_LOCK_FILE_NAME = 'worker-server-start.lock';

/** How long a started worker server has to answer its first request. */
export const SERVER_READY_TIMEOUT_MILLISECONDS = 60_000;

// Starts run one at a time, so the last worker of a full set waits for every
// start ahead of it. A real start takes a fraction of its ready timeout, so
// four ready timeouts cover a full set of workers, while a run stuck behind a
// hung holder still fails.
export const START_LOCK_TIMEOUT_MILLISECONDS =
  4 * SERVER_READY_TIMEOUT_MILLISECONDS;

// The lock check is a local file read, so waiters poll it often: every
// handoff between serialized starts waits up to one interval. The readiness
// probe is an HTTP request to a server still booting, so it polls slower.
const LOCK_POLL_INTERVAL_MILLISECONDS = 50;
const READY_POLL_INTERVAL_MILLISECONDS = 250;

/**
 * The fields of Linux's `/proc/<pid>/stat` after the command name: the state
 * letter first, then the parent's PID. The name can itself hold spaces and
 * parentheses, so the last ')' ends it.
 */
export const readProcessStatFields = (processId: number): string[] => {
  const stat = fs.readFileSync(`/proc/${processId}/stat`, 'utf8');

  return stat
    .slice(stat.lastIndexOf(')') + 1)
    .trim()
    .split(' ');
};

// The process state letter; systems other than Linux have no /proc, so ask `ps`.
const readProcessState = (processId: number): string => {
  if (process.platform === 'linux') return readProcessStatFields(processId)[0];

  return spawnSync('/bin/ps', ['-o', 'stat=', '-p', String(processId)], {
    encoding: 'utf8',
  }).stdout.trim();
};

// A signal probe: false only when no process has the ID.
const isProcessPresent = (processId: number): boolean => {
  try {
    process.kill(processId, 0);

    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
};

/**
 * Whether a process is running. One owned by another user counts as alive;
 * one that exited but is not yet reaped (a zombie) counts as dead.
 */
export const isProcessAlive = (processId: number): boolean => {
  if (!isProcessPresent(processId)) return false;

  // A signal probe still finds a zombie, and nothing reaps one whose parent
  // never waits (a container whose PID 1 is node).
  try {
    const state = readProcessState(processId);

    if (state !== '') return !state.startsWith('Z');
  } catch {
    // Falls through to the second probe.
  }

  // The read fails, or `ps` prints nothing, when the process is reaped after the
  // first probe. A process still present counts as alive: a live holder taken
  // for dead would let two starts run at once.
  return isProcessPresent(processId);
};

// A holder that died mid-start never removes its lock, so a lock whose
// recorded process is gone is taken over. An unreadable lock was released
// between the failed create and this read.
const isHolderAlive = (lockFile: string): boolean => {
  let holderProcessId: number;

  try {
    holderProcessId = Number(fs.readFileSync(lockFile, 'utf8'));
  } catch {
    return true;
  }

  return isProcessAlive(holderProcessId);
};

/**
 * Takes a lock shared by every worker process: resolves once this process
 * holds it, with a release that is safe to call more than once.
 */
export const acquireStartLock = async (
  lockFile: string,
  timeoutMilliseconds = Number.POSITIVE_INFINITY
): Promise<() => void> => {
  const deadline = Date.now() + timeoutMilliseconds;

  for (;;) {
    try {
      fs.writeFileSync(lockFile, String(process.pid), {flag: 'wx'});

      let isHeld = true;

      return () => {
        if (isHeld) fs.rmSync(lockFile, {force: true});
        isHeld = false;
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }

    if (!isHolderAlive(lockFile)) fs.rmSync(lockFile, {force: true});

    if (Date.now() > deadline) {
      throw new Error(
        `Timed out waiting for the lock ${lockFile}; delete it if no Playwright run is active.`
      );
    }

    await delay(LOCK_POLL_INTERVAL_MILLISECONDS);
  }
};

const askOperatingSystemForPort = async (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = net.createServer();

    probe.once('error', reject);
    probe.listen({exclusive: true, host: '0.0.0.0', port: 0}, () => {
      const {port} = probe.address() as net.AddressInfo;

      probe.close(() => resolve(port));
    });
  });

// Asks the OS for a port, then confirms no listener holds it on any address
// the dev server's own start-up check probes: a loopback-only server (Vite's
// default) coexists with a wildcard bind on macOS, so a wildcard bind alone
// would accept a port another worker's server already answers on.
export const findFreePort = async (): Promise<number> => {
  for (;;) {
    const port = await askOperatingSystemForPort();

    if (!(await isPortTaken(port))) return port;
  }
};

const waitForServer = async (origin: string): Promise<void> => {
  const deadline = Date.now() + SERVER_READY_TIMEOUT_MILLISECONDS;

  while (Date.now() < deadline) {
    try {
      const response = await fetch(origin, {
        signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
      });

      // Any answer means the server is up; the rendered page is not needed.
      await response.body?.cancel();

      return;
    } catch {
      await delay(READY_POLL_INTERVAL_MILLISECONDS);
    }
  }

  throw new Error(`The worker server at ${origin} did not answer in time.`);
};

// Runs the server command under a supervisor that leads its own process group,
// so a stop reaches the dev server behind `pnpm`, and stops that group once its
// stdin closes. The owner holds the only write end of that pipe, and the kernel
// closes it however the owner ends (a clean exit, a signal, a SIGKILL), which
// no exit or signal handler in the owner can cover. The child's exit code or
// signal passes through, so a server that dies on start still reports its own;
// a signal that does not end the supervisor itself (one Node ignores or
// handles) becomes the shell's 128 plus the signal number, never a clean exit.
const SUPERVISOR = `
const {spawn} = require('node:child_process');
const {constants} = require('node:os');
const [executable, ...commandArguments] = process.argv.slice(1);
const stopGroup = () => {
  try {
    process.kill(-process.pid, 'SIGTERM');
  } catch {}
};
process.stdin.on('end', stopGroup);
process.stdin.on('error', stopGroup);
process.stdin.resume();
const child = spawn(executable, commandArguments, {stdio: ['ignore', 'inherit', 'inherit']});
child.once('error', (error) => {
  console.error(String(error));
  process.exit(127);
});
child.once('exit', (code, signal) => {
  if (signal === null) process.exit(code ?? 1);
  process.kill(process.pid, signal);
  process.exit(128 + (constants.signals[signal] ?? 0));
});
`;

const stopProcessGroup = (processId: number | undefined): void => {
  if (processId === undefined) return;

  // The group, so the dev server behind `pnpm` stops with it.
  try {
    process.kill(-processId, 'SIGTERM');
  } catch {
    // Already gone.
  }
};

/** A started worker server: its origin and its stop. */
export type WorkerServer = {
  baseURL: string;
  stop: () => void;
};

/**
 * Starts one worker's dev server on a free port with MSW and its seed surface
 * on (`MSW_ENABLED`, `MSW_SEED`), so the process holds this worker's own MSW
 * store, and resolves once it answers.
 *
 * Starts are serialized across worker processes: each `react-router dev`
 * regenerates route types into the package's shared `.react-router/types`
 * folder (delete, then write) as it starts, and two starting together delete
 * each other's files and exit. Typegen begins in Vite's config phase, before
 * the server listens, so holding the lock until the server answers covers it.
 *
 * The server's output is appended to `<logName>-<parallelIndex>-server.log`
 * in the output folder. `logName` (default `worker`) keeps a second server in
 * the same worker on its own log; appending keeps the log of a failed start,
 * since a restarted worker keeps its index.
 */
export const startWorkerServer = async ({
  command = ['pnpm', 'dev'],
  logName = 'worker',
  outputDirectory,
  packageDirectory,
  parallelIndex,
}: {
  command?: string[];
  logName?: string;
  outputDirectory: string;
  packageDirectory: string;
  parallelIndex: number;
}): Promise<WorkerServer> => {
  const logFile = path.join(
    outputDirectory,
    `${logName}-${parallelIndex}-server.log`
  );

  fs.mkdirSync(outputDirectory, {recursive: true});

  const logFileDescriptor = fs.openSync(logFile, 'a');
  const releaseStartLock = await acquireStartLock(
    path.join(outputDirectory, START_LOCK_FILE_NAME),
    START_LOCK_TIMEOUT_MILLISECONDS
  );
  let serverProcessId: number | undefined;

  const stop = () => {
    releaseStartLock();
    stopProcessGroup(serverProcessId);
  };

  try {
    const port = await findFreePort();
    const baseURL = `http://${WORKER_SERVER_HOST}:${port}`;
    const server = spawn(
      process.execPath,
      ['-e', SUPERVISOR, '--', ...command, '--host', WORKER_SERVER_HOST],
      {
        cwd: packageDirectory,
        detached: true,
        env: {
          ...process.env,
          [DEV_PORT_OVERRIDE_ENV]: String(port),
          MSW_ENABLED: 'true',
          MSW_SEED: 'true',
          SITE_URL: baseURL,
        },
        stdio: ['pipe', logFileDescriptor, logFileDescriptor],
      }
    );

    // Neither the server nor the pipe to it keeps the owner's event loop
    // alive: an owner that never calls `stop` still exits, and its exit is
    // what stops the server.
    server.unref();
    (server.stdin as net.Socket).unref();
    serverProcessId = server.pid;

    const serverStopped = new Promise<never>((_, reject) => {
      server.once('error', reject);
      server.once('exit', (code, signal) => {
        reject(
          new Error(
            `The worker server exited before it answered (code ${code}, signal ${signal}); its output is in ${logFile}.`
          )
        );
      });
    });

    // The exit that `stop` causes rejects too, with no one waiting on it.
    serverStopped.catch(() => undefined);

    await Promise.race([waitForServer(baseURL), serverStopped]);
    releaseStartLock();

    return {baseURL, stop};
  } catch (error) {
    stop();

    throw error;
  } finally {
    // The child holds its own copy of the descriptor.
    fs.closeSync(logFileDescriptor);
  }
};
