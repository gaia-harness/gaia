import {expect, test} from 'vitest';
import {fakeEffects} from '../audit/__tests__/fake-effects.js';
import {writeAnswer} from './run-store.js';
import {extractedClaims, settleClaims, settledWordings} from './settle.js';
import type {Judgments} from './settle.js';
import {openTree} from './tree.js';
import type {Claim, Confirmation, Rejudgement, Verdict} from './types.js';

const CITATIONS = [{end: 1, path: 'a.sh', start: 1}];

const claim: Claim = {
  claim: 'it exits 1',
  id: 'T1',
  kind: 'exit-code',
  line: 1,
  path: 'wiki/a.md',
  stratum: 'docs',
  surface: 'doc',
};

const said = (verdict: Verdict['verdict']): Verdict => ({
  citations: CITATIONS,
  evidence: 'e',
  id: 'T1',
  searches: [],
  soft: false,
  verdict,
});

const again = (
  verdict: Rejudgement['verdict'],
  over: Partial<Confirmation> = {}
): Confirmation => ({
  behavior_bug: false,
  citations: CITATIONS,
  gone: false,
  id: 'T1',
  pins: [],
  reason: 'r',
  searches: [],
  unverifiable: false,
  verdict,
  ...over,
});

type Said = {
  confirm?: Confirmation;
  judge?: Verdict;
  rejudge?: Rejudgement;
};

const mapOf = <Row>(row: Row | undefined): ReadonlyMap<string, Row> =>
  new Map(row === undefined ? [] : [['T1', row]]);

const judgmentsOf = ({confirm, judge, rejudge}: Said): Judgments => ({
  confirmations: mapOf(confirm),
  rejudgements: mapOf(rejudge),
  verdicts: mapOf(judge),
});

test.each<[string, Said, string, number]>([
  ['nobody judged it', {}, 'unsure', 0],
  ['the judge calls it true', {judge: said('true')}, 'true', 1],
  [
    'the judge calls it true on a loose reading, and it is not looked at again',
    {judge: {...said('true'), soft: true}},
    'unsure',
    0,
  ],
  [
    'the judge finds no such statement, and it is not looked at again',
    {judge: said('gone')},
    'unsure',
    0,
  ],
  ['called false and not looked at again', {judge: said('false')}, 'unsure', 0],
  [
    'held false and not confirmed',
    {judge: said('false'), rejudge: again('hold')},
    'unsure',
    0,
  ],
  [
    'held false by the second look, not confirmed, though the judge calls it true',
    {judge: said('true'), rejudge: again('hold')},
    'unsure',
    0,
  ],
  [
    'dropped by the second look',
    {judge: said('false'), rejudge: again('drop')},
    'true',
    1,
  ],
  [
    'dropped because nothing can settle it',
    {judge: said('false'), rejudge: again('drop', {unverifiable: true})},
    'unsure',
    0,
  ],
  [
    'dropped by the confirm after being held',
    {confirm: again('drop'), judge: said('false'), rejudge: again('hold')},
    'true',
    1,
  ],
  [
    'the second look finds no such statement',
    {judge: said('false'), rejudge: again('drop', {gone: true})},
    'gone',
    0,
  ],
  [
    'the confirm no longer finds it in the newer tree',
    {
      confirm: again('drop', {gone: true}),
      judge: said('false'),
      rejudge: again('hold'),
    },
    'unsure',
    0,
  ],
  [
    'confirmed',
    {confirm: again('amend'), judge: said('false'), rejudge: again('hold')},
    'false',
    1,
  ],
])('%s', (_name, rows, verdict, citations) => {
  const [settled] = settleClaims([claim], judgmentsOf(rows));

  expect(settled?.verdict).toBe(verdict);
  expect(settled?.evidence.citations).toHaveLength(citations);
  expect(settled?.confirmation !== undefined).toBe(verdict === 'false');
});

const found = (line: number, quote: string, surface = 'message') => ({
  claim: quote,
  kind: 'behavior',
  line,
  quote,
  surface,
});

test('a claim watches the line its quote is on, and its surface is read from the file', () => {
  const effects = fakeEffects();
  const script = [
    '# Exits 2 on failure.',
    'case "$1" in',
    '  *) echo "unknown step given" ;;',
    'esac',
    'run # skipped while offline',
  ];
  effects.files.set('/tree/a.sh', script.join('\n'));
  effects.files.set('/tree/a.md', '# A heading that is text');
  effects.files.set(
    '/run/plan/extract.json',
    JSON.stringify([
      [
        {end: 5, path: 'a.sh', start: 1, stratum: 'scripts', words: 20},
        {end: 1, path: 'a.md', start: 1, stratum: 'docs', words: 6},
      ],
    ])
  );
  writeAnswer(effects, '/run', {
    batch: 'extract-001',
    rows: [
      {
        claims: [
          found(2, 'Exits 2 on failure.'),
          found(3, 'unknown step given'),
          found(5, 'skipped while offline', 'comment'),
        ],
        end: 5,
        path: 'a.sh',
        start: 1,
      },
      {
        claims: [found(1, 'A heading that is text')],
        end: 1,
        path: 'a.md',
        start: 1,
      },
    ],
    unanswered: [],
  });

  expect(
    extractedClaims(effects, '/run', openTree(effects, '/tree')).map(
      ({id, line, stratum, surface}) => [id, line, stratum, surface]
    )
  ).toStrictEqual([
    ['T001-001', 1, 'scripts', 'comment'],
    ['T001-002', 3, 'scripts', 'message'],
    ['T001-003', 5, 'scripts', 'comment'],
    ['T001-004', 1, 'docs', 'doc'],
  ]);
});

test.each([
  ['keep', 'Run it'],
  ['amend', 'the text of the check'],
])('a rewording answered %s is applied as "%s"', (verdict, text) => {
  const effects = fakeEffects();

  effects.files.set('/run/plan/wording.json', '[[{"path":"a.md"}]]');
  effects.files.set('/run/plan/wording-check.json', '[[{"id":"W001-001"}]]');
  writeAnswer(effects, '/run', {
    batch: 'wording-001',
    rows: [{new: 'Run it', old: 'You must run it', path: 'a.md'}],
    unanswered: [],
  });
  writeAnswer(effects, '/run', {
    batch: 'wording-check-001',
    rows: [{id: 'W001-001', new: 'the text of the check', verdict}],
    unanswered: [],
  });

  expect(settledWordings(effects, '/run')[0]?.new).toBe(text);
});
