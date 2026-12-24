import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {isProcessAlive} from './worker-server';

// One Storybook build or `pnpm pw` run per checkout: the build deletes
// `storybook-static` first, which fails a run already serving it. Each holder
// writes a file named by its PID and then looks for others, so two that start
// together cannot both pass, and a killed holder's file counts for nothing.

/** Hands the lock to the `pnpm build-storybook` a `pnpm pw` run starts. */
export const LOCK_HOLDER_VARIABLE = 'GAIA_STORYBOOK_LOCK_HOLDER';

/**
 * The `pnpm` commands each kind of run takes, in order. A run builds first:
 * `storybook-static` is gitignored, so a fresh checkout has none to serve.
 */
export const storybookSteps = (
  mode: 'build' | 'test',
  extraArguments: string[]
): string[][] =>
  mode === 'build' ?
    [['exec', 'storybook', 'build', '--test', ...extraArguments]]
  : [['build-storybook'], ['exec', 'playwright', 'test', ...extraArguments]];

const RETRY_COUNT = 5;
const RETRY_DELAY_MILLISECONDS = 100;

/** When a process started, as `ps` prints it; undefined when it cannot say. */
export const readStartTime = (pid: number): string | undefined => {
  try {
    return execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      // The text is compared between two runs, whose shells may differ.
      env: {...process.env, LC_ALL: 'C', TZ: 'UTC'},
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return undefined;
  }
};

// A killed holder's PID can pass to an unrelated process, which its recorded
// start time gives away. Anything unreadable counts as still held.
const isStillHolding = (entry: string, pid: number): boolean => {
  if (!isProcessAlive(pid)) return false;

  let recorded;

  try {
    recorded = fs.readFileSync(entry, 'utf8');
  } catch {
    return false;
  }

  const current = readStartTime(pid);

  return recorded === '' || current === undefined || recorded === current;
};

const findOtherHolders = (directory: string, pid: number): number[] =>
  fs
    .readdirSync(directory)
    .map(Number)
    .filter((other) => {
      if (!Number.isInteger(other) || other === pid) return false;
      const entry = path.join(directory, String(other));
      if (isStillHolding(entry, other)) return true;
      fs.rmSync(entry, {force: true});

      return false;
    });

/** What a refused run prints. */
export const describeHeldLock = (holderPid: number): string =>
  `GAIA: a \`pnpm pw\`, \`pnpm pw-ui\` or \`pnpm build-storybook\` run is in progress in this tree (PID ${holderPid}), and a new build would delete the files it serves. Wait for that run to end, then run this again. If no run is going, ask the user before stopping PID ${holderPid}.`;

export type StorybookLock =
  {holderPid: number; kind: 'held'} | {kind: 'acquired'; release: () => void};

export const acquireStorybookLock = async (
  directory: string,
  pid: number = process.pid
): Promise<StorybookLock> => {
  fs.mkdirSync(directory, {recursive: true});
  const entry = path.join(directory, String(pid));

  const release = () => {
    fs.rmSync(entry, {force: true});
  };
  fs.writeFileSync(entry, readStartTime(pid) ?? '');

  let others = findOtherHolders(directory, pid);

  // Of two that start together each sees the other. The lower PID waits for
  // the higher one to back out, so one of them still runs.
  for (
    let attempt = 0;
    attempt < RETRY_COUNT && others.length > 0 && others.every((o) => pid < o);
    attempt += 1
  ) {
    await sleep(RETRY_DELAY_MILLISECONDS);
    others = findOtherHolders(directory, pid);
  }

  if (others.length === 0) return {kind: 'acquired', release};

  release();

  return {holderPid: others[0], kind: 'held'};
};
