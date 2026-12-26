import {afterEach, beforeEach, expect, test} from 'vitest';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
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

let root = '';
let scratch = '';

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'fix-reset-'));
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

const reset = (run: Effects['run']): void => {
  resetTree(contextWith(run), {isFileNamed: true, step: 'fix-1'});
};

const movedFiles = (): string[] =>
  readdirSync(path.join(scratch, 'audit/set-aside'), {
    encoding: 'utf8',
    recursive: true,
  }).map((file) => path.basename(file));

// Fails the move of `name` alone.
const failsToMove =
  (name: string): Effects['run'] =>
  (command, args, options) =>
    command === 'mv' && args[0]?.endsWith(name) ?
      {exitCode: 1, stderr: '', stdout: ''}
    : realEffects.run(command, args, options);

test('a file saved, or shown by an undone `.gitignore` edit, during the reset is moved too', () => {
  writeFileSync(path.join(root, '.gitignore'), 'hidden.txt\n');
  writeFileSync(path.join(root, 'hidden.txt'), 'hidden');

  reset((command, args, options) => {
    // An editor's save lands after the untracked files were listed.
    if (args.includes('--hard')) {
      writeFileSync(path.join(root, 'late.txt'), 'late');
    }

    return realEffects.run(command, args, options);
  });

  expect(git(root, 'status', '--porcelain')).toBe('');
  expect(movedFiles()).toEqual(
    expect.arrayContaining(['stray.txt', 'hidden.txt', 'late.txt'])
  );
});

test('a staged new file git cannot unstage stops the reset and is kept', () => {
  git(root, 'add', 'stray.txt');

  expect(() => {
    reset((command, args, options) =>
      args.includes('reset') && !args.includes('--hard') ?
        {exitCode: 128, stderr: 'index.lock exists', stdout: ''}
      : realEffects.run(command, args, options)
    );
  }).toThrow('could not unstage');
  expect(readFileSync(path.join(root, 'stray.txt'), 'utf8')).toBe('stray');
});

test('unreadable ignore rules stop the reset with nothing moved or reset', () => {
  writeFileSync(path.join(root, 'app/a.ts'), 'edited');

  expect(() => {
    reset((command, args, options) =>
      args.includes('check-ignore') ?
        {exitCode: 128, stderr: '', stdout: ''}
      : realEffects.run(command, args, options)
    );
  }).toThrow('could not read the ignore rules');
  expect(readFileSync(path.join(root, 'stray.txt'), 'utf8')).toBe('stray');
  expect(readFileSync(path.join(root, 'app/a.ts'), 'utf8')).toBe('edited');
});

test('a hard reset that fails stops the run', () => {
  expect(() => {
    reset((command, args, options) =>
      args.includes('--hard') ?
        {exitCode: 128, stderr: 'index.lock exists', stdout: ''}
      : realEffects.run(command, args, options)
    );
  }).toThrow('git could not reset the checkout');
});

test.each([
  [false, 'stray.txt could not be moved'],
  [true, 'an untracked file (recorded locally) could not be moved'],
])(
  'a stopped reset says why the fix ended, and names the file only without security work (%s)',
  (isSecurityWork, problem) => {
    const {session} = setup(scratch, {rootName: 'other'});

    session.context = contextWith(failsToMove('stray.txt'));
    session.securityPaths = isSecurityWork ? ['app/a.test.ts'] : [];

    const ending = resetAfterFix(
      session,
      new FixAbandoned('raw output', 'the fixer ran out of time')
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
