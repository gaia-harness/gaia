import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {requireDevPorts} from '../dev-ports';
import {findRunInProgressMessage} from '../dev-ports-reuse';
import {
  acquireStorybookLock,
  describeHeldLock,
  LOCK_HOLDER_VARIABLE,
  storybookSteps,
} from './storybook-lock';

// Runs `pnpm build-storybook`, `pnpm pw` and `pnpm pw-ui` under the checkout's
// Storybook lock: `tsx storybook-run.ts <build|test> [arguments]`.

const [mode, ...extraArguments] = process.argv.slice(2);

if (mode !== 'build' && mode !== 'test') {
  throw new Error('Usage: tsx storybook-run.ts <build|test> [arguments]');
}

const packageDirectory = fileURLToPath(new URL('..', import.meta.url));

/**
 * A run started without these scripts holds no lock, but its server shows. A
 * linked worktree with no port file has no port to look on, and building there
 * uses none, so the build goes on.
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

const lockDirectory = fileURLToPath(
  new URL('../node_modules/.cache/gaia-storybook-lock', import.meta.url)
);
// The variable counts only while its holder's file is in this checkout's lock.
const inheritedHolder = process.env[LOCK_HOLDER_VARIABLE];
const isInherited =
  inheritedHolder !== undefined &&
  fs.existsSync(path.join(lockDirectory, inheritedHolder));
const holder = isInherited ? inheritedHolder : String(process.pid);

// A signal to the process group reaches the child too. Outliving it lets the
// child clean up before the lock is released, and no further step starts.
let interrupted = false;

const markInterrupted = () => {
  interrupted = true;
};

for (const signal of ['SIGHUP', 'SIGINT', 'SIGTERM'] as const) {
  process.on(signal, markInterrupted);
}

const run = async (command: string[]): Promise<number> => {
  const child = spawn('pnpm', command, {
    cwd: packageDirectory,
    env: {...process.env, [LOCK_HOLDER_VARIABLE]: holder},
    stdio: 'inherit',
  });
  const [code] = (await once(child, 'exit')) as [null | number];

  return code ?? 1;
};

const main = async (): Promise<number> => {
  for (const step of storybookSteps(mode, extraArguments)) {
    const code = await run(step);

    if (code !== 0 || interrupted) return code || 1;
  }

  return 0;
};

const lock =
  isInherited ? undefined : await acquireStorybookLock(lockDirectory);

const refusal =
  lock?.kind === 'held' ? describeHeldLock(lock.holderPid)
  : mode === 'build' ? await findServingRun()
  : undefined;

try {
  if (refusal === undefined) {
    process.exitCode = await main();
  } else {
    process.stderr.write(`${refusal}\n`);
    process.exitCode = 1;
  }
} finally {
  if (lock?.kind === 'acquired') lock.release();
}
