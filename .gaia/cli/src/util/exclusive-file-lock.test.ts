import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {spawn} from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {withExclusiveFileLock} from './exclusive-file-lock.js';

vi.mock('node:fs', {spy: true});

describe('withExclusiveFileLock', () => {
  let folder = '';
  let lockFile = '';

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'exclusive-lock-'));
    lockFile = path.join(folder, 'exclude.gaia-lock');
  });

  afterEach(() => {
    rmSync(folder, {force: true, recursive: true});
  });

  test('holds the lock for the section and releases it, a throw included', () => {
    expect(withExclusiveFileLock(lockFile, () => existsSync(lockFile))).toBe(
      true
    );
    expect(() =>
      withExclusiveFileLock(lockFile, () => {
        throw new Error('stopped');
      })
    ).toThrow('stopped');
    expect(readdirSync(folder)).toEqual([]);
  });

  test('waits for a live holder to release', () => {
    const released = path.join(folder, 'released');

    writeFileSync(lockFile, '');
    // Another process, since the wait blocks this one.
    spawn('bash', [
      '-c',
      'sleep 0.3; : >"$1"; rm -f "$2"',
      'holder',
      released,
      lockFile,
    ]);

    expect(withExclusiveFileLock(lockFile, () => existsSync(released))).toBe(
      true
    );
  });

  test('leaves the lock of a process that took it over', () => {
    withExclusiveFileLock(lockFile, () => {
      writeFileSync(lockFile, 'the next holder');
    });

    expect(readdirSync(folder)).toEqual(['exclude.gaia-lock']);
  });

  test('takes over a lock a killed process left', () => {
    const longAgo = new Date(Date.now() - 60_000);

    writeFileSync(lockFile, '');
    utimesSync(lockFile, longAgo, longAgo);

    expect(withExclusiveFileLock(lockFile, () => 'ran')).toBe('ran');
    expect(readdirSync(folder)).toEqual([]);
  });

  test('leaves a stale lock alone while another process takes it over', () => {
    const longAgo = new Date(Date.now() - 60_000);
    const released = path.join(folder, 'released');

    writeFileSync(lockFile, '');
    utimesSync(lockFile, longAgo, longAgo);
    writeFileSync(`${lockFile}.takeover`, '');
    spawn('bash', [
      '-c',
      'sleep 0.3; : >"$1"; rm -f "$2"',
      'holder',
      released,
      `${lockFile}.takeover`,
    ]);

    expect(withExclusiveFileLock(lockFile, () => existsSync(released))).toBe(
      true
    );
  });

  test('leaves the takeover of a process that took it over', () => {
    const longAgo = new Date(Date.now() - 60_000);
    const takeover = `${lockFile}.takeover`;

    writeFileSync(lockFile, '');
    utimesSync(lockFile, longAgo, longAgo);
    // Another process takes the takeover over as the stale lock is removed.
    vi.mocked(rmSync).mockImplementationOnce((file) => {
      unlinkSync(file);
      writeFileSync(takeover, 'the next one');
    });

    withExclusiveFileLock(lockFile, () => 'ran');

    expect(readFileSync(takeover, 'utf8')).toBe('the next one');
  });

  test('a takeover a killed process left does not block the next', () => {
    const longAgo = new Date(Date.now() - 60_000);

    for (const file of [lockFile, `${lockFile}.takeover`]) {
      writeFileSync(file, '');
      utimesSync(file, longAgo, longAgo);
    }

    expect(withExclusiveFileLock(lockFile, () => 'ran')).toBe('ran');
    expect(readdirSync(folder)).toEqual([]);
  });
});
