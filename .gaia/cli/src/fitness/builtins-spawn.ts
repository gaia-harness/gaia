import {spawn} from 'node:child_process';
import {accessSync, constants, statSync} from 'node:fs';
import path from 'node:path';

/**
 * Each stream is kept to 256 KiB: a doctor report or a validate result is a few
 * KiB, so the cap only bites on a runaway child, and it keeps the printed JSON
 * small enough for a model to read whole.
 */
export const MAX_CAPTURE_BYTES = 256 * 1024;

/**
 * Sixty seconds: `claude doctor` starts the CLI and probes the install, which
 * takes a few seconds on a cold machine; a minute leaves headroom without
 * letting a hung child stall the run. `GAIA_FITNESS_BUILTIN_TIMEOUT_MS`
 * overrides it.
 */
const DEFAULT_TIMEOUT_MS = 60_000;

export const TIMEOUT_ENV = 'GAIA_FITNESS_BUILTIN_TIMEOUT_MS';

export const TRUNCATION_MARKER = '\n[output truncated]';

/** The only variables a child sees; nothing else from the parent env. */
const ENV_ALLOWLIST = ['HOME', 'LANG', 'LC_ALL', 'PATH', 'TERM'] as const;

export type Spawned =
  | {
      exitCode: number;
      kind: 'exited';
      stderr: string;
      stdout: string;
    }
  | {kind: 'failed'; message: string}
  | {kind: 'timeout'};

export const timeoutMilliseconds = (environment: NodeJS.ProcessEnv): number => {
  const raw = environment[TIMEOUT_ENV];
  const parsed = raw === undefined ? Number.NaN : Number(raw);

  return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_TIMEOUT_MS;
};

/** A PATH walk: no shell, the first executable regular file named `claude`. */
export const findOnPath = (
  name: string,
  searchPath: string | undefined
): string | undefined => {
  for (const directory of (searchPath ?? '').split(path.delimiter)) {
    if (directory !== '') {
      const candidate = path.join(directory, name);

      try {
        if (statSync(candidate).isFile()) {
          accessSync(candidate, constants.X_OK);

          return candidate;
        }
      } catch {
        // not here; keep walking
      }
    }
  }

  return undefined;
};

const scrubbedEnvironment = (
  environment: NodeJS.ProcessEnv
): NodeJS.ProcessEnv => {
  const scrubbed: NodeJS.ProcessEnv = {};

  for (const key of ENV_ALLOWLIST) {
    const value = environment[key];

    if (value !== undefined) scrubbed[key] = value;
  }

  return scrubbed;
};

type Capture = {chunks: Buffer[]; size: number; truncated: boolean};

const append = (capture: Capture, chunk: Buffer): void => {
  const room = MAX_CAPTURE_BYTES - capture.size;

  if (room <= 0) {
    capture.truncated = true;

    return;
  }

  if (chunk.length > room) {
    capture.chunks.push(chunk.subarray(0, room));
    capture.size += room;
    capture.truncated = true;

    return;
  }

  capture.chunks.push(chunk);
  capture.size += chunk.length;
};

const captured = (capture: Capture): string =>
  `${Buffer.concat(capture.chunks).toString('utf8')}${
    capture.truncated ? TRUNCATION_MARKER : ''
  }`;

const killTree = (pid: number | undefined): void => {
  if (pid === undefined) return;

  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already gone
    }
  }
};

/** Runs `executable args` in `root`: argv array, no shell, scrubbed env, capped output, bounded time. */
export const spawnBounded = async ({
  args,
  environment,
  executable,
  root,
  timeoutMs,
}: {
  args: readonly string[];
  environment: NodeJS.ProcessEnv;
  executable: string;
  root: string;
  timeoutMs: number;
}): Promise<Spawned> =>
  new Promise((resolve) => {
    const stdout: Capture = {chunks: [], size: 0, truncated: false};
    const stderr: Capture = {chunks: [], size: 0, truncated: false};
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const settle = (result: Spawned): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve(result);
    };

    const child = spawn(executable, [...args], {
      cwd: root,
      detached: true,
      env: scrubbedEnvironment(environment),
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    timer = setTimeout(() => {
      killTree(child.pid);
      settle({kind: 'timeout'});
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      append(stdout, chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      append(stderr, chunk);
    });
    child.on('error', (error: Error) => {
      settle({kind: 'failed', message: error.message});
    });
    child.on('close', (code: null | number) => {
      settle({
        exitCode: code ?? 1,
        kind: 'exited',
        stderr: captured(stderr),
        stdout: captured(stdout),
      });
    });
  });
