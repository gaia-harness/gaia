/* eslint-disable no-bitwise -- POSIX file modes are bitfields; `& 0o777`
   is the standard idiom for masking off the permission bits. */
import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {atomicWriteFileSync} from './atomic-write.js';

describe('atomic-write', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'gaia-atomic-'));
  });

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true});
  });

  test('atomicWriteFileSync writes content to a new file', () => {
    const target = path.join(dir, 'out.txt');

    atomicWriteFileSync(target, 'hello');

    expect(readFileSync(target, 'utf8')).toBe('hello');
  });

  test('atomicWriteFileSync replaces an existing file', () => {
    const target = path.join(dir, 'out.txt');
    writeFileSync(target, 'old', 'utf8');

    atomicWriteFileSync(target, 'new');

    expect(readFileSync(target, 'utf8')).toBe('new');
  });

  test('atomicWriteFileSync leaves no temp files behind', () => {
    const target = path.join(dir, 'out.txt');

    atomicWriteFileSync(target, 'hello');

    expect(readdirSync(dir)).toEqual(['out.txt']);
  });

  test('atomicWriteFileSync applies the requested file mode', () => {
    const target = path.join(dir, 'secret.txt');

    atomicWriteFileSync(target, 'x', {mode: 0o600});

    expect(statSync(target).mode & 0o777).toBe(0o600);
  });

  test.each([0o755, 0o600, 0o666])(
    'atomicWriteFileSync keeps the mode %o a replaced file had',
    (mode) => {
      const target = path.join(dir, 'script.sh');
      writeFileSync(target, 'old', 'utf8');
      chmodSync(target, mode);

      atomicWriteFileSync(target, 'new');

      expect(statSync(target).mode & 0o777).toBe(mode);
    }
  );

  test('atomicWriteFileSync removes the temp file when rename fails', () => {
    // An existing directory at the target path makes renameSync fail after
    // the temp file has been created and written.
    const target = path.join(dir, 'blocked');
    mkdirSync(target);

    expect(() => atomicWriteFileSync(target, 'data')).toThrow(/EISDIR/);
    expect(readdirSync(dir)).toEqual(['blocked']);
  });
});
