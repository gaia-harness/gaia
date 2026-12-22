/**
 * Atomic file writes: serialize to a uniquely-named temporary file in the
 * target's own directory, fsync it so the bytes are durable, then rename
 * over the target. POSIX `rename` is atomic on the same filesystem; the
 * fsync is what makes the result crash-safe; without it a crash right
 * after the rename can leave the target pointing at unflushed (empty or
 * partial) data.
 */
import {randomBytes} from 'node:crypto';
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  openSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';

// A crypto-random suffix keeps concurrent writers, same process or
// different processes, from colliding on the temp file name, and is
// portable across platforms.
const temporaryPath = (filePath: string): string =>
  `${filePath}.tmp.${randomBytes(8).toString('hex')}`;

const setModeWhereAllowed = (fd: number, mode: number): void => {
  try {
    fchmodSync(fd, mode);
  } catch {
    // Some mounts refuse chmod. The mode the file was created with stands,
    // which the umask can only have made tighter.
  }
};

const writeDurably = (
  file: string,
  data: Buffer | string,
  {keptMode, mode}: {keptMode: number | undefined; mode: number}
): void => {
  const fd = openSync(file, 'w', keptMode ?? mode);

  try {
    // Set on the open file: the umask cuts a mode passed to `openSync`.
    if (keptMode !== undefined) setModeWhereAllowed(fd, keptMode);

    writeFileSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
};

/** Writes `filePath` whole. Without a `mode`, a replaced file keeps its own where chmod is allowed, and a new one gets 0o644. */
export const atomicWriteFileSync = (
  filePath: string,
  data: Buffer | string,
  options?: {mode?: number}
): void => {
  const tmp = temporaryPath(filePath);
  const replaced =
    options?.mode === undefined ?
      statSync(filePath, {throwIfNoEntry: false})
    : undefined;

  try {
    writeDurably(tmp, data, {
      keptMode: replaced && replaced.mode % 0o1000,
      mode: options?.mode ?? 0o644,
    });
    renameSync(tmp, filePath);
  } catch (error) {
    // Failed writes must not leave temp files beside the target.
    try {
      unlinkSync(tmp);
    } catch {
      // best-effort cleanup
    }

    throw error;
  }
};
