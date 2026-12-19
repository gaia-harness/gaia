/** Which old and new rows the next ledger holds, case by case. */
import {expect, test} from 'vitest';
import {nextRows} from './ledger-rows.js';
import type {SettledRow} from './ledger-rows.js';
import {toLedgerRow} from './ledger.js';
import type {LedgerRow} from './ledger.js';
import type {Tree} from './tree.js';

const EXIT = 'It exits 1 on a miss';
const RETRY = 'It waits 5 seconds';
const LINE = `${EXIT}, with 3 tries. ${RETRY}.`;
const OLD = [LINE, 'Another line.'];

const treeOf = (lines: readonly string[]): Tree => ({
  files: () => ['a.md'],
  lines: () => [...lines],
  root: '/tree',
  search: () => [],
});

const rowAt = (
  lines: readonly string[],
  claim: string,
  {
    quote = EXIT,
    verdict = 'true',
  }: {quote?: string; verdict?: LedgerRow['verdict']} = {}
): LedgerRow =>
  toLedgerRow(treeOf(lines), {
    claim: {
      claim,
      id: 'T1',
      kind: 'behavior',
      line: Math.max(1, lines.findIndex((line) => line.includes(quote)) + 1),
      path: 'a.md',
      quote,
      stratum: 'concepts',
      surface: 'doc',
    },
    costUsd: 0,
    evidence: {citations: [], searches: []},
    judges: ['judge'],
    sha: 'old',
    verdict,
  });

type Case = {
  found: Found[];
  kept: string[];
  name: string;
  now?: string[];
  old?: [name: string, quote: string][];
};

type Found = {
  isGone?: boolean;
  isJudged: boolean;
  isRechecked?: boolean;
  name: string;
  quote?: string;
};

const A: [string, string] = ['A', EXIT];
const B: [string, string] = ['B', EXIT];
const OTHER: [string, string] = ['other', RETRY];
const CHANGED = [LINE.replace('3 tries', '4 tries'), 'Another line.'];
const MOVED = ['New first line.', ...OLD];

// Old rows are true. A judged claim comes back false, and one not judged unsure.
const CASES: Case[] = [
  {found: [], kept: ['A true'], name: 'not read again'},
  {
    found: [{isJudged: false, name: 'A reworded'}],
    kept: ['A true'],
    name: 'read again in other words, not judged',
  },
  {
    found: [{isJudged: true, name: 'A reworded'}],
    kept: ['A reworded false'],
    name: 'read again in other words and judged',
  },
  {
    found: [{isJudged: true, name: 'A', quote: 'exits 1 on a miss, with'}],
    kept: ['A false'],
    name: 'judged on a quote of other words of the sentence',
  },
  {
    found: [{isJudged: true, name: 'A reworded', quote: 'with 3 tries'}],
    kept: ['A reworded false'],
    name: 'judged on a quote apart from the old one in its sentence',
  },
  {
    found: [{isJudged: false, name: 'A reworded'}],
    kept: ['A unsure'],
    name: 'read again, not judged, on a changed line',
    now: CHANGED,
  },
  {
    found: [{isJudged: true, name: 'A'}],
    kept: ['other true', 'A false'],
    name: 'judged beside another sentence on its line',
    old: [A, OTHER],
  },
  {
    found: [
      {isJudged: true, isRechecked: true, name: 'A'},
      {isJudged: false, isRechecked: true, name: 'other', quote: RETRY},
    ],
    kept: ['other true', 'A false'],
    name: 'an old row judged again, the other on its line not reached',
    old: [A, OTHER],
  },
  {
    found: [{isJudged: true, isRechecked: true, name: 'A'}],
    kept: ['B true', 'A false'],
    name: 'two claims of one sentence, one judged again and one skipped',
    old: [A, B],
  },
  {
    found: [
      {isJudged: true, name: 'A reworded'},
      {isJudged: false, name: 'B reworded'},
    ],
    kept: ['A reworded false', 'B reworded unsure'],
    name: 'two claims of one sentence, both read again and one judged',
    old: [A, B],
  },
  {
    found: [{isGone: true, isJudged: true, isRechecked: true, name: 'A'}],
    kept: ['B true'],
    name: 'two claims of one sentence, one of them called gone',
    old: [A, B],
  },
  {
    found: [
      {isJudged: false, isRechecked: true, name: 'A', quote: 'not in the line'},
    ],
    kept: ['A true'],
    name: 'an old row not reached, its quote not in the file',
    old: [['A', 'not in the line']],
  },
  {
    found: [],
    kept: ['A unsure', 'B unsure'],
    name: 'two claims of one sentence, the line changed around them',
    now: CHANGED,
    old: [A, B],
  },
  {
    found: [{isJudged: true, name: 'A reworded'}],
    kept: ['other unsure', 'A reworded false'],
    name: 'the line changed, one of its sentences judged',
    now: CHANGED,
    old: [A, OTHER],
  },
  {
    found: [],
    kept: ['A true'],
    name: 'its line moved',
    now: MOVED,
  },
  {
    found: [{isJudged: true, name: 'B', quote: 'words the line lacks'}],
    kept: ['A unsure', 'other unsure', 'B false'],
    name: 'judged on a quote the file does not hold',
    old: [A, OTHER],
  },
  {
    found: [{isJudged: true, name: 'B', quote: RETRY}],
    kept: ['A unsure', 'B false'],
    name: 'an old quote the file does not hold, its line judged',
    old: [['A', 'words the line lacks']],
  },
  {found: [], kept: [], name: 'its sentence gone', now: ['Another line.']},
  {
    found: [{isJudged: false, name: 'new', quote: 'Another line.'}],
    kept: ['A true', 'new unsure'],
    name: 'a new sentence not judged',
  },
];

test.each(CASES)('$name', ({found, kept, now = OLD, old = [A]}) => {
  const tree = treeOf(now);
  const settled = found.map(
    ({
      isGone = false,
      isJudged,
      isRechecked = false,
      name,
      quote,
    }): SettledRow => ({
      isGone,
      isJudged,
      isRechecked,
      row: rowAt(now, name, {quote, verdict: isJudged ? 'false' : 'unsure'}),
    })
  );
  const rows = nextRows(tree, {
    old: old.map(([name, quote]) => {
      const row = rowAt(OLD, name, {quote});
      const line = now.indexOf(LINE) + 1;

      return {isFound: line > 0, row: {...row, line: line || row.line}};
    }),
    settled,
  });

  expect(rows.map(({claim, verdict}) => `${claim} ${verdict}`)).toStrictEqual(
    kept
  );
});

test('a row whose line changed is stored on the line it has now', () => {
  const [row] = nextRows(treeOf(['New first line.', ...CHANGED]), {
    old: [{isFound: false, row: {...rowAt(OLD, 'A'), fix: 'correct'}}],
    settled: [],
  });

  expect(row).toStrictEqual({
    ...rowAt(['New first line.', ...CHANGED], 'A', {verdict: 'unsure'}),
  });
});

test('a sentence that left, with the same words on another line that has its row, is gone', () => {
  const row = rowAt(OLD, 'A');

  expect(
    nextRows(treeOf(OLD), {
      old: [
        {isFound: true, row},
        {isFound: false, row: {...row, line: 2}},
      ],
      settled: [],
    })
  ).toStrictEqual([row]);
});
