import {describe, expect, test} from 'vitest';
import {cite, claim, isTaken, treeOf} from './gates-fixture.js';
import {gateConfirmations, gateExtraction} from './gates.js';
import type {Claim} from './types.js';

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
      'the same with its action left empty',
      comment,
      {action: '', behavior_bug: true, new: '', old: ''},
      true,
    ],
    [
      'true after all, with its action left empty',
      comment,
      {action: '', new: '', old: '', verdict: 'drop'},
      true,
    ],
    ['a comment with its action left empty', comment, {action: ''}, false],
    [
      'a prose fix with its action left empty',
      claim(1, {surface: 'doc'}),
      {action: ''},
      false,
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
    ['a line that is not a whole number', found({line: 1.5}), false],
    ['a missing range', [], false],
    ['a range asked for once and given twice', [...found(), ...found()], false],
    ['a range read only in part', [{...found()[0]!, end: 2}], false],
    ['another start', [{...found()[0]!, start: 2}], false],
  ])('%s', (_name, answer, isOk) => {
    expect(
      isTaken(gateExtraction([chunk], answer, treeOf({'wiki/a.md': text})))
    ).toBe(isOk);
  });

  const past = {...found()[0]!.claims[0]!, line: 4};

  test.each([4, 0, -1])(
    'a claim on line %i, outside its range, is dropped and counted, and the others are kept',
    (line) => {
      const [row] = found();
      const answer = [{...row!, claims: [...row!.claims, {...past, line}]}];

      expect(
        gateExtraction([chunk], answer, treeOf({'wiki/a.md': text}))
      ).toMatchObject({dropped: 1, isOk: true, rejected: [], rows: found()});
    }
  );

  test('an end line the answer got wrong is replaced by the one asked for', () => {
    const [row] = found();
    const answer = [
      {...row!, claims: [...row!.claims, {...past, line: 4}], end: 4},
    ];

    expect(
      gateExtraction([chunk], answer, treeOf({'wiki/a.md': text}))
    ).toMatchObject({dropped: 1, isOk: true, rejected: [], rows: found()});
  });

  test('a range emptied under a wrong end line is asked again by the range asked for', () => {
    expect(
      gateExtraction(
        [chunk],
        [{...found()[0]!, claims: [past], end: 4}],
        treeOf({'wiki/a.md': text})
      )
    ).toMatchObject({isOk: true, rejected: [{id: 'wiki/a.md:1-3'}], rows: []});
  });

  test('only the range that lost every claim is rejected, not one that had none', () => {
    const emptied = {...chunk, path: 'wiki/b.md'};
    const silent = {...chunk, path: 'wiki/c.md'};
    const answer = [
      ...found(),
      {...found()[0]!, claims: [past], path: 'wiki/b.md'},
      {...found()[0]!, claims: [], path: 'wiki/c.md'},
    ];

    expect(
      gateExtraction(
        [chunk, emptied, silent],
        answer,
        treeOf({'wiki/a.md': text})
      )
    ).toMatchObject({
      dropped: 0,
      isOk: true,
      rejected: [{id: 'wiki/b.md:1-3'}],
      rows: [{path: 'wiki/a.md'}, {path: 'wiki/c.md'}],
    });
  });

  test('a claim outside its range does not excuse a bad quote inside it', () => {
    const bad = found({quote: 'exits with 3 now'})[0]!;
    const answer = [{...bad, claims: [...bad.claims, past]}];

    expect(
      gateExtraction([chunk], answer, treeOf({'wiki/a.md': text})).isOk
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
