import {describe, expect, test} from 'vitest';
import {homedir} from 'node:os';
import {fixOnce, HEAD_FILES} from './fix-once.js';
import {finding, newWorld} from './fix-world.js';

describe('a refused push', () => {
  test('parks naming what the push printed', async () => {
    const world = newWorld({headFiles: HEAD_FILES, pushExit: 1});
    const {run} = fixOnce(world, {
      changes: ['src/a.ts'],
      entries: [{changed_paths: ['src/a.ts'], disposition: 'fixed'}],
      target: finding(),
    });

    await expect(run).rejects.toThrow('could not push the fix commit: refused');
  });

  test("keeps the refusal's own lines when git's push lines follow them", async () => {
    const world = newWorld({
      headFiles: HEAD_FILES,
      pushExit: 1,
      pushOutput: [
        '  absent on merge base 0123abcd:',
        '    app/a.ts\texports\tunusedAfterFix',
        `FAIL  knip apps/web: ${'x'.repeat(250)}`,
        "error: failed to push some refs to 'github.com:o/r.git'",
        'To github.com:o/r.git',
      ].join('\n'),
    });
    const {run} = fixOnce(world, {
      changes: ['src/a.ts'],
      entries: [{changed_paths: ['src/a.ts'], disposition: 'fixed'}],
      target: finding(),
    });

    await expect(run).rejects.toThrow('unusedAfterFix');
    await expect(run).rejects.not.toThrow('failed to push some refs');
  });

  test("leaves the server's remote lines out of the park reason", async () => {
    const world = newWorld({
      headFiles: HEAD_FILES,
      pushExit: 1,
      pushOutput: [
        'remote: secret scanning refused https://internal.example/repo',
        'FAIL  knip apps/web',
      ].join('\n'),
    });
    const {run} = fixOnce(world, {
      changes: ['src/a.ts'],
      entries: [{changed_paths: ['src/a.ts'], disposition: 'fixed'}],
      target: finding(),
    });

    await expect(run).rejects.toThrow('FAIL  knip apps/web');
    await expect(run).rejects.not.toThrow('internal.example');
  });

  test('keeps the push output out of the park reason while the run holds a security finding', async () => {
    const world = newWorld({
      headFiles: HEAD_FILES,
      pushExit: 1,
      pushOutput: 'FAIL  knip apps/web: src/a.ts exports newName',
    });
    const target = finding({isSecurity: true});
    const {run} = fixOnce(world, {
      changes: ['src/a.ts'],
      entries: [{changed_paths: ['src/a.ts'], disposition: 'fixed'}],
      held: [target],
      target,
    });

    await expect(run).rejects.toThrow(/^could not push the fix commit$/);
  });

  test('writes the tree and the home folder relative in the park reason', async () => {
    const world = newWorld({
      headFiles: HEAD_FILES,
      pushExit: 1,
      pushOutput: [
        '/tree/apps/web/src/a.ts: unused export',
        `${homedir()}/.cache/pnpm: ERR_PNPM`,
      ].join('\n'),
    });
    const {run} = fixOnce(world, {
      changes: ['src/a.ts'],
      entries: [{changed_paths: ['src/a.ts'], disposition: 'fixed'}],
      target: finding(),
    });

    await expect(run).rejects.toThrow(
      /^could not push the fix commit: \.\/apps\/web\/src\/a\.ts: unused export\n~\/\.cache\/pnpm: ERR_PNPM$/
    );
  });

  test('keeps a refusal line that starts like git\'s "To" line', async () => {
    const world = newWorld({
      headFiles: HEAD_FILES,
      pushExit: 1,
      pushOutput: [
        'To fix this, remove the unused export',
        'To github.com:o/r.git',
      ].join('\n'),
    });
    const {run} = fixOnce(world, {
      changes: ['src/a.ts'],
      entries: [{changed_paths: ['src/a.ts'], disposition: 'fixed'}],
      target: finding(),
    });

    await expect(run).rejects.toThrow(
      /could not push the fix commit: To fix this, remove the unused export$/
    );
  });

  test("keeps stdout's last line apart from stderr's first", async () => {
    const world = newWorld({
      headFiles: HEAD_FILES,
      pushExit: 1,
      pushOutput: 'To github.com:o/r.git',
      pushStdout: 'FAIL  knip apps/web',
    });
    const {run} = fixOnce(world, {
      changes: ['src/a.ts'],
      entries: [{changed_paths: ['src/a.ts'], disposition: 'fixed'}],
      target: finding(),
    });

    await expect(run).rejects.toThrow(
      /^could not push the fix commit: FAIL {2}knip apps\/web$/
    );
  });

  test('says only that the push failed when git printed nothing else', async () => {
    const world = newWorld({
      headFiles: HEAD_FILES,
      pushExit: 1,
      pushOutput: [
        "error: failed to push some refs to 'github.com:o/r.git'",
        'To github.com:o/r.git',
      ].join('\n'),
    });
    const {run} = fixOnce(world, {
      changes: ['src/a.ts'],
      entries: [{changed_paths: ['src/a.ts'], disposition: 'fixed'}],
      target: finding(),
    });

    await expect(run).rejects.toThrow(/^could not push the fix commit$/);
  });

  test('starts the kept tail at a whole line', async () => {
    const world = newWorld({
      headFiles: HEAD_FILES,
      pushExit: 1,
      pushOutput: [`early ${'x'.repeat(700)}`, 'FAIL  knip apps/web'].join(
        '\n'
      ),
    });
    const {run} = fixOnce(world, {
      changes: ['src/a.ts'],
      entries: [{changed_paths: ['src/a.ts'], disposition: 'fixed'}],
      target: finding(),
    });

    await expect(run).rejects.toThrow(
      /^could not push the fix commit: FAIL {2}knip apps\/web$/
    );
  });
});
