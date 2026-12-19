import {afterEach, beforeEach, expect, test} from 'vitest';
import {mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {realEffects} from '../audit/effects.js';
import {execGaiaGit} from '../util/git-env.js';
import {newMainCheckout} from '../util/main-checkout-fixture.js';
import {applyFixes} from './fix.js';
import type {FixRow} from './fix.js';

let root = '';

const FILES = {
  '.gaia/scripts/run.sh':
    '#!/usr/bin/env bash\n# Runs the thing.\n# Exits 1 on a failed lookup.\nset -u\nexit 2 # leaves at once\n',
  '.gaia/scripts/tests/run.bats': 'grep "the pinned sentence of the guide"\n',
  'CHANGELOG.md': 'The script exits 1 on a failed lookup, every time.\n',
  'wiki/guide.md':
    'The script exits 1 on a failed lookup, every time.\n\nthe pinned sentence of the guide\n\ntwice\n\ntwice\n',
  'wiki/other.md': 'Note: The script exits 1 on a failed lookup, every time.\n',
};

beforeEach(() => {
  root = newMainCheckout('truth-fix-');

  for (const [file, text] of Object.entries(FILES)) {
    mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
    writeFileSync(path.join(root, file), text);
  }

  execGaiaGit(['add', '-A'], root);
  execGaiaGit(['commit', '-q', '-m', 'files'], root);
});

afterEach(() => {
  rmSync(root, {force: true, recursive: true});
});

const apply = (over: Partial<FixRow>) => {
  const row: FixRow = {
    action: 'correct',
    id: 'T1',
    new: 'The script exits 2 on a failed lookup, every time.',
    old: 'The script exits 1 on a failed lookup, every time.',
    path: 'wiki/guide.md',
    pins: [],
    surface: 'doc',
    ...over,
  };

  return applyFixes(realEffects, root, [row])[0];
};
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');

test('a fix replaces its text and every copy of it but the changelog', () => {
  expect(apply({})).toMatchObject({
    copies: ['wiki/other.md'],
    status: 'applied',
  });
  expect(read('wiki/guide.md')).toContain('exits 2 on a failed lookup');
  expect(read('wiki/other.md')).toBe(
    'Note: The script exits 2 on a failed lookup, every time.\n'
  );
});

test.each([
  ['a deletion', {action: 'delete', new: ''}],
  ['short text', {new: 'exits 2', old: 'exits 1'}],
  [
    'text of several lines',
    {
      new: 'The script exits 2 on a failed lookup, every time.\n\nx',
      old: 'The script exits 1 on a failed lookup, every time.\n\nthe pinned',
    },
  ],
] as const)('a copy of %s is listed to fix by hand', (_name, over) => {
  const result = apply(over);

  expect(result?.status).toBe('by-hand');
  expect(result?.note).toContain('wiki/other.md');
  expect(read('wiki/other.md')).toBe(FILES['wiki/other.md']);
});

test('a copy in another kind of text is listed, not edited', () => {
  const script = `echo "${FILES['CHANGELOG.md'].trim()}"\n`;

  writeFileSync(path.join(root, '.gaia/scripts/say.sh'), script);
  execGaiaGit(['add', '-A'], root);

  const result = apply({});

  expect(result).toMatchObject({
    copies: ['wiki/other.md'],
    status: 'by-hand',
  });
  expect(result?.note).toContain('.gaia/scripts/say.sh');
  expect(read('.gaia/scripts/say.sh')).toBe(script);
  // Run again with the file itself fixed, the copy is still named.
  expect(apply({})?.note).toContain('.gaia/scripts/say.sh');
});

test('a deleted comment leaves no empty line', () => {
  expect(
    apply({
      action: 'delete',
      new: '',
      old: '# Exits 1 on a failed lookup.',
      path: '.gaia/scripts/run.sh',
      surface: 'comment',
    })?.status
  ).toBe('applied');
  expect(read('.gaia/scripts/run.sh')).toBe(
    '#!/usr/bin/env bash\n# Runs the thing.\nset -u\nexit 2 # leaves at once\n'
  );
});

test.each([
  ['text a test asserts', {old: 'the pinned sentence of the guide'}],
  ['text the confirm step found a test for', {pins: ['a.test.ts']}],
  ['text that occurs twice', {old: 'twice'}],
  ['text that is gone', {old: 'never there'}],
  [
    'text that is gone, its short new text standing elsewhere',
    {new: 'twice', old: 'never there'},
  ],
  [
    'a comment fix that takes code with it',
    {
      action: 'delete',
      new: '',
      old: 'set -u\nexit 2 # leaves at once',
      path: '.gaia/scripts/run.sh',
      surface: 'comment',
    },
  ],
] as const)('%s is left to be fixed by hand', (_name, over) => {
  const before = Object.keys(FILES).map((file) => read(file));

  expect(apply(over)?.status).toBe('by-hand');
  expect(Object.keys(FILES).map((file) => read(file))).toStrictEqual(before);
});

test('a fix already made is not made again', () => {
  apply({});

  expect(apply({})?.status).toBe('already');
});

test('a fix whose new text holds the old one is made once', () => {
  const over = {
    new: 'The script exits 1 on a failed lookup, every time it is run.',
    old: 'The script exits 1 on a failed lookup, every time',
  };

  apply(over);

  const once = read('wiki/guide.md');

  expect(apply(over)?.status).toBe('already');
  expect(read('wiki/guide.md')).toBe(once);
});

test('a copy that holds the old text twice leaves the whole fix to a person', () => {
  const twice = FILES['wiki/other.md'].repeat(2);

  writeFileSync(path.join(root, 'wiki/other.md'), twice);

  expect(apply({})).toMatchObject({
    note: 'wiki/other.md holds the old text 2 times',
    status: 'by-hand',
  });
  expect(read('wiki/guide.md')).toBe(FILES['wiki/guide.md']);
  expect(read('wiki/other.md')).toBe(twice);
});
