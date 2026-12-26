import {afterEach, beforeEach, expect, test} from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {Effects} from '../effects.js';
import {realEffects} from '../effects.js';
import {FixAbandoned} from '../fix-abandoned.js';
import {resetAfterFix, resetTree} from '../fix-reset.js';
import {didSecurityWork} from '../fix-session.js';
import type {FlowContext} from '../state.js';
import {fakeEffects} from './fake-effects.js';
import {flowContext, scriptedCalls} from './fix-world.js';
import {git, makeRepository, setup} from './gate-manifest-repo.js';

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

const contextWith = (
  run: Effects['run'],
  overrides: Partial<FlowContext> = {}
): FlowContext =>
  flowContext(fakeEffects(), scriptedCalls([]).call, {
    auditFolder: path.join(scratch, 'audit'),
    effects: {...realEffects, run},
    root,
    ...overrides,
  });

const reset = (run: Effects['run']): boolean =>
  resetTree(contextWith(run), {folder, isFileNamed: true, isFolderNamed: true});

// Fails the move of `name` alone.
const failsToMove =
  (name: string): Effects['run'] =>
  (command, args, options) =>
    command === 'mv' && args[0]?.endsWith(name) ?
      {exitCode: 1, stderr: '', stdout: ''}
    : realEffects.run(command, args, options);

test('a file saved again while the tree is being reset is kept beside its first copy', () => {
  const stray = path.join(root, 'stray.txt');

  reset((command, args, options) => {
    // An editor's save lands after the untracked files were listed.
    if (args.includes('--hard')) writeFileSync(stray, 'saved late');

    return realEffects.run(command, args, options);
  });

  expect(existsSync(stray)).toBe(false);
  expect(readFileSync(path.join(folder, 'stray.txt'), 'utf8')).toBe('stray');
  expect(readFileSync(path.join(folder, 'after-reset/stray.txt'), 'utf8')).toBe(
    'saved late'
  );
});

test('a file a `.gitignore` edit hid does not stay in the tree the edit is gone from', () => {
  writeFileSync(path.join(root, '.gitignore'), 'hidden.txt\n');
  writeFileSync(path.join(root, 'hidden.txt'), 'hidden');

  expect(reset(realEffects.run)).toBe(true);
  expect(git(root, 'status', '--porcelain')).toBe('');
  expect(
    readFileSync(path.join(folder, 'after-reset/hidden.txt'), 'utf8')
  ).toBe('hidden');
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

test('a stopped reset says where the files it had already moved are', () => {
  writeFileSync(path.join(root, 'zebra.txt'), 'stuck');

  expect(() => reset(failsToMove('zebra.txt'))).toThrow(
    /zebra\.txt could not be moved.*already moved are in left-files in the run's audit folder/
  );
});

test('the event log of a stopped reset lists as moved only what was moved', () => {
  writeFileSync(path.join(root, 'tea.txt'), 'stuck');
  writeFileSync(path.join(root, 'zebra.txt'), 'behind it');

  expect(() => reset(failsToMove('tea.txt'))).toThrow('tea.txt');
  expect(
    readFileSync(path.join(scratch, 'audit/events.jsonl'), 'utf8')
  ).toContain(
    '"files":["stray.txt"],"folder":' +
      `${JSON.stringify(folder)},"kind":"left-files",` +
      '"stillInCheckout":["tea.txt","zebra.txt"]'
  );
});

test('a hard reset that fails stops the run', () => {
  expect(() =>
    reset((command, args, options) =>
      args.includes('--hard') ?
        {exitCode: 128, stderr: 'index.lock exists', stdout: ''}
      : realEffects.run(command, args, options)
    )
  ).toThrow('git could not reset the checkout');
});

test.each([
  [false, 'stray.txt could not be moved'],
  [true, 'an untracked file (recorded locally) could not be moved'],
])(
  'a stopped reset says why the fix ended, and names the file only without security work (%s)',
  (isSecurityWork, problem) => {
    const ending = resetAfterFix(
      contextWith(failsToMove('stray.txt')),
      new FixAbandoned('raw output', 'the fixer ran out of time'),
      {folder, isSecurityWork}
    );

    expect((ending as Error).message).toContain(
      `a fix was abandoned (the fixer ran out of time); ${problem}`
    );
  }
);

test('a security behavior a later repair declares counts as security work', () => {
  const {session} = setup(scratch, {rootName: 'other'});

  // What the fixer's first result, which declared none, left set.
  session.hasSecurityWork = false;
  mkdirSync(path.dirname(session.resultFile), {recursive: true});
  writeFileSync(
    session.resultFile,
    JSON.stringify({
      security_behaviors: [
        {behavior: 'only the owner reads it', kind: 'access'},
      ],
    })
  );

  expect(didSecurityWork(session)).toBe(true);
});
