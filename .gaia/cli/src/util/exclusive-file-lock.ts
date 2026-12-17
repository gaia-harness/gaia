/**
 * A lock file one process at a time holds around a short synchronous section.
 * Node has no portable lock the kernel drops with its process, so a killed
 * holder's file stays behind and is taken over once it is too old to be live.
 */
import {randomBytes} from 'node:crypto';
import {
  closeSync,
  linkSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';

// A section is a few file reads and writes, so one this old has no live holder.
const STALE_MS = 10_000;
const POLL_MS = 25;
const TIMEOUT_MS = 60_000;

const isCode = (error: unknown, code: string): boolean =>
  error instanceof Error && 'code' in error && error.code === code;

const take = (lockFile: string): boolean => {
  try {
    closeSync(openSync(lockFile, 'wx'));

    return true;
  } catch (error) {
    if (isCode(error, 'EEXIST')) return false;

    throw error;
  }
};

const removeStale = (lockFile: string): void => {
  const seen = statSync(lockFile, {throwIfNoEntry: false});

  if (seen === undefined || Date.now() - seen.mtimeMs < STALE_MS) return;

  const aside = `${lockFile}.${randomBytes(8).toString('hex')}`;

  try {
    renameSync(lockFile, aside);
  } catch (error) {
    if (isCode(error, 'ENOENT')) return;

    throw error;
  }

  // Another process may have taken the stale lock over since the read above:
  // the file moved aside is then its live lock, and goes back.
  if (statSync(aside).mtimeMs !== seen.mtimeMs) {
    try {
      linkSync(aside, lockFile);
    } catch (error) {
      if (!isCode(error, 'EEXIST')) throw error;
    }
  }

  rmSync(aside, {force: true});
};

/** Runs `section` while this process alone holds `lockFile`, whose folder must exist. */
export const withExclusiveFileLock = <Result>(
  lockFile: string,
  section: () => Result
): Result => {
  const deadline = Date.now() + TIMEOUT_MS;

  while (!take(lockFile)) {
    if (Date.now() > deadline) {
      throw new Error(`could not take the lock ${lockFile}`);
    }

    removeStale(lockFile);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, POLL_MS);
  }

  try {
    return section();
  } finally {
    rmSync(lockFile, {force: true});
  }
};
