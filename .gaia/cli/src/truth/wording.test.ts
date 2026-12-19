import {describe, expect, test} from 'vitest';
import type {Tree} from './tree.js';
import type {GateResult} from './types.js';
import {gateWordingChecks, gateWordings} from './wording.js';

const EM_DASH = '\u2014';
const FILES: Readonly<Record<string, string>> = {
  '.gaia/scripts/a.sh':
    'echo "run it once more"\n# shellcheck disable=SC2034\necho "done"',
  'wiki/a.md':
    'Run the check.\nThen push it.\nThen push it.\nOutside the range.\nAn `eslint-disable` gives its reason.\n<!-- gaia:maintainer-only:start -->',
};
const tree: Tree = {
  files: () => Object.keys(FILES),
  lines: (path) => FILES[path]?.split('\n'),
  root: '/tree',
  search: () => [],
};
const chunks = [
  {end: 3, path: 'wiki/a.md', start: 1, stratum: 'concepts', words: 9},
  {end: 6, path: 'wiki/a.md', start: 5, stratum: 'concepts', words: 9},
  {end: 2, path: '.gaia/scripts/a.sh', start: 1, stratum: 'scripts', words: 9},
];
const finding = (over: object = {}) => ({
  kind: 'shorter',
  line: 1,
  new: 'Check.',
  old: 'Run the check.',
  path: 'wiki/a.md',
  why: 'it says the same',
  ...over,
});
const taken = (result: GateResult<unknown>) =>
  result.isOk ? result.rows.length : 'refused';

describe('the word-choice gate', () => {
  test('finding nothing is an answer', () => {
    expect(taken(gateWordings(chunks, [], tree))).toBe(0);
  });

  test('a finding inside its range is kept', () => {
    expect(taken(gateWordings(chunks, [finding()], tree))).toBe(1);
  });

  test('a page that names a lint tool can be reworded', () => {
    const named = finding({old: 'An `eslint-disable` gives its reason.'});

    expect(taken(gateWordings(chunks, [named], tree))).toBe(1);
  });

  test.each([
    ['a marker in a page', {old: '<!-- gaia:maintainer-only:start -->'}],
    ['old text the file does not hold', {old: 'Run a check.'}],
    ['old text that occurs twice', {old: 'Then push it.'}],
    ['old text outside the range', {old: 'Outside the range.'}],
    ['a file it was not given', {path: 'wiki/b.md'}],
    ['an em dash', {new: `Check ${EM_DASH} now.`}],
    ['no change', {new: 'Run the check.'}],
    [
      'a comment in a code file',
      {old: '# shellcheck disable=SC2034', path: '.gaia/scripts/a.sh'},
    ],
  ])('%s is set aside and the rest is kept', (_name, over) => {
    expect(
      gateWordings(chunks, [finding(), finding(over)], tree)
    ).toMatchObject({isOk: true, rejected: [{}], rows: [{line: 1}]});
  });

  test('a number sign in printed text is no comment', () => {
    const line = 'printf "Opened PR #%s for you" "$1"';
    const script = {
      ...tree,
      lines: (path: string) =>
        path === '.gaia/scripts/a.sh' ? [line] : tree.lines(path),
    };
    const row = finding({
      old: 'Opened PR #%s for you',
      path: '.gaia/scripts/a.sh',
    });

    expect(taken(gateWordings(chunks, [row], script))).toBe(1);
  });

  test.each([
    ['the comment alone', 'wait for the server'],
    ['the code and the comment', 'retry 3 # wait'],
  ])('a comment after code is set aside: %s', (_name, old) => {
    const script = {
      ...tree,
      lines: (path: string) =>
        path === '.gaia/scripts/a.sh' ?
          ['retry 3 # wait for the server', 'echo "done"']
        : tree.lines(path),
    };
    const row = finding({old, path: '.gaia/scripts/a.sh'});

    expect(gateWordings(chunks, [finding(), row], script)).toMatchObject({
      isOk: true,
      rejected: [{}],
      rows: [{line: 1}],
    });
  });

  test('an answer that is mostly faulty is refused whole', () => {
    expect(
      taken(
        gateWordings(
          chunks,
          [finding(), finding({old: 'x1'}), finding({old: 'x2'})],
          tree
        )
      )
    ).toBe('refused');
  });
});

const checkAnswer = (over: object = {}) => [
  {
    facts: [{claim_id: 'T1', fact: 'the check runs', kept_by: 'Check.'}],
    id: 'W1',
    loss: 'nothing',
    reason: 'every fact is kept',
    verdict: 'keep',
    ...over,
  },
];

describe('the meaning check gate', () => {
  const asked = [
    {
      ...finding(),
      claims: [{claim: 'the check runs', id: 'T1'}],
      id: 'W1',
      kind: 'shorter' as const,
    },
  ];
  test.each([
    ['every claim kept', {}, true],
    ['a claim left out', {facts: [{fact: 'other', kept_by: 'Check.'}]}, false],
    [
      'a claim nothing keeps',
      {facts: [{claim_id: 'T1', fact: 'the check runs', kept_by: ' '}]},
      false,
    ],
    [
      'another fact nothing keeps',
      {
        facts: [
          {claim_id: 'T1', fact: 'the check runs', kept_by: 'Check.'},
          {fact: 'it runs once', kept_by: ''},
        ],
      },
      false,
    ],
    ['a correction with its text', {new: 'Check it.', verdict: 'amend'}, true],
    ['a correction without its text', {verdict: 'amend'}, false],
    [
      'a correction that changes nothing',
      {new: 'Run the check.', verdict: 'amend'},
      false,
    ],
    [
      'a correction with an em dash',
      {new: `Check ${EM_DASH} it.`, verdict: 'amend'},
      false,
    ],
    [
      'a rejection that names a lost fact',
      {facts: [], verdict: 'reject'},
      true,
    ],
    ['a rewording it was not asked about', {id: 'W2'}, false],
  ])('%s', (_name, over, isTaken) => {
    const result = gateWordingChecks(asked, checkAnswer(over));

    expect(result.isOk && result.rejected.length === 0).toBe(isTaken);
  });
});
