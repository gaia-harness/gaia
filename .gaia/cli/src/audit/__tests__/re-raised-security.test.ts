/** When a security finding raised again is the one already recorded as on the merge base, over real git. */
import {afterAll, beforeAll, expect, test} from 'vitest';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {realEffects} from '../effects.js';
import {dropRecordedReRaised} from '../preexisting-settle.js';
import type {Finding} from '../state.js';
import {fakeEffects} from './fake-effects.js';
import {finding, flowContext} from './fix-world.js';
import {git, write} from './gate-manifest-repo.js';

const FILES = ['src/own.ts', 'a/own.ts', 'src/packed.ts', 'src/shown.ts'];

let root = '';

// Two commits, tagged `first` and `second`: the second puts one line on top of
// each file. Git shows no hunks for `packed.ts`, and an empty conversion of
// `shown.ts`.
beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), 're-raised-security-'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'commit.gpgsign', 'false');
  git(root, 'config', 'diff.blank.textconv', 'true');
  write(root, '.gitattributes', 'packed.ts -diff\nshown.ts diff=blank\n');

  const lines = ['one', 'two', 'three', 'four', 'five', 'six', ''];

  for (const [tag, text] of [
    ['first', lines.join('\n')],
    ['second', ['zero', ...lines].join('\n')],
  ] as const) {
    for (const file of FILES) write(root, file, text);
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', tag);
    git(root, 'tag', tag);
  }
});

afterAll(() => {
  rmSync(root, {force: true, recursive: true});
});

const at = (file: string): Partial<Finding> => ({file, trackedFile: file});

// Dropped only when both cite one file and one line proven to be the same
// place, and state one problem. Whatever cannot be compared is kept: a finding
// too many is acceptable, a lost one is not.
test.each<[string, Partial<Finding>, Partial<Finding>, boolean]>([
  ['the line the recorded one moved to', {}, {}, false],
  ['its line in the same commit', {}, {line: 4, raisedAt: 'first'}, false],
  ['its old line number, now another line', {}, {line: 4}, true],
  ['another line of the same commit', {}, {raisedAt: 'first'}, true],
  ['the place in another file', {}, at('a/own.ts'), true],
  ['another problem at the place', {}, {summary: 'another defect'}, true],
  ['no line, as the recorded one', {line: undefined}, {line: undefined}, true],
  ['no line, unlike the recorded one', {}, {line: undefined}, true],
  ['a line the recorded one does not', {line: undefined}, {}, true],
  [
    'line 0, as the recorded one',
    {line: 0},
    {line: 0, raisedAt: 'first'},
    true,
  ],
  ['no problem, as the recorded one', {summary: ''}, {summary: ''}, true],
  [
    'a line in no known commit, as the recorded one',
    {raisedAt: undefined},
    {line: 4, raisedAt: undefined},
    true,
  ],
  [
    'the moved line, from a commit git cannot read',
    {raisedAt: 'gone'},
    {},
    true,
  ],
  [
    'an old line number in a file no listing matched',
    {file: 'a/own.ts', trackedFile: undefined},
    {file: 'a/own.ts', line: 4, trackedFile: undefined},
    true,
  ],
  [
    'the moved line of a file git diffs as binary',
    at('src/packed.ts'),
    at('src/packed.ts'),
    false,
  ],
  [
    'an old line number in a file git diffs as binary',
    at('src/packed.ts'),
    {...at('src/packed.ts'), line: 4},
    true,
  ],
  [
    'an old line number in a file git converts to diff',
    at('src/shown.ts'),
    {...at('src/shown.ts'), line: 4},
    true,
  ],
])('a new finding that cites %s', (_name, before, after, isKept) => {
  const context = flowContext(
    fakeEffects(),
    async () => {
      throw new Error('no call');
    },
    {effects: realEffects, root}
  );
  const flagged = {
    ...at('src/own.ts'),
    isFlaggedSecurity: true,
    isSecurity: true,
  };
  const recorded = finding({
    ...flagged,
    line: 4,
    outcome: 'recorded',
    preexisting: {} as Finding['preexisting'],
    raisedAt: 'first',
    ...before,
  });
  const raised = finding({
    ...flagged,
    id: 'pr-review#1',
    line: 5,
    raisedAt: 'second',
    ...after,
  });

  context.state.findings.push(recorded, raised);

  expect(dropRecordedReRaised(context, [raised])(raised)).toBe(isKept);
  expect(context.state.findings).toEqual(
    isKept ? [recorded, raised] : [recorded]
  );
});
