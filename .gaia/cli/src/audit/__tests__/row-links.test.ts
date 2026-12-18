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

const isListing = (call: RunCall): boolean =>
  call.command === 'git' && call.args.includes('ls-tree');

const LISTING = ok('src/a.ts\0src/b.ts\0');

const setup = (
  answer: {
    diff?: ReturnType<typeof ok>;
    held?: ReturnType<typeof ok>;
    listing?: ReturnType<typeof ok>;
  } = {},
  prHead: string | undefined = HEAD
) => {
  const effects = fakeEffects({
    onRun: (call) => {
      if (isCommitRead(call)) return answer.held ?? ok(`${HEAD}\n`);

      if (isListing(call)) return answer.listing ?? LISTING;

      return isDiff(call) ? (answer.diff ?? ok('')) : fail('unexpected');
    },
  });
  const links = rowLinks(
    {effects, root: '/repo'},
    {head: HEAD, prHead, repository: REPOSITORY}
  );

  return {effects, links};
};

test('a line counted in the audited head links without asking GitHub', () => {
  const {effects, links} = setup();

  expect(links.linkedFile('src/a.ts', HEAD)).toBe('src/a.ts');
  expect(effects.runs.every(isListing)).toBe(true);
});

test.each<[string, string, ReturnType<typeof ok>, string | undefined]>([
  ['a line number', 'src/a.ts:12', LISTING, 'src/a.ts'],
  ['a file the head does not hold', 'src/gone.ts', LISTING, undefined],
  ['a listing that failed', 'src/a.ts', fail('bad object'), undefined],
])('a citation with %s', (_case, cited, listing, linked) => {
  expect(setup({listing}).links.linkedFile(cited, HEAD)).toBe(linked);
});

test('a cited line number does not hide a change to its file', () => {
  const {effects, links} = setup({diff: ok('src/a.ts\n')});

  expect(links.linkedFile('src/a.ts:12', RAISED)).toBeUndefined();
  expect(effects.runs.find(isDiff)?.args.at(-1)).toBe(':(literal)src/a.ts');
});

test.each([
  ['did not change since', ok(''), true],
  ['changed since', ok('src/a.ts\n'), false],
  ['cannot be compared', fail('bad object'), false],
])(
  'a file that %s the finding was raised links: %s',
  (_case, diff, isLinked) => {
    expect(setup({diff}).links.linkedFile('src/a.ts', RAISED)).toBe(
      isLinked ? 'src/a.ts' : undefined
    );
  }
);

test('a line no commit is known for stays plain', () => {
  expect(setup().links.linkedFile('src/a.ts', undefined)).toBeUndefined();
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
      onRun: (call) => {
        if (isCommitRead(call)) return held;

        return isListing(call) ? LISTING : ok('');
      },
    });
    const links = rowLinks(
      {effects, root: '/repo'},
      {head: HEAD, prHead, repository: REPOSITORY}
    );

    expect(links.linkedFile('src/a.ts', HEAD)).toBe(
      isLinked ? 'src/a.ts' : undefined
    );
    expect(links.linkedFile('src/b.ts', HEAD)).toBe(
      isLinked ? 'src/b.ts' : undefined
    );
    expect(effects.runs.filter(isCommitRead)).toHaveLength(1);
  }
);
