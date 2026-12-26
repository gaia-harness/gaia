import {afterEach, beforeEach, expect, test} from 'vitest';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {Effects} from '../effects.js';
import {realEffects} from '../effects.js';
import {resetTree} from '../fix-reset.js';
import {fakeEffects} from './fake-effects.js';
import {flowContext, scriptedCalls} from './fix-world.js';
import {git, makeRepository} from './gate-manifest-repo.js';

let folder = '';
let root = '';
let scratch = '';

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'fix-reset-'));
  folder = path.join(scratch, 'audit/left-files');
  root = makeRepository(scratch);
  writeFileSync(path.join(root, 'stray.txt'), 'stray');
});

afterEach(() => {
  rmSync(scratch, {force: true, recursive: true});
});

const reset = (run: Effects['run']): string | undefined =>
  resetTree(
    flowContext(fakeEffects(), scriptedCalls([]).call, {
      auditFolder: path.join(scratch, 'audit'),
      effects: {...realEffects, run},
      root,
    }),
    folder
  );

test('a file saved while the tree is being reset is not deleted', () => {
  const notes = path.join(root, 'notes.txt');

  reset((command, args, options) => {
    // An editor's save lands after the untracked files were listed.
    if (args.includes('--hard')) writeFileSync(notes, 'saved late');

    return realEffects.run(command, args, options);
  });

  expect(readFileSync(notes, 'utf8')).toBe('saved late');
  expect(existsSync(path.join(root, 'stray.txt'))).toBe(false);
  expect(readFileSync(path.join(folder, 'stray.txt'), 'utf8')).toBe('stray');
});

test('a staged new file git cannot unstage stops the reset and is kept', () => {
  git(root, 'add', 'stray.txt');

  expect(() =>
    reset((command, args, options) =>
      args.includes('reset') && !args.includes('--hard') ?
        {exitCode: 128, stderr: 'index.lock exists', stdout: ''}
      : realEffects.run(command, args, options)
    )
  ).toThrow('could not unstage');
  expect(readFileSync(path.join(root, 'stray.txt'), 'utf8')).toBe('stray');
});
