/** Finding the thread a finding already has, across fixes and runs, and the file that holds them. */
import {expect, test} from 'vitest';
import type {FindingThread} from '../finding-threads-store.js';
import {
  matchThreads,
  readThreads,
  threadsFile,
  writeThreads,
} from '../finding-threads-store.js';
import {statedProblem} from '../run-security.js';
import type {Finding} from '../state.js';
import {finding} from './comment-fixtures.js';
import {fail, fakeEffects, ok} from './fake-effects.js';

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const OTHER_WORDS = 'A wholly different problem.';

const thread = (overrides: Partial<FindingThread> = {}): FindingThread => ({
  file: 'src/own.ts',
  isResolved: false,
  isSecurity: false,
  key: 'k1',
  line: 5,
  problem: statedProblem('The total skips the last row.'),
  raisedAt: OLD,
  reviewId: 1,
  said: 'found',
  shownProblem: statedProblem('The total skips the last row.'),
  ...overrides,
});

const raised = (overrides: Partial<Finding> = {}): Finding =>
  finding({
    file: 'src/own.ts',
    id: 'review#9',
    line: 7,
    raisedAt: NEW,
    summary: 'The total skips the last row.',
    trackedFile: 'src/own.ts',
    ...overrides,
  });

// Between the two commits, two lines were added above line 5 and line 9 was
// rewritten.
const context = {
  effects: fakeEffects({
    onRun: ({args}) =>
      args.includes('--unified=0') ?
        ok('@@ -2,0 +3,2 @@\n@@ -9 +11 @@\n')
      : undefined,
  }),
  root: '/tree',
};

test.each<[string, Partial<FindingThread>, Partial<Finding>, boolean]>([
  ['the same words on the moved line', {}, {}, true],
  ['the same words on another line', {}, {line: 40}, true],
  ['the same words and no line', {}, {line: undefined}, true],
  ['other words on the moved line', {}, {summary: OTHER_WORDS}, true],
  [
    'other words on the old line number, now another line',
    {},
    {line: 5, summary: OTHER_WORDS},
    false,
  ],
  [
    'other words on a line a fix rewrote',
    {line: 9},
    {line: 11, summary: OTHER_WORDS},
    false,
  ],
  [
    'the same words and no tracked file, as a record gives it',
    {file: 'a/own.ts'},
    {file: 'a/own.ts', trackedFile: undefined},
    true,
  ],
  [
    'the same words in a file of the same name outside the folder',
    {file: 'a/own.ts'},
    {file: 'own.ts', trackedFile: undefined},
    false,
  ],
  ['the same words in another file', {}, {trackedFile: 'src/b.ts'}, false],
  [
    'neither its words nor its line',
    {},
    {line: 40, summary: OTHER_WORDS},
    false,
  ],
])('a finding with %s', (_name, kept, found, isMatched) => {
  const entry = thread(kept);
  const again = raised(found);
  const matched = matchThreads(context, {
    findings: [again],
    known: new Map(),
    threads: [entry],
  });

  expect(matched.get(again)).toBe(isMatched ? entry : undefined);
});

test('a thread stands for one finding: the known one, then the closest', () => {
  const byLine = raised({summary: OTHER_WORDS});
  const byWords = raised({line: 40});
  const exact = raised();
  const first = thread();
  const other = thread({key: 'k2', line: 30});

  expect([
    ...matchThreads(context, {
      findings: [byLine, exact, byWords],
      known: new Map([[byWords, first]]),
      threads: [first],
    }),
  ]).toEqual([[byWords, first]]);

  const matched = matchThreads(context, {
    findings: [byLine, byWords, exact],
    known: new Map(),
    threads: [first, other],
  });

  expect(matched.get(exact)).toBe(first);
  expect(matched.get(byWords)).toBe(other);
  expect(matched.has(byLine)).toBe(false);
});

test('a thread whose finding left the run is free for the raise that replaced it', () => {
  const replacement = raised();
  const entry = thread();

  expect(
    matchThreads(context, {
      findings: [replacement],
      known: new Map([[raised(), entry]]),
      threads: [entry],
    }).get(replacement)
  ).toBe(entry);
});

test.each<[string, Partial<Finding>]>([
  ['in the same words', {line: 40}],
  ['on its line', {summary: OTHER_WORDS}],
])(
  'a settled finding raised again %s hands its thread to the new one',
  (_name, found) => {
    const fixed = raised({outcome: 'fixed'});
    const again = raised({...found, outcome: 'open'});
    const entry = thread();

    // The open finding comes last, whichever order the run holds them in.
    expect([
      ...matchThreads(context, {
        findings: [again, fixed],
        known: new Map([[fixed, entry]]),
        threads: [entry],
      }),
    ]).toEqual([
      [fixed, entry],
      [again, entry],
    ]);
  }
);

test('an open finding raised again shares its thread only on its line', () => {
  const held = raised({outcome: 'open'});
  const again = raised({outcome: 'open'});
  const elsewhere = raised({line: 40, outcome: 'open'});
  const entry = thread();

  expect([
    ...matchThreads(context, {
      findings: [held, elsewhere, again],
      known: new Map([[held, entry]]),
      threads: [entry],
    }),
  ]).toEqual([
    [held, entry],
    [again, entry],
  ]);
});

test('a save keeps the threads another run added, less the ones it dropped', () => {
  const store = {effects: fakeEffects(), mainRoot: '/main', pr: 12};
  const own = thread();
  const theirs = thread({key: 'k2'});
  const lost = thread({key: 'k3', reviewId: undefined});

  writeThreads(store, [theirs, lost]);
  writeThreads(store, [own], new Set(['k3']));

  expect(readThreads(store)).toEqual([own, theirs]);
});

test('a save writes only what its run changed over another run’s thread', () => {
  const store = {effects: fakeEffects(), mainRoot: '/main', pr: 12};

  writeThreads(store, [thread()]);

  const own = readThreads(store) ?? [];
  const theirs = readThreads(store) ?? [];
  const answered = {isResolved: true, isSecurity: true, said: 'fixed'} as const;

  Object.assign(theirs[0] ?? {}, answered);
  writeThreads(store, theirs);
  Object.assign(own[0] ?? {}, {line: 9});
  writeThreads(store, own);

  expect(readThreads(store)).toEqual([thread({...answered, line: 9})]);
  expect(own).toEqual([thread({...answered, line: 9})]);
});

test.each<[string, Partial<FindingThread>]>([
  ['moved its line', {line: 9}],
  ['changed nothing', {}],
  ['said something else on it', {said: 'left'}],
])(
  'a save by a run that %s keeps another run’s security mark and answer',
  (_name, changed) => {
    const store = {effects: fakeEffects(), mainRoot: '/main', pr: 12};

    writeThreads(store, [thread()]);

    const own = readThreads(store) ?? [];
    const theirs = readThreads(store) ?? [];
    const answered = {
      isResolved: true,
      isSecurity: true,
      said: 'fixed',
    } as const;
    const merged = thread({...answered, ...changed});

    Object.assign(theirs[0] ?? {}, answered);
    writeThreads(store, theirs);
    Object.assign(own[0] ?? {}, changed);
    writeThreads(store, own);

    expect(readThreads(store)).toEqual([merged]);
    expect(own).toEqual([merged]);

    // The mark outlasts that run's next save too.
    writeThreads(store, own);

    expect(readThreads(store)).toEqual([merged]);
  }
);

test.each<[string, Partial<FindingThread>, Partial<Finding>, boolean]>([
  ['on its line', {}, {summary: OTHER_WORDS}, true],
  ['in the same words', {}, {line: 40}, true],
  [
    'on its line, the thread not known to be on GitHub',
    {reviewId: undefined},
    {summary: OTHER_WORDS},
    false,
  ],
  [
    'in the same words, the thread not known to be on GitHub',
    {reviewId: undefined},
    {},
    true,
  ],
])(
  'a settled repeat of a fixed finding %s takes its thread or none',
  (_name, kept, found, isShared) => {
    const fixed = raised({outcome: 'fixed'});
    const again = raised({...found, outcome: 'refuted'});
    const entry = thread({isResolved: true, ...kept});

    expect(
      matchThreads(context, {
        findings: [fixed, again],
        known: new Map([[fixed, entry]]),
        threads: [entry],
      }).get(again)
    ).toBe(isShared ? entry : undefined);
  }
);

test.each<[string, string, boolean]>([
  ['the finding’s file', 'src/moved.ts', true],
  ['another file', 'src/b.ts', false],
])(
  'a thread whose file was renamed to %s follows its words',
  (_name, renamed, isMatched) => {
    const renaming = {
      effects: fakeEffects({
        onRun: ({args}) =>
          args.includes('--name-status') ?
            ok(`R100\0src/own.ts\0${renamed}\0`)
          : undefined,
      }),
      root: '/tree',
    };
    const entry = thread();
    const again = raised({file: 'src/moved.ts', trackedFile: 'src/moved.ts'});

    expect(
      matchThreads(renaming, {
        findings: [again],
        known: new Map(),
        threads: [entry],
      }).get(again)
    ).toBe(isMatched ? entry : undefined);
    expect(entry.file).toBe(isMatched ? 'src/moved.ts' : 'src/own.ts');
  }
);

test('the file gives back what was written, none when absent, undefined when unreadable', () => {
  const disk = {isThere: false};
  const effects = fakeEffects({
    onRun: ({command}) =>
      command === 'test' && disk.isThere ? fail('') : undefined,
  });
  const store = {effects, mainRoot: '/main', pr: 12};

  expect(readThreads(store)).toEqual([]);

  writeThreads(store, [thread()]);

  expect(readThreads(store)).toEqual([thread()]);
  expect(readThreads({...store, pr: 13})).toEqual([]);

  effects.files.set(threadsFile(store), '{"schema": 1');

  expect(readThreads(store)).toBeUndefined();

  // There, but it cannot be opened.
  effects.files.clear();
  disk.isThere = true;

  expect(readThreads(store)).toBeUndefined();
});
