import {describe, expect, test} from 'vitest';
import {authoredLines} from '../authored-lines.js';
import {emptyAuditState, PR_BODY_FILE} from '../state.js';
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
      if (args.includes('rev-parse')) return ok(`${'h'.repeat(40)}\n`);

      if (args.at(-1) === ':(literal)src/a.ts') return ok(DIFF_A);

      if (args.at(-1) === ':(literal)src/gone.ts') {
        return fail('bad revision', 128);
      }

      return ok('');
    },
  }),
  root: '/t',
  state: emptyAuditState(),
});

describe('authoredLines', () => {
  test.each([
    ['the first line of an added hunk', {line: 10}, true],
    ['the last line of an added hunk', {line: 12}, true],
    ['a line just past an added hunk', {line: 13}, false],
    ['a one-line hunk with no count', {line: 20}, true],
    ['a line where the pull request only deleted', {line: 30}, false],
    ['no line, in a changed file', {line: undefined}, true],
    ['line 0, in a changed file', {line: 0}, true],
    [
      'no line, in an unchanged file',
      {file: 'src/same.ts', line: undefined},
      false,
    ],
    ['a line in an unchanged file', {file: 'src/same.ts', line: 10}, false],
    ['a diff that cannot be read', {file: 'src/gone.ts', line: 3}, true],
    ['a sibling on an added line', {isSibling: true, line: 10}, false],
    ['a PR-body finding', {file: PR_BODY_FILE, line: undefined}, false],
    ['a finding that names no file', {file: '', line: undefined}, true],
    [
      'a final-gate repair, which names no file',
      {file: '', line: undefined, source: 'final-gate'},
      false,
    ],
  ] as const)('%s', (_name, overrides, expected) => {
    expect(isAuthored(finding({file: 'src/a.ts', ...overrides}))).toBe(
      expected
    );
  });

  test('a finding with no raise head reads the current head, not the first one cached', () => {
    let head = 'first';
    // src/a.ts reads as unchanged once the head moves.
    const isAuthoredNow = authoredLines({
      base: BASE,
      effects: fakeEffects({
        onRun: ({args}) => {
          if (args.includes('rev-parse')) return ok(`${head}\n`);

          return ok(args.some((arg) => arg.endsWith('...first')) ? DIFF_A : '');
        },
      }),
      root: '/t',
      state: emptyAuditState(),
    });
    const carried = finding({file: 'src/a.ts', line: 10});

    expect(isAuthoredNow(carried)).toBe(true);
    head = 'moved';
    expect(isAuthoredNow(carried)).toBe(false);
  });

  test('a carried finding reads the head its earlier run reviewed, not HEAD', () => {
    const ancestor = 'a'.repeat(40);
    const state = emptyAuditState();

    state.tier = {
      ancestor,
      isSpecialistSeed: false,
      paths: ['src/a.ts'],
      priorFindings: [
        {file: 'src/a.ts', id: 'review#4', severity: 'Minor', summary: 'x'},
      ],
      reason: 'delta',
      tier: 'delta',
    };
    // Line 10 was added by the head the earlier run reviewed; HEAD has since
    // shifted it, so the diff at HEAD adds nothing there.
    const isAuthoredCarried = authoredLines({
      base: BASE,
      effects: fakeEffects({
        onRun: ({args}) => {
          if (args.includes('rev-parse')) return ok(`${'h'.repeat(40)}\n`);

          return ok(args.includes(`${BASE}...${ancestor}`) ? DIFF_A : '');
        },
      }),
      root: '/t',
      state,
    });

    expect(
      isAuthoredCarried(finding({file: 'src/a.ts', id: 'review#4', line: 10}))
    ).toBe(true);
  });

  test('a carried finding an earlier run deferred is authored where the ancestor adds no line', () => {
    const ancestor = 'a'.repeat(40);
    const state = emptyAuditState();

    state.tier = {
      ancestor,
      isSpecialistSeed: false,
      paths: ['src/a.ts'],
      priorFindings: [
        {
          file: 'src/a.ts',
          id: 'fix-review-1#1',
          outcome: 'deferred',
          severity: 'Minor',
          summary: 'x',
        },
      ],
      reason: 'delta',
      tier: 'delta',
    };
    // Line 40 counts in a head after that run's fix commit, which added it;
    // the ancestor's diff does not add it.
    const isAuthoredCarried = authoredLines({
      base: BASE,
      effects: fakeEffects({
        onRun: ({args}) => {
          if (args.includes('rev-parse')) return ok(`${'h'.repeat(40)}\n`);

          return ok(args.includes(`${BASE}...${ancestor}`) ? DIFF_A : '');
        },
      }),
      root: '/t',
      state,
    });

    expect(
      isAuthoredCarried(
        finding({file: 'src/a.ts', id: 'fix-review-1#1', line: 40})
      )
    ).toBe(true);
  });

  test('a glob character in the file name matches no other file', () => {
    const pathspecs: string[] = [];
    const isAuthoredGlob = authoredLines({
      base: BASE,
      effects: fakeEffects({
        onRun: ({args}) => {
          if (args.includes('rev-parse')) return ok(`${'h'.repeat(40)}\n`);

          pathspecs.push(args.at(-1) ?? '');

          return ok('');
        },
      }),
      root: '/t',
      state: emptyAuditState(),
    });

    isAuthoredGlob(finding({file: 'src/*.ts', line: 10}));
    expect(pathspecs).toEqual([':(literal)src/*.ts']);
  });
});
