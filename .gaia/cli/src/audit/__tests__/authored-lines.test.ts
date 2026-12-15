import {describe, expect, test} from 'vitest';
import {authoredLines} from '../authored-lines.js';
import {PR_BODY_FILE} from '../state.js';
import {finding} from './comment-fixtures.js';
import {fail, fakeEffects, ok} from './fake-effects.js';

const BASE = 'b'.repeat(40);

// src/a.ts: lines 10-12 added, line 20 added alone, a pure deletion at 30.
// src/gone.ts: the diff cannot be read. src/same.ts: unchanged.
const DIFF_A = [
  'diff --git a/src/a.ts b/src/a.ts',
  '@@ -9,0 +10,3 @@',
  '+one',
  '+two',
  '+three',
  '@@ -18 +20 @@',
  '-old',
  '+new',
  '@@ -31,2 +30,0 @@',
  '-gone',
  '-gone',
  '',
].join('\n');

const isAuthored = authoredLines({
  base: BASE,
  effects: fakeEffects({
    onRun: ({args}) => {
      if (args.at(-1) === 'src/a.ts') return ok(DIFF_A);

      if (args.at(-1) === 'src/gone.ts') return fail('bad revision', 128);

      return ok('');
    },
  }),
  root: '/t',
});

describe('authoredLines', () => {
  test.each([
    ['the first line of an added hunk', {line: 10}, true],
    ['the last line of an added hunk', {line: 12}, true],
    ['a line just past an added hunk', {line: 13}, false],
    ['a one-line hunk with no count', {line: 20}, true],
    ['a line where the pull request only deleted', {line: 30}, false],
    ['no line, in a changed file', {line: undefined}, true],
    [
      'no line, in an unchanged file',
      {file: 'src/same.ts', line: undefined},
      false,
    ],
    ['a line in an unchanged file', {file: 'src/same.ts', line: 10}, false],
    ['a diff that cannot be read', {file: 'src/gone.ts', line: 3}, true],
    ['a sibling on an added line', {isSibling: true, line: 10}, false],
    ['a PR-body finding', {file: PR_BODY_FILE, line: undefined}, false],
  ] as const)('%s', (_name, overrides, expected) => {
    expect(isAuthored(finding({file: 'src/a.ts', ...overrides}))).toBe(
      expected
    );
  });
});
