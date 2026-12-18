/** When a row's title links to the audited head, and when it stays plain text. */
import {expect, test} from 'vitest';
import {rowLinks} from '../row-links.js';
import type {RunCall} from './fake-effects.js';
import {fail, fakeEffects, ok} from './fake-effects.js';

const HEAD = 'a'.repeat(40);
const RAISED = 'b'.repeat(40);
const REPOSITORY = {name: 'o/r', url: 'https://github.com/o/r'};

const isCommitRead = (call: RunCall): boolean =>
  call.args.includes(`repos/o/r/commits/${HEAD}`);

const isDiff = (call: RunCall): boolean =>
  call.command === 'git' && call.args.includes('diff');

const setup = (
  answer: {diff?: ReturnType<typeof ok>; held?: ReturnType<typeof ok>} = {},
  prHead: string | undefined = HEAD
) => {
  const effects = fakeEffects({
    onRun: (call) => {
      if (isCommitRead(call)) return answer.held ?? ok(`${HEAD}\n`);

      return isDiff(call) ? (answer.diff ?? ok('')) : fail('unexpected');
    },
  });
  const links = rowLinks(
    {effects, root: '/repo'},
    {head: HEAD, prHead, repository: REPOSITORY}
  );

  return {effects, links};
};

test('a line counted in the audited head links with no read', () => {
  const {effects, links} = setup();

  expect(links.isCurrent('src/a.ts', HEAD)).toBe(true);
  expect(effects.runs).toEqual([]);
});

test.each([
  ['did not change since', ok(''), true],
  ['changed since', ok('src/a.ts\n'), false],
  ['cannot be compared', fail('bad object'), false],
])(
  'a file that %s the finding was raised links: %s',
  (_case, diff, isLinked) => {
    expect(setup({diff}).links.isCurrent('src/a.ts', RAISED)).toBe(isLinked);
  }
);

test('a line no commit is known for stays plain', () => {
  expect(setup().links.isCurrent('src/a.ts', undefined)).toBe(false);
});

test.each<[string, string | undefined, ReturnType<typeof ok>, boolean]>([
  ['the pull request moved and GitHub holds it', RAISED, ok(`${HEAD}\n`), true],
  ['GitHub does not hold it', RAISED, fail('HTTP 422'), false],
  ['GitHub answers with another commit', RAISED, ok(`${RAISED}\n`), false],
  ['an interrupted run read no head', undefined, fail('HTTP 422'), false],
])(
  'off the pull request head, when %s, GitHub is asked once',
  (_case, prHead, held, isLinked) => {
    const effects = fakeEffects({
      onRun: (call) => (isCommitRead(call) ? held : ok('')),
    });
    const links = rowLinks(
      {effects, root: '/repo'},
      {head: HEAD, prHead, repository: REPOSITORY}
    );

    expect(links.isCurrent('src/a.ts', HEAD)).toBe(isLinked);
    expect(links.isCurrent('src/b.ts', HEAD)).toBe(isLinked);
    expect(effects.runs.filter(isCommitRead)).toHaveLength(1);
  }
);
