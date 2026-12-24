import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {requireDevPorts} from '../dev-ports';
import {findRunInProgressMessage} from '../dev-ports-reuse';
import {acquireStorybookLock, LOCK_HOLDER_VARIABLE} from './storybook-lock';
import {
  findRefusal,
  readLaunchers,
  runSteps,
  startSupervisedStep,
  storybookSteps,
} from './storybook-steps';

// Runs `pnpm build-storybook`, `pnpm pw` and `pnpm pw-ui` under the checkout's
// Storybook lock: `tsx storybook-run.ts <build|test> [arguments]`.

const [mode, ...extraArguments] = process.argv.slice(2);

if (mode !== 'build' && mode !== 'test') {
  throw new Error('Usage: tsx storybook-run.ts <build|test> [arguments]');
}

const packageDirectory = fileURLToPath(new URL('..', import.meta.url));
// The audit's final gate reads this as "refused, no test ran", not a failure.
const REFUSED_EXIT_CODE = 75;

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

const lockDirectory = fileURLToPath(
  new URL('../node_modules/.cache/gaia-storybook-lock', import.meta.url)
);
// The variable counts only while its holder's file is in this checkout's lock.
const inheritedHolder = process.env[LOCK_HOLDER_VARIABLE];
const isInherited =
  inheritedHolder !== undefined &&
  fs.existsSync(path.join(lockDirectory, inheritedHolder));
const holder = isInherited ? inheritedHolder : String(process.pid);

// A killed `pnpm` above this process ends the run; one already dead starts none.
const launchers = readLaunchers();

if (launchers === undefined) {
  throw new Error('The pnpm that started this run is gone, so it stops.');
}

const lock =
  isInherited ? undefined : await acquireStorybookLock(lockDirectory);

try {
  const refusal = await findRefusal({findServingRun, lock, mode});

  if (refusal === undefined) {
    process.exitCode = await runSteps({
      launchers,
      startStep: (step) =>
        startSupervisedStep(['pnpm', ...step], {
          cwd: packageDirectory,
          env: {...process.env, [LOCK_HOLDER_VARIABLE]: holder},
        }),
      steps: storybookSteps(mode, extraArguments),
    });
  } else {
    process.stderr.write(`${refusal}\n`);
    process.exitCode = REFUSED_EXIT_CODE;
  }
} finally {
  if (lock?.kind === 'acquired') lock.release();
}
