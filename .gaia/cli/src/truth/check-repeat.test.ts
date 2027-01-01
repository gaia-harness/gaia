import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {
  commitToMain,
  git,
  GUIDE,
  removeRepo,
  setUpRepo,
  world,
  write,
} from './sweep-fixture.js';

// Real git over a real repository, on a machine that may be busy.
vi.setConfig({testTimeout: 30_000});

const printed = vi.spyOn(process.stdout, 'write');
const output = (): string => printed.mock.calls.map(([text]) => text).join('');

const SKIPPED = 'Skipped, nothing was judged';

/** Commits a guide that ends in `count` statements, and returns the commit. */
const commitStatements = (count: number): string => {
  write('wiki/concepts/Guide.md', [
    ...GUIDE,
    '',
    ...Array.from(
      {length: count},
      (_, index) => `It exits 1 on name ${index}.`
    ),
  ]);
  git('commit', '-q', '-a', '-m', 'change');

  return git('rev-parse', 'HEAD');
};

const briefsOf = ({calls}: ReturnType<typeof world>): string[] =>
  calls.map(({brief}) => brief);

/** A branch whose first check is over, and the commit that check read. */
const checkedBranch = async (): Promise<string> => {
  git('checkout', '-q', '-b', 'feat/x');

  const head = commitStatements(1);

  expect(await world().truth('check')).toBe(0);
  printed.mockClear();

  return head;
};

beforeEach(() => {
  printed.mockReset().mockReturnValue(true);
  setUpRepo();
});

afterEach(() => {
  removeRepo();
});

test('a repeat with 19 statements counts them, judges none, and still lists the removed names', async () => {
  write('.gaia/scripts/old.sh', ['x']);
  write('wiki/concepts/Use.md', ['Run `.gaia/scripts/old.sh` first.']);
  commitToMain();

  const first = await checkedBranch();

  git('mv', '.gaia/scripts/old.sh', '.gaia/scripts/new.sh');
  commitStatements(20);

  const repeat = world({costUsd: 0.005});

  expect(await repeat.truth(`check --base ${first}`)).toBe(0);
  expect(briefsOf(repeat)).toStrictEqual(['extract']);
  expect(output()).toContain(SKIPPED);
  expect(output()).toContain(': 19, and a repeat');
  expect(output()).toContain('$0.005');
  expect(output()).toContain(`--base ${first}`);
  expect(output()).toContain('Use.md:1: names `.gaia/scripts/old.sh`');
  expect(output()).not.toContain('Confirmed false');
});

test('a repeat with 20 statements judges them', async () => {
  const first = await checkedBranch();

  commitStatements(21);

  const repeat = world();

  expect(await repeat.truth(`check --base ${first}`)).toBe(0);
  expect(briefsOf(repeat)).toContain('judge');
  expect(output()).not.toContain(SKIPPED);
});

test('a skipped check does not count as having read its commit', async () => {
  const first = await checkedBranch();
  const skipped = commitStatements(2);

  await world().truth(`check --base ${first}`);

  expect(output()).toContain(SKIPPED);

  commitStatements(3);

  const next = world();

  await next.truth(`check --base ${skipped}`);

  expect(briefsOf(next)).toContain('judge');
});

test.each([
  {
    answers: {judge: () => new Error('logged out')},
    branch: 'feat/x',
    firstExitCode: 3,
    name: 'that stopped early',
  },
  {answers: {}, branch: 'feat/y', firstExitCode: 0, name: 'of another branch'},
])(
  'judges a few statements after a check $name',
  async ({answers, branch, firstExitCode}) => {
    git('checkout', '-q', '-b', 'feat/x');

    const first = commitStatements(1);

    expect(await world({answers}).truth('check')).toBe(firstExitCode);

    git('checkout', '-q', '-B', branch);
    commitStatements(2);

    const next = world();

    expect(await next.truth(`check --base ${first}`)).toBe(0);
    expect(briefsOf(next)).toContain('judge');
  }
);

test('a repeat whose text could not be read stops as any check does, never as a skip', async () => {
  const first = await checkedBranch();

  commitStatements(2);

  const repeat = world({answers: {extract: () => new Error('logged out')}});

  expect(await repeat.truth(`check --base ${first}`)).toBe(3);
  expect(output()).toContain('stopped (failures)');
  expect(output()).not.toContain(SKIPPED);
});
