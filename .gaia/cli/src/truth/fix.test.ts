import {afterEach, beforeEach, expect, test} from 'vitest';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {realEffects} from '../audit/effects.js';
import {execGaiaGit} from '../util/git-env.js';
import {newMainCheckout} from '../util/main-checkout-fixture.js';
import {readFixes, recordFixes} from './fix-store.js';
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

test('an edited script stays executable', () => {
  const script = path.join(root, '.gaia/scripts/run.sh');

  chmodSync(script, 0o755);

  expect(
    apply({
      new: '# Exits 2 on a failed lookup.',
      old: '# Exits 1 on a failed lookup.',
      path: '.gaia/scripts/run.sh',
      surface: 'comment',
    })
  ).toMatchObject({status: 'applied'});
  expect(statSync(script).mode % 0o1000).toBe(0o755);
});

const SEVERAL_LINES = {
  new: 'The script exits 2 on a failed lookup, every time.\n\nx',
  old: 'The script exits 1 on a failed lookup, every time.\n\nthe pinned',
};

test.each([
  [
    'a deletion',
    'copies to fix by hand: wiki/other.md:1 (not edited by the script)',
    {action: 'delete', new: ''},
  ],
  [
    'short text',
    'places to check: wiki/other.md:1',
    {new: 'exits 2', old: 'exits 1'},
  ],
  ['one line of several', 'places to check: wiki/other.md:1', SEVERAL_LINES],
] as const)('a copy of %s is named, not edited', (_name, note, over) => {
  expect(apply(over)).toMatchObject({copies: [], note, status: 'by-hand'});
  expect(read('wiki/other.md')).toBe(FILES['wiki/other.md']);
});

test('a copy of every line of the text is one to fix, not one to check', () => {
  writeFileSync(
    path.join(root, 'wiki/other.md'),
    `Note:\n${FILES['wiki/guide.md']}`
  );

  expect(apply(SEVERAL_LINES)?.note).toBe(
    'copies to fix by hand: wiki/other.md:2 (not edited by the script)'
  );
});

test('a line the fix keeps is not looked for in other files', () => {
  const kept = 'This long line of the guide is true and is in two files.';

  for (const file of ['wiki/guide.md', 'wiki/other.md'] as const) {
    writeFileSync(path.join(root, file), `${kept}\nIt exits 1.\n`);
  }

  writeFileSync(path.join(root, 'wiki/other.md'), `${kept}\n`);

  expect(
    apply({new: `${kept}\nIt exits 2.`, old: `${kept}\nIt exits 1.`})
  ).toMatchObject({status: 'applied'});
  // A fix that only adds a line changes none that could be looked for.
  expect(
    apply({
      new: `${kept}\nIt waits.\nIt exits 2.`,
      old: `${kept}\nIt exits 2.`,
    })
  ).toMatchObject({status: 'applied'});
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
    note: 'wiki/other.md holds the old text 2 times; copies to fix by hand: wiki/other.md:1, wiki/other.md:2',
    status: 'by-hand',
  });
  expect(read('wiki/guide.md')).toBe(FILES['wiki/guide.md']);
  expect(read('wiki/other.md')).toBe(twice);
});

test.each([
  ['a test asserts the text', {pins: ['a.test.ts']}],
  ['the text is gone from its own file', {path: 'wiki/third.md'}],
])(
  'a fix left whole to a person names the copies nobody edited: %s',
  (_name, over) => {
    const {note, ...result} = apply(over) ?? {};

    expect(result).toMatchObject({copies: [], status: 'by-hand'});
    expect(note).toContain('copies to fix by hand: ');
    expect(note).toContain('wiki/other.md:1');
    expect(read('wiki/other.md')).toBe(FILES['wiki/other.md']);
  }
);

test('a copy wrapped at other columns is named as a place to check', () => {
  writeFileSync(
    path.join(root, '.gaia/scripts/say.sh'),
    '#!/usr/bin/env bash\n# The script exits 1 on a failed\n# lookup, every time.\n'
  );
  execGaiaGit(['add', '-A'], root);

  expect(apply({})).toMatchObject({
    note: 'places to check: .gaia/scripts/say.sh:2',
    status: 'by-hand',
  });
});

test('a copy in the unreleased changelog is named and never edited', () => {
  const sentence = FILES['CHANGELOG.md'];
  const changelog = `## [Unreleased]\n\n${sentence}\n## [1.0.0]\n\n${sentence}`;

  writeFileSync(path.join(root, 'CHANGELOG.md'), changelog);

  expect(apply({})?.note).toBe(
    'copies to fix by hand: CHANGELOG.md:3 (not edited by the script)'
  );
  expect(read('CHANGELOG.md')).toBe(changelog);
});

test('a search git cannot run stops the fix before any edit', () => {
  const broken = {
    ...realEffects,
    run: () => ({exitCode: 128, stderr: 'bad index', stdout: ''}),
  };
  const row: FixRow = {
    action: 'correct',
    id: 'T1',
    new: 'The script exits 2 on a failed lookup, every time.',
    old: FILES['CHANGELOG.md'].trim(),
    path: 'wiki/guide.md',
    pins: [],
    surface: 'doc',
  };

  expect(() => applyFixes(broken, root, [row])).toThrow('bad index');
  expect(read('wiki/guide.md')).toBe(FILES['wiki/guide.md']);
});

test('a record another session writes first is kept', () => {
  const effects = {
    ...realEffects,
    // The other session writes while this one waits for the lock.
    exclusively: <Result>(_lockFile: string, section: () => Result): Result => {
      writeFileSync(path.join(root, 'fixes.json'), '{"T9":{"isDone":true}}');

      return section();
    },
  };

  recordFixes(effects, root, {T1: {isDone: true}});

  expect(Object.keys(readFixes(realEffects, root))).toStrictEqual(['T9', 'T1']);
});

test('text its own file holds twice is named by line', () => {
  expect(apply({old: 'twice'})?.note).toContain('2 times, at lines 5, 7');
});
