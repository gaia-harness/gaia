import {spawn} from 'node:child_process';
import type {ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setImmediate} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {requireDevPorts} from '../dev-ports';
import {findRunInProgressMessage} from '../dev-ports-reuse';

// Runs `pnpm build-storybook`, `pnpm pw` and `pnpm pw-ui`, one at a time per
// checkout: `tsx storybook-run.ts <build|test> [arguments]`. A build deletes
// `storybook-static` first, which fails a run already serving it.

const [mode, ...extraArguments] = process.argv.slice(2);

if (mode !== 'build' && mode !== 'test') {
  throw new Error('Usage: tsx storybook-run.ts <build|test> [arguments]');
}

const packageDirectory = fileURLToPath(new URL('..', import.meta.url));
const lockFile = path.join(
  packageDirectory,
  'node_modules/.cache/gaia-storybook.lock'
);
const holderFile = `${lockFile}.pid`;
// The audit's final gate reads this as "refused, no test ran", not a failure.
const REFUSED_EXIT_CODE = 75;
const SQLITE_BUSY = 5;
// Without a wait, two runs that start together can each block the other's
// attempt, and both are refused.
const LOCK_WAIT_MILLISECONDS = 300;

/**
 * Takes the checkout's lock, or returns undefined when another run holds it.
 * SQLite takes it as an operating system file lock, which ends with the process
 * however that dies, so a killed run's lock never needs clearing.
 */
const acquireLock = (): DatabaseSync | undefined => {
  fs.mkdirSync(path.dirname(lockFile), {recursive: true});
  const lock = new DatabaseSync(lockFile, {timeout: LOCK_WAIT_MILLISECONDS});

  try {
    lock.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    if ((error as {errcode?: number}).errcode === SQLITE_BUSY) return undefined;

    throw error;
  }

  fs.writeFileSync(holderFile, String(process.pid));

  return lock;
};

const describeHeldLock = (): string => {
  let holder = '';

  try {
    holder = ` (PID ${fs.readFileSync(holderFile, 'utf8')})`;
  } catch {
    // The refusal goes out without a PID.
  }

  return `GAIA: a \`pnpm pw\`, \`pnpm pw-ui\` or \`pnpm build-storybook\` run is in progress in this tree${holder}, and a new build would delete the files it builds or serves. Wait for that run to end, then run this again.`;
};

/**
 * A run started without these scripts holds no lock, but its server shows. With
 * a malformed port file, or none in a linked worktree, there is no port to look
 * on, and a build uses none, so the build goes on.
 */
const findServingRun = async (): Promise<string | undefined> => {
  let ports;

  try {
    ports = requireDevPorts(packageDirectory);
  } catch {
    return undefined;
  }

  return findRunInProgressMessage({
    port: ports.storybookPort,
    treeRoot: ports.treeRoot,
  });
};

const planSteps = async (): Promise<string[][]> => {
  if (mode === 'build') {
    return [['storybook', 'build', '--test', ...extraArguments]];
  }

  // Loaded only here: it loads TypeScript, which would slow every build and
  // refusal.
  const {needsStorybookBuild} = await import('./storybook-selection');
  const testStep = ['playwright', 'test', ...extraArguments];

  if (needsStorybookBuild(packageDirectory, extraArguments)) {
    return [['storybook', 'build', '--test'], testStep];
  }

  // Without the old build, a Storybook test this missed fails instead of passing
  // on old code.
  fs.rmSync(path.join(packageDirectory, 'storybook-static'), {
    force: true,
    recursive: true,
  });

  return [testStep];
};

let child: ChildProcess | undefined;
let isInterrupted = false;

// The run outlives a signaled step, so the lock holds while that step cleans up.
// Playwright stops its servers only on a SIGINT, and a second one makes it quit
// without that. Ctrl-C reaches it by itself, so only the other signals, which it
// would not clean up after, are turned into one. When a closed terminal or a
// group kill sends one to the step as well, it can end before it cleans up.
process.on('SIGINT', () => {
  isInterrupted = true;
});

const stopStep = () => {
  isInterrupted = true;
  child?.kill('SIGINT');
};
process.on('SIGHUP', stopStep);
process.on('SIGTERM', stopStep);

const runSteps = async (): Promise<number> => {
  const steps = await planSteps();
  // Planning can block for seconds, and a signal sent meanwhile is only seen
  // after a turn of the event loop.
  await setImmediate();

  for (const [command, ...commandArguments] of steps) {
    if (isInterrupted) return 1;

    // Not through `pnpm`, which passes no signal on.
    child = spawn(
      path.join(packageDirectory, 'node_modules/.bin', command),
      commandArguments,
      {cwd: packageDirectory, stdio: 'inherit'}
    );
    const [code] = (await once(child, 'exit')) as [null | number];
    if (code !== 0) return code ?? 1;
  }

  // A step that exits 0 after a signal still fails the run.
  return isInterrupted ? 1 : 0;
};

const lock = acquireLock();
const refusal =
  lock === undefined ? describeHeldLock() : await findServingRun();

if (refusal === undefined) {
  process.exitCode = await runSteps();
} else {
  process.stderr.write(`${refusal}\n`);
  process.exitCode = REFUSED_EXIT_CODE;
}

lock?.close();
