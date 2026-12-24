import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {isProcessAlive, readProcessStatFields} from './worker-server';

// One Storybook build or `pnpm pw` run per checkout: the build deletes
// `storybook-static` first, which fails a run already serving it. Each holder
// writes a file named by its PID and then looks for others, so two that start
// together cannot both pass, and a killed holder's file counts for nothing.

/** Hands the lock to the `pnpm build-storybook` a `pnpm pw` run starts. */
export const LOCK_HOLDER_VARIABLE = 'GAIA_STORYBOOK_LOCK_HOLDER';

const RETRY_COUNT = 5;
const RETRY_DELAY_MILLISECONDS = 100;

// The index of `starttime`, in clock ticks since boot, among the stat fields.
const START_TICKS_FIELD = 19;

/**
 * When a process started, in a form only meant to be compared; undefined when
 * it cannot say. Linux takes the start ticks: its `ps` derives a date from the
 * boot time, which moves when the clock is stepped, and slim images have no
 * usable `ps`.
 */
export const readStartTime = (pid: number): string | undefined => {
  try {
    if (process.platform === 'linux') {
      return readProcessStatFields(pid)[START_TICKS_FIELD];
    }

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

/**
 * A holder's file blocks while its process lives, unless the recorded and
 * current start times are both known and differ: a killed holder's PID can pass
 * to an unrelated process.
 */
export const isEntryHeld = ({
  currentStartTime,
  isAlive,
  recordedStartTime,
}: {
  currentStartTime: string | undefined;
  isAlive: boolean;
  recordedStartTime: string;
}): boolean =>
  isAlive &&
  (recordedStartTime === '' ||
    currentStartTime === undefined ||
    recordedStartTime === currentStartTime);

const isStillHolding = (entry: string, pid: number): boolean => {
  if (!isProcessAlive(pid)) return false;

  let recordedStartTime;

  try {
    recordedStartTime = fs.readFileSync(entry, 'utf8');
  } catch {
    return false;
  }

  const currentStartTime = readStartTime(pid);

  // The read also fails when the holder is reaped after the check above.
  if (currentStartTime === undefined && !isProcessAlive(pid)) return false;

  return isEntryHeld({
    currentStartTime,
    isAlive: true,
    recordedStartTime,
  });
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
export const describeHeldLock = (holderPid: number, entry: string): string =>
  `GAIA: a \`pnpm pw\`, \`pnpm pw-ui\` or \`pnpm build-storybook\` run is in progress in this tree (PID ${holderPid}), and a new build would delete the files it builds or serves. Wait for that run to end, then run this again. If PID ${holderPid} is not such a run, delete ${entry} and run this again.`;

export type StorybookLock =
  | {entry: string; holderPid: number; kind: 'held'}
  | {kind: 'acquired'; release: () => void};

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
    attempt < RETRY_COUNT &&
    others.length > 0 &&
    others.every((otherPid) => pid < otherPid);
    attempt += 1
  ) {
    await sleep(RETRY_DELAY_MILLISECONDS);
    others = findOtherHolders(directory, pid);
  }

  if (others.length === 0) return {kind: 'acquired', release};

  release();

  const [holderPid] = others;

  return {
    entry: path.join(directory, String(holderPid)),
    holderPid,
    kind: 'held',
  };
};
