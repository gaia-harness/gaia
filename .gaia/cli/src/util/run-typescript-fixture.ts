import {execFileSync} from 'node:child_process';
import type {ExecFileSyncOptions} from 'node:child_process';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';

// tsx's loader under `node --import`, not the `tsx` command: the command
// listens on a socket under TMPDIR, and under a TMPDIR as deep as the audit's
// temp root on macOS that path passes the 104-character socket limit, so the
// spawn fails with `listen EINVAL`. The loader listens on none.
const TSX_LOADER = pathToFileURL(
  createRequire(import.meta.url).resolve('tsx')
).href;

/** The arguments that run a TypeScript `script` with `process.execPath`. */
export const typeScriptArguments = (
  script: string,
  args: readonly string[]
): string[] => ['--import', TSX_LOADER, script, ...args];

/**
 * A synchronous spawn blocks the vitest worker's event loop, so the test's
 * own timeout cannot fire while a hung child runs: every spawn carries this
 * bound, inside the timeout of the tests that run one.
 */
export const TYPESCRIPT_SPAWN_TIMEOUT = 20_000;

/** Runs a TypeScript `script` with `args` and returns its standard output. */
export const runTypeScript = (
  script: string,
  args: readonly string[],
  options: Omit<ExecFileSyncOptions, 'encoding'> = {}
): string =>
  execFileSync(process.execPath, typeScriptArguments(script, args), {
    timeout: TYPESCRIPT_SPAWN_TIMEOUT,
    ...options,
    encoding: 'utf8',
  });
