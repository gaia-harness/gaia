import {describe, expect, test} from 'vitest';
import {
  gateConfirmations,
  gateExtraction,
  gateRejudgements,
  gateVerdicts,
} from './gates.js';
import type {Tree} from './tree.js';
import type {Claim, GateResult} from './types.js';

const claim = (index: number, over: Partial<Claim> = {}): Claim => ({
  claim: `the script exits ${index}`,
  id: `T0000${index}`,
  kind: 'exit-code',
  line: index * 10,
  path: '.gaia/scripts/a.sh',
  quote: `exits with code ${index}`,
  stratum: 'scripts',
  surface: 'comment',
  ...over,
});
const treeOf = (files: Readonly<Record<string, string>>): Tree => ({
  files: () => Object.keys(files),
  lines: (path) => files[path]?.split('\n'),
  root: '/tree',
  search: () => [],
});
const script = treeOf({
  '.gaia/scripts/a.sh': Array(60).fill('exit 0').join('\n'),
});

/** Whether the gate takes every row of the answer. */
const isTaken = (result: GateResult<unknown>): boolean =>
  result.isOk && result.rejected.length === 0;

const claims = [claim(1), claim(2), claim(3), claim(4)];
const cite = (line: number) => [
  {end: line, path: '.gaia/scripts/a.sh', start: line},
];
const verdict = (row: Claim, over: object = {}) => ({
  citations: cite(row.line),
  evidence: `.gaia/scripts/a.sh:${row.line} \`exit ${row.id}\` decides it`,
  id: row.id,
  line_now: row.line,
  verdict: 'true',
  ...over,
});

describe('the judge gate', () => {
  test('passes a batch with its own evidence per claim', () => {
    const answer = claims.map((row) => verdict(row));

    expect(isTaken(gateVerdicts(claims, answer, script))).toBe(true);
  });

  test.each([
    ['a missing claim', claims.slice(1).map((row) => verdict(row))],
    ['claims out of order', claims.toReversed().map((row) => verdict(row))],
    [
      'true without evidence',
      claims.map((row) => verdict(row, {evidence: ''})),
    ],
    [
      'one evidence pasted across claims',
      claims.map((row) =>
        verdict(row, {evidence: '.gaia/scripts/a.sh:1 `set -u` decides it'})
      ),
    ],
    [
      'false without the truth',
      claims.map((row) => verdict(row, {verdict: 'false'})),
    ],
    [
      'a citation of a bare file name',
      claims.map((row) =>
        verdict(row, {citations: [{end: 1, path: 'a.sh', start: 1}]})
      ),
    ],
    [
      'a verdict that cites nothing',
      claims.map((row) => verdict(row, {citations: []})),
    ],
    ['an unknown verdict', claims.map((row) => verdict(row, {verdict: 'ok'}))],
    ['an answer that is no list', {rows: []}],
  ])('rejects %s', (_name, answer) => {
    expect(isTaken(gateVerdicts(claims, answer, script))).toBe(false);
  });
});

// Ten claims on ten lines, so one fault can be shown without tripping another.
const ten = Array.from({length: 10}, (_item, index) =>
  claim(index, {id: `T${index}`, line: index + 1})
);
const SHARED = '.gaia/scripts/a.sh:1 `set -u` decides all of these';

test.each([
  [
    'four lines sharing one evidence text',
    ten,
    (index: number) => (index < 4 ? {evidence: SHARED} : {}),
  ],
  [
    'one text over every claim of a line',
    ten.map((row) => ({...row, line: 1})),
    () => ({evidence: SHARED}),
  ],
  [
    'evidence too short to quote a line',
    ten,
    (index: number) => ({evidence: `line ${index}`}),
  ],
  ['the last claim missing', [...ten, claim(11)], () => ({})],
])('the judge gate refuses %s', (_name, asked, over) => {
  const answer = asked
    .slice(0, 10)
    .map((row, index) => verdict(row, over(index)));

  expect(gateVerdicts(asked, answer, script).isOk).toBe(false);
});

test('a few claims of one line may share their evidence', () => {
  const asked = claims.slice(0, 3).map((row) => ({...row, line: 1}));
  const answer = asked.map((row) => verdict(row, {evidence: SHARED}));

  expect(isTaken(gateVerdicts(asked, answer, script))).toBe(true);
});

test('one malformed row rejects its own row and keeps the others', () => {
  const answer = claims.map((row, index) =>
    verdict(row, index === 1 ? {verdict: 'partly'} : {})
  );

  expect(gateVerdicts(claims, answer, script)).toMatchObject({
    isOk: true,
    rejected: [{id: 'T00002'}],
    rows: [{id: 'T00001'}, {id: 'T00003'}, {id: 'T00004'}],
  });
});

test('an undecided claim needs no citation', () => {
  const answer = claims.map((row) =>
    verdict(row, {citations: [], verdict: 'unsure'})
  );

  expect(isTaken(gateVerdicts(claims, answer, script))).toBe(true);
});

test('one bad citation rejects its own row and keeps the others', () => {
  const answer = claims.map((row, index) =>
    verdict(row, index === 1 ? {citations: []} : {})
  );

  expect(gateVerdicts(claims, answer, script)).toMatchObject({
    isOk: true,
    rejected: [{id: 'T00002'}],
    rows: [{id: 'T00001'}, {id: 'T00003'}, {id: 'T00004'}],
  });
});

const rejudgement = (item: Claim, over: object = {}) => ({
  citations: cite(item.line),
  id: item.id,
  reason: `.gaia/scripts/a.sh:${item.line} \`exit 1\` is the line for ${item.id}`,
  verdict: 'drop',
  ...over,
});

describe('the re-judge gate', () => {
  test.each([
    ['a drop with its reason', {}, true],
    ['a reason too short to hold a citation', {reason: 'true'}, false],
    ['a hold without the truth', {verdict: 'hold'}, false],
    ['a drop that cites nothing', {citations: []}, false],
    [
      'a hold of what no file can settle',
      {citations: [], truth: 'so', unverifiable: true, verdict: 'hold'},
      false,
    ],
    [
      'a drop of what no file can settle',
      {citations: [], unverifiable: true},
      true,
    ],
  ])('%s', (_name, over, isOk) => {
    expect(
      isTaken(
        gateRejudgements(
          claims,
          claims.map((item) => rejudgement(item, over)),
          script
        )
      )
    ).toBe(isOk);
  });
});

const quoted = treeOf({
  '.gaia/scripts/a.sh': Array.from(
    {length: 60},
    (_item, index) => `# exits with code ${(index + 1) / 10}`
  ).join('\n'),
});

test.each([
  ['a quote that still stands', quoted, false],
  [
    'a quote that stands far from its line',
    treeOf({
      '.gaia/scripts/a.sh': [
        ...Array(50).fill('exit 0'),
        ...claims.map(({quote}) => `# ${quote}`),
      ].join('\n'),
    }),
    false,
  ],
  ['a quote the file no longer holds', script, true],
])('a claim called gone over %s', (_name, tree, isOk) => {
  const judged = claims.map((row) => verdict(row, {verdict: 'gone'}));
  const again = claims.map((row) =>
    rejudgement(row, {citations: [], gone: true})
  );

  expect(isTaken(gateVerdicts(claims, judged, tree))).toBe(isOk);
  expect(isTaken(gateRejudgements(claims, again, tree))).toBe(isOk);
});

describe('the confirm gate', () => {
  const tree = treeOf({
    '.gaia/scripts/a.sh':
      '# exits with code 1\nexit 2\n# shellcheck disable=SC2034\necho "exits with code 1 today"\necho "exits 1" # shellcheck disable=SC2086\necho "add an eslint-disable"\n',
  });
  const gate = (item: Claim, over: object) =>
    isTaken(
      gateConfirmations(
        [item],
        [
          {
            action: 'correct',
            action_reason: 'a caller reads this exit code',
            citations: cite(2),
            id: item.id,
            new: '# exits with code 2',
            old: '# exits with code 1',
            reason: '.gaia/scripts/a.sh:2 `exit 2` contradicts the header',
            truth: 'it exits 2',
            verdict: 'hold',
            ...over,
          },
        ],
        tree
      )
    );
  const comment = claim(1);
  const message = claim(1, {surface: 'message'});

  test.each([
    ['a needed comment is corrected', comment, {}, true],
    [
      'a page that names a lint tool is corrected',
      claim(1, {surface: 'doc'}),
      {new: '# no directive', old: '# shellcheck disable=SC2034'},
      true,
    ],
    [
      'a statement that is gone, with nothing to cite',
      claim(1, {quote: 'exits with code 9'}),
      {citations: [], gone: true, truth: undefined, verdict: 'drop'},
      true,
    ],
    [
      'a statement called gone whose quote still stands',
      comment,
      {citations: [], gone: true, truth: undefined, verdict: 'drop'},
      false,
    ],
    [
      'an unneeded comment is deleted, its names looked up',
      comment,
      {action: 'delete', names_checked: 'none defined', new: ''},
      true,
    ],
    [
      'a deletion without the name lookup',
      comment,
      {action: 'delete', new: ''},
      false,
    ],
    [
      'a cut without the name lookup',
      comment,
      {action: 'trim', new: '# code 2'},
      false,
    ],
    ['a comment with no choice made', comment, {action: undefined}, false],
    ['a choice with no reason', comment, {action_reason: ''}, false],
    [
      'a deletion that leaves text behind',
      comment,
      {action: 'delete', names_checked: 'none defined'},
      false,
    ],
    [
      'a printed message deleted',
      message,
      {action: 'delete', names_checked: 'none', new: ''},
      false,
    ],
    [
      'a comment a tool parses reworded',
      comment,
      {new: '# shellcheck', old: '# shellcheck disable=SC2034'},
      false,
    ],
    [
      'a message corrected along with the directive above it',
      message,
      {
        new: 'echo "exits with code 2 today"',
        old: '# shellcheck disable=SC2034\necho "exits with code 1 today"',
      },
      false,
    ],
    [
      'a message corrected along with the directive after it',
      message,
      {
        new: 'echo "exits 2"',
        old: 'echo "exits 1" # shellcheck disable=SC2086',
      },
      false,
    ],
    [
      'a message that names a lint tool is corrected',
      message,
      {new: 'echo "fix the code"', old: 'echo "add an eslint-disable"'},
      true,
    ],
    ['old text the file does not hold', comment, {old: '# exits 9'}, false],
    ['no new text', comment, {new: undefined}, false],
    [
      'a fix that changes nothing',
      comment,
      {new: '# exits with code 1'},
      false,
    ],
    [
      'a prose fix that does not say how',
      claim(1, {surface: 'doc'}),
      {action: undefined},
      false,
    ],
    [
      'a true sentence over wrong code, which gets no edit',
      comment,
      {behavior_bug: true, new: undefined, old: undefined},
      true,
    ],
    [
      'a note on whether a script could have caught it',
      comment,
      {script_check: 'yes', script_compares: 'the code against line 2'},
      true,
    ],
    [
      'the same note in a form nobody asked for',
      comment,
      {script_check: {is: 'maybe'}, script_compares: 3},
      true,
    ],
    [
      'a replacement with an em dash',
      comment,
      {new: '# exits \u2014 2'},
      false,
    ],
    [
      'a comment replaced by a pointer to its owner',
      comment,
      {action: 'point', new: '# exit codes: usage.sh'},
      true,
    ],
    [
      'true after all',
      comment,
      {action: undefined, new: undefined, old: undefined, verdict: 'drop'},
      true,
    ],
  ])('%s', (_name, item, over, isOk) => {
    expect(gate(item, over)).toBe(isOk);
  });
});

const found = (over: object = {}) => [
  {
    claims: [
      {
        claim: 'the hook exits 2',
        kind: 'exit-code',
        line: 1,
        quote: 'exits with code 2',
        surface: 'doc',
        ...over,
      },
    ],
    end: 3,
    path: 'wiki/a.md',
    start: 1,
  },
];

describe('the extraction gate', () => {
  const chunk = {
    end: 3,
    path: 'wiki/a.md',
    start: 1,
    stratum: 'concepts',
    words: 12,
  };
  const text = 'The hook exits with code 2.\nIt runs on every push.\nEnd.\n';
  test.each([
    ['a verbatim quote on its line', found(), true],
    [
      'a quote the file does not hold',
      found({quote: 'exits with 3 now'}),
      false,
    ],
    ['a quote too short to place', found({quote: 'The'}), false],
    ['another range than the one asked for', [], false],
  ])('%s', (_name, answer, isOk) => {
    expect(
      isTaken(gateExtraction([chunk], answer, treeOf({'wiki/a.md': text})))
    ).toBe(isOk);
  });

  test('a claim outside its range is refused even when its quote is there', () => {
    const asked = {...chunk, start: 2};
    const answer = found().map((row) => ({...row, start: 2}));

    expect(
      gateExtraction([asked], answer, treeOf({'wiki/a.md': text})).isOk
    ).toBe(false);
  });

  test('ranges answered out of order are refused', () => {
    const other = {...chunk, path: 'wiki/b.md'};
    const answer = [{...other, claims: []}, ...found()];

    expect(
      gateExtraction(
        [chunk, other],
        answer,
        treeOf({'wiki/a.md': text, 'wiki/b.md': text})
      ).isOk
    ).toBe(false);
  });
});
