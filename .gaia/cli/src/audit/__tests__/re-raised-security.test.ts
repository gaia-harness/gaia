/** When two findings cite one place, and whether that place is the pull request's own line, over real git. */
import {afterAll, beforeAll, expect, test} from 'vitest';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {authoredLines} from '../authored-lines.js';
import {realEffects} from '../effects.js';
import {dropRecordedReRaised} from '../preexisting-settle.js';
import {isSameLine} from '../re-raised-minors.js';
import {addFindings} from '../review.js';
import {withReopened} from '../run-repair.js';
import {sameDefectPrefix} from '../same-defect.js';
import type {Finding} from '../state.js';
import {fakeEffects} from './fake-effects.js';
import {finding, flowContext} from './fix-world.js';
import {git, write} from './gate-manifest-repo.js';

const FILES = [
  'own.ts',
  'src/own.ts',
  'a/own.ts',
  'src/packed.ts',
  'src/shown.ts',
];

let root = '';

// Two commits, tagged `first` and `second`: the second puts one line on top of
// each file, rewrites line four of `edited.ts` and renames `old.ts` to `new.ts`.
// Git shows no hunks for `packed.ts`, and an empty conversion of `shown.ts`.
// `unbroken.ts` ends without a line break.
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
    write(root, 'src/unbroken.ts', text.trimEnd());
    write(
      root,
      'src/edited.ts',
      tag === 'first' ? text : text.replace('four', 'FOUR')
    );
    write(root, tag === 'first' ? 'src/old.ts' : 'src/new.ts', text);
    if (tag === 'second') rmSync(path.join(root, 'src/old.ts'));
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', tag);
    git(root, 'tag', tag);
  }
});

afterAll(() => {
  rmSync(root, {force: true, recursive: true});
});

const realContext = () =>
  flowContext(
    fakeEffects(),
    async () => {
      throw new Error('no call');
    },
    {base: 'first', effects: realEffects, mainRoot: root, root}
  );

const at = (file: string): Partial<Finding> => ({file, trackedFile: file});

const FLAGGED = {
  ...at('src/own.ts'),
  isFlaggedSecurity: true,
  isSecurity: true,
};

const recordedFinding = (overrides: Partial<Finding> = {}): Finding =>
  finding({
    ...FLAGGED,
    line: 4,
    outcome: 'recorded',
    preexisting: {} as Finding['preexisting'],
    raisedAt: 'first',
    ...overrides,
  });

const raisedFinding = (overrides: Partial<Finding> = {}): Finding =>
  finding({
    ...FLAGGED,
    id: 'pr-review#1',
    line: 5,
    raisedAt: 'second',
    ...overrides,
  });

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
  ['a negative line', {line: -1}, {line: -1, raisedAt: 'first'}, true],
  ['a line past the end, as the recorded one', {line: 90}, {line: 91}, true],
  [
    'a line past the end of the same commit, as the recorded one',
    {line: 90},
    {line: 90, raisedAt: 'first'},
    true,
  ],
  ['the last line', {line: 6}, {line: 7}, false],
  ['the line just past the end', {line: 7}, {line: 8}, true],
  [
    'the last line of a file with no final line break',
    {...at('src/unbroken.ts'), line: 6},
    {...at('src/unbroken.ts'), line: 7},
    false,
  ],
  ['no problem, as the recorded one', {summary: ''}, {summary: ''}, true],
  [
    'a blank problem, as the recorded one',
    {summary: ' '},
    {summary: ' '},
    true,
  ],
  [
    'only the finding it repeats, as the recorded one',
    {summary: sameDefectPrefix('review#1')},
    {summary: sameDefectPrefix('review#1')},
    true,
  ],
  ['no file, as the recorded one', at(''), at(''), true],
  [
    'a line in no known commit, as the recorded one',
    {raisedAt: undefined},
    {line: 4, raisedAt: undefined},
    true,
  ],
  [
    'a line in an empty commit, as the recorded one',
    {raisedAt: ''},
    {line: 4, raisedAt: ''},
    true,
  ],
  [
    'the moved line, from a commit git cannot read',
    {raisedAt: 'gone'},
    {},
    true,
  ],
  [
    'the line, in the same commit git cannot read',
    {raisedAt: 'gone'},
    {line: 4, raisedAt: 'gone'},
    true,
  ],
  [
    'the place under another spelling of the path',
    {},
    {file: 'src/own.ts:5'},
    true,
  ],
  [
    'the place, recorded under that other spelling too',
    {file: 'src/own.ts:5'},
    {file: 'src/own.ts:5'},
    true,
  ],
  ['the place in the renamed file', at('src/old.ts'), at('src/new.ts'), true],
  [
    'the place in a file its commit no longer has',
    at('src/old.ts'),
    at('src/old.ts'),
    true,
  ],
  [
    'the line of a deleted file, in the same commit',
    {...at('src/old.ts'), raisedAt: 'second'},
    {...at('src/old.ts'), line: 4},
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
  [
    'the place of a line rewritten since',
    at('src/edited.ts'),
    at('src/edited.ts'),
    true,
  ],
  ['the place, the recorded one unlisted', {isUnlisted: true}, {}, true],
  ['the place, itself unlisted', {}, {isUnlisted: true}, true],
  [
    'a line, the recorded one in no known commit',
    {raisedAt: undefined},
    {line: 4},
    true,
  ],
  [
    'a line in no known commit, unlike the recorded one',
    {},
    {line: 4, raisedAt: undefined},
    true,
  ],
  [
    'the place, the recorded one matching no tracked file',
    {trackedFile: undefined},
    {},
    true,
  ],
  [
    'the place, itself matching no tracked file',
    {},
    {trackedFile: undefined},
    true,
  ],
  [
    'the place, both stating only a fix',
    {summary: 'Fix: check the path'},
    {summary: 'Fix: check the path'},
    false,
  ],
])('a new finding that cites %s', (_name, before, after, isKept) => {
  const context = realContext();
  const recorded = recordedFinding(before);
  const raised = raisedFinding(after);

  context.state.findings.push(recorded, raised);

  expect(dropRecordedReRaised(context, [raised])(raised)).toBe(isKept);
  expect(context.state.findings).toEqual(
    isKept ? [recorded, raised] : [recorded]
  );
});

// The second commit put a line above the first Minor's. Git reads a path it does
// not know, such as `src/own.ts:4`, as unchanged.
test.each<[string, Partial<Finding>, number, boolean]>([
  ['the line it moved to', at('src/own.ts'), 5, true],
  ['its old line number', at('src/own.ts'), 4, false],
  [
    'its old line number, spelled with a line',
    {file: 'src/own.ts:4', trackedFile: 'src/own.ts'},
    4,
    false,
  ],
  [
    'its old line number in a file no listing matched',
    {file: 'src/own.ts:4', trackedFile: undefined},
    4,
    false,
  ],
])('a Minor raised again at %s', (_name, cited, line, isSame) => {
  const minor = {...cited, severity: 'Minor'} as const;

  expect(
    isSameLine(
      realContext(),
      finding({...minor, line: 4, raisedAt: 'first'}),
      finding({...minor, line, raisedAt: 'second'})
    )
  ).toBe(isSame);
});

test.each<[string, string]>([
  ['plain text', 'src/own.ts'],
  ['a file git diffs as binary', 'src/packed.ts'],
  ['a file git converts to diff', 'src/shown.ts'],
])('only the line the pull request added in %s is its own', (_name, file) => {
  const isAuthored = authoredLines(realContext());

  expect(
    [1, 2].map((line) =>
      isAuthored(finding({...at(file), line, raisedAt: 'second'}))
    )
  ).toEqual([true, false]);
});

// A diff's `a/` is cut from a cited path when the rest is a tracked file too.
test.each<[string, string, boolean]>([
  ['own.ts', 'own.ts', false],
  ['a/own.ts', 'own.ts', true],
  ['own.ts', 'a/own.ts', true],
])(
  'a review citing %s, with one recorded in %s',
  (file, recordedFile, isKept) => {
    const context = realContext();
    const raise = (source: string, cited: string): Finding[] =>
      addFindings(context, source, [
        {
          file: cited,
          line: 4,
          security: true,
          severity: 'Major',
          summary: 'a defect',
        },
      ]);

    for (const recorded of raise('review', recordedFile)) {
      recorded.outcome = 'recorded';
      recorded.preexisting = {} as Finding['preexisting'];
    }

    const raised = raise('pr-review', file);

    expect(raised.filter(dropRecordedReRaised(context, raised))).toHaveLength(
      isKept ? 1 : 0
    );
  }
);

test('a later review raising a recorded finding again adds nothing', async () => {
  const context = realContext();
  const recorded = recordedFinding();
  const raised = raisedFinding();

  context.state.findings.push(recorded);

  const {found} = await withReopened(context, async () => {
    context.state.findings.push(raised);

    return [raised];
  });

  expect(found).toEqual([]);
  expect(context.state.findings).toEqual([recorded]);
});

test.each<[Finding['severity'], Finding['severity'], Finding['severity']]>([
  ['Major', 'Critical', 'Critical'],
  ['Critical', 'Major', 'Critical'],
])(
  'a recorded %s raised again as %s is recorded as %s',
  (severity, raisedSeverity, expected) => {
    const context = realContext();
    const recorded = recordedFinding({severity});
    const raised = raisedFinding({severity: raisedSeverity});

    context.state.findings.push(recorded, raised);
    dropRecordedReRaised(context, [raised]);

    expect(context.state.findings).toEqual([recorded]);
    expect(recorded.severity).toBe(expected);
  }
);
