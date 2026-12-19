import {describe, expect, test} from 'vitest';
import {
  cite,
  claim,
  claims,
  isTaken,
  script,
  treeOf,
  verdict,
} from './gates-fixture.js';
import {gateRejudgements, gateVerdicts} from './gates.js';
import type {Claim} from './types.js';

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

test('a claim called gone over a short quote still in the file is refused', () => {
  const asked = [{...claims[0]!, quote: 'exit 2'}];
  // Long enough for the verdict's citation, so only the quote can refuse it.
  const tree = treeOf({
    [asked[0]!.path]: Array(60).fill('lookup || exit 2').join('\n'),
  });

  expect(
    isTaken(gateVerdicts(asked, [verdict(asked[0]!, {verdict: 'gone'})], tree))
  ).toBe(false);
});

test('a claim with no quote cannot be called gone, and can be left undecided', () => {
  const asked = claims.map((row) => ({...row, quote: undefined}));
  const judgedAs = (over: object) =>
    isTaken(
      gateVerdicts(
        asked,
        asked.map((row) => verdict(row, over)),
        script
      )
    );
  const droppedAs = (over: object) =>
    isTaken(
      gateRejudgements(
        asked,
        asked.map((row) => rejudgement(row, {citations: [], ...over})),
        script
      )
    );

  expect(judgedAs({verdict: 'gone'})).toBe(false);
  expect(judgedAs({citations: [], verdict: 'unsure'})).toBe(true);
  expect(droppedAs({gone: true})).toBe(false);
  expect(droppedAs({unverifiable: true})).toBe(true);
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
