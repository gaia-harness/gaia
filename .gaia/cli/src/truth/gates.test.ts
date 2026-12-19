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

describe('the confirm gate', () => {
  const tree = treeOf({
    '.gaia/scripts/a.sh':
      '# exits with code 1\nexit 2\n# shellcheck disable=SC2034\necho "exits with code 1 today"\n',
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
    ['old text the file does not hold', comment, {old: '# exits 9'}, false],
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
  const chunk = {end: 3, path: 'wiki/a.md', start: 1, stratum: 'concepts'};
  const text = 'The hook exits with code 2.\nIt runs on every push.\nEnd.\n';
  test.each([
    ['a verbatim quote on its line', found(), true],
    [
      'a quote the file does not hold',
      found({quote: 'exits with 3 now'}),
      false,
    ],
    ['a line outside the range', found({line: 9}), false],
    ['another range than the one asked for', [], false],
  ])('%s', (_name, answer, isOk) => {
    expect(
      isTaken(gateExtraction([chunk], answer, treeOf({'wiki/a.md': text})))
    ).toBe(isOk);
  });
});
