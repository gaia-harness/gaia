import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {realEffects} from '../audit/effects.js';
import type {DetachedSpec, Effects} from '../audit/effects.js';
import {execGaiaGit} from '../util/git-env.js';
import {newMainCheckout} from '../util/main-checkout-fixture.js';
import type {LedgerRow} from './ledger.js';
import type {Chunk, Claim, FoundWording, WordingToCheck} from './types.js';
import {createTruthCommand} from './index.js';

const SCRIPT = [
  '#!/usr/bin/env bash',
  '# Exits 1 when the lookup fails.',
  'lookup || exit 2',
  'echo "The lookup found three results."',
];
const GUIDE = [
  '# Guide',
  '',
  'The script exits 1 when the lookup fails.',
  '',
  'In order to run it, you must first make sure that you run it from the root.',
];

let root = '';
let remote = '';

const git = (...args: string[]): string => execGaiaGit(args, root);

const write = (file: string, lines: readonly string[]): void => {
  mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
  writeFileSync(path.join(root, file), `${lines.join('\n')}\n`);
};

const commitToMain = (): string => {
  git('add', '-A');
  git('commit', '-q', '-m', 'change');
  git('push', '-q', 'origin', 'HEAD:main');

  return git('rev-parse', 'HEAD');
};

beforeEach(() => {
  root = realpathSync(newMainCheckout('truth-stages-'));
  remote = `${root}-remote.git`;
  execGaiaGit(['init', '-q', '--bare', remote], root);
  git('remote', 'add', 'origin', remote);
  write('.gitignore', ['.notebook/']);
  write('.gaia/scripts/lookup.sh', SCRIPT);
  write('wiki/concepts/Guide.md', GUIDE);

  const briefs = path.join(import.meta.dirname, 'briefs');

  for (const brief of readdirSync(briefs)) {
    write(`.gaia/cli/src/truth/briefs/${brief}`, [
      readFileSync(path.join(briefs, brief), 'utf8'),
    ]);
  }

  commitToMain();
});

afterEach(() => {
  rmSync(root, {force: true, recursive: true});
  rmSync(remote, {force: true, recursive: true});
});

const CITED = {
  citations: [{end: 3, path: '.gaia/scripts/lookup.sh', start: 3}],
  searches: [],
};

/** What the model says the text claims: every line that names an exit or a count. */
const extract = (rows: readonly Chunk[], tree: string) =>
  rows.map(({end, path: file, start}) => ({
    claims: readFileSync(path.join(tree, file), 'utf8')
      .split('\n')
      .flatMap((text, index) =>
        (
          index + 1 >= start &&
          index + 1 <= end &&
          !file.includes('/briefs/') &&
          /[Ee]xits|results/.test(text)
        ) ?
          [
            {
              claim: text,
              kind: text.includes('results') ? 'count' : 'exit-code',
              line: index + 1,
              quote: text,
              surface: 'message',
            },
          ]
        : []
      ),
    end,
    path: file,
    start,
  }));

const isExitOne = ({claim}: Claim): boolean => claim.includes('xits 1 ');

const judge = (rows: readonly Claim[]) =>
  rows.map((row) => ({
    ...CITED,
    evidence: `${row.id}: lookup.sh:3 says exit 2`,
    id: row.id,
    truth: 'it exits 2',
    verdict: isExitOne(row) ? 'false' : 'true',
  }));

const rejudge = (rows: readonly Claim[]) =>
  rows.map(({id}) => ({
    ...CITED,
    id,
    reason: `${id}: lookup.sh:3 says exit 2`,
    truth: 'it exits 2',
    verdict: 'hold',
  }));

const confirm = (rows: readonly Claim[], tree: string) =>
  rejudge(rows).map((row, index) => {
    const {line, path: file} = rows[index]!;
    const old =
      readFileSync(path.join(tree, file), 'utf8').split('\n')[line - 1] ?? '';

    return {
      ...row,
      action: 'correct',
      action_reason: 'callers read it',
      new: old.replace('xits 1 ', 'xits 2 '),
      old,
      script_check: 'yes',
      script_compares: 'the stated exit code against the exit on line 3',
    };
  });

const WORDY = 'In order to run it, you must first make sure that you run it';

const reword = (rows: readonly Chunk[]): FoundWording[] =>
  rows
    .filter(({path: file}) => file.endsWith('Guide.md'))
    .map(({path: file}) => ({
      kind: 'shorter',
      line: 5,
      new: 'Run it',
      old: WORDY,
      path: file,
      why: 'fewer words',
    }));

const checkWording = (rows: readonly WordingToCheck[]) =>
  rows.map(({claims, id}) => ({
    facts: claims.map((claim) => ({
      claim_id: claim.id,
      fact: claim.claim,
      kept_by: 'Run it',
    })),
    id,
    loss: 'nothing',
    reason: 'the same instruction',
    verdict: 'keep',
  }));

type Call = {brief: string; model: string; root: string; rows: unknown[]};

const ANSWERS: Record<string, (rows: never, tree: string) => unknown> = {
  confirm,
  extract,
  judge,
  rejudge,
  wording: reword,
  'wording-check': checkWording,
};

const BRIEF_TITLES: readonly (readonly [string, string])[] = [
  ['# Extract claims', 'extract'],
  ['# Judge claims', 'judge'],
  ['# Judge doubtful claims again', 'rejudge'],
  ['# Confirm falses', 'confirm'],
  ['# Find wording', 'wording'],
  ['# Check rewordings', 'wording-check'],
];

/** The real tool over a real repository, with each model call answered here. */
const world = ({
  answers = {},
  costUsd = 0.1,
}: {
  answers?: Partial<typeof ANSWERS>;
  costUsd?: number;
} = {}) => {
  const calls: Call[] = [];
  const effects: Effects = {
    ...realEffects,
    run: (command, args, options) =>
      command === 'bash' ?
        {exitCode: 0, stderr: '', stdout: ''}
      : realEffects.run(command, args, options),
    spawnDetached: (spec: DetachedSpec) => {
      const folder = path.dirname(spec.stdoutFile);
      const rows = JSON.parse(
        readFileSync(path.join(folder, 'in.json'), 'utf8')
      ) as unknown[];
      const prompt = spec.args[1] ?? '';
      const brief =
        BRIEF_TITLES.find(([title]) => prompt.startsWith(title))?.[1] ?? '';
      const answer = answers[brief] ?? ANSWERS[brief];

      calls.push({
        brief,
        model: spec.args[spec.args.indexOf('--model') + 1] ?? '',
        root: spec.cwd,
        rows,
      });
      writeFileSync(
        path.join(folder, 'out.json'),
        JSON.stringify(answer?.(rows as never, spec.cwd))
      );
      writeFileSync(
        spec.stdoutFile,
        JSON.stringify({result: 'done', total_cost_usd: costUsd})
      );

      return {exited: Promise.resolve({code: 0, signal: null}), pid: 1};
    },
  };
  const truth = async (line: string, cwd = root): Promise<number> =>
    createTruthCommand(effects, () => cwd)(line.split(' '));

  return {calls, truth};
};

const ledgerPath = (...parts: string[]): string =>
  path.join(root, '.notebook/research/truth-ledger', ...parts);

const runFolder = (): string => {
  const runs = readdirSync(ledgerPath('runs'));

  return ledgerPath('runs', runs.at(-1) ?? '');
};

const ledgerRows = (): LedgerRow[] =>
  readFileSync(ledgerPath('claims.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as LedgerRow);

const reportText = (): string =>
  readFileSync(path.join(runFolder(), 'report.md'), 'utf8');

const fixWorktree = (): string => {
  const folder = path.join(root, '.notebook/fix');

  git('worktree', 'add', '-q', '-b', 'fix', folder, 'origin/main');

  return folder;
};

describe('a full run', () => {
  test('finds, confirms and fixes a false statement and a wordy one, and remembers them', async () => {
    const {calls, truth} = world();

    await expect(truth('start')).resolves.toBe(0);
    await expect(truth('run')).resolves.toBe(0);

    expect(calls.map(({brief, model}) => `${brief} ${model}`)).toStrictEqual([
      'extract haiku',
      'judge sonnet',
      'judge sonnet',
      'wording opus',
      'judge sonnet',
      'judge sonnet',
      'rejudge sonnet',
      'confirm opus',
      'rejudge sonnet',
      'confirm opus',
      'wording-check opus',
    ]);

    const folder = fixWorktree();

    await expect(truth('fix --area wiki', folder)).resolves.toBe(0);
    await expect(truth('fix --area scripts', folder)).resolves.toBe(0);
    await expect(truth('fix --area wiki --wording', folder)).resolves.toBe(0);

    const guide = readFileSync(
      path.join(folder, 'wiki/concepts/Guide.md'),
      'utf8'
    );

    expect(guide).toContain('The script exits 2 when');
    expect(guide).toContain('\nRun it from the root.');
    expect(
      readFileSync(path.join(folder, '.gaia/scripts/lookup.sh'), 'utf8')
    ).toContain('# Exits 2 when');

    await expect(truth('finish')).resolves.toBe(0);

    expect(
      ledgerRows().map(({fix, path: file, verdict}) => [file, verdict, fix])
    ).toStrictEqual([
      ['.gaia/scripts/lookup.sh', 'false', 'correct'],
      ['.gaia/scripts/lookup.sh', 'true', undefined],
      ['wiki/concepts/Guide.md', 'false', 'correct'],
    ]);
    expect(existsSync(path.join(runFolder(), 'tree'))).toBe(false);
    await expect(truth('report')).resolves.toBe(2);
  });
});

/** The calls of one brief, as the claims or paths each was given. */
const asked = (calls: readonly Call[], brief: string): string[][] =>
  calls
    .filter((call) => call.brief === brief)
    .map(({rows}) =>
      (rows as (Chunk | Claim)[]).map((row) =>
        'claim' in row ? row.claim : row.path
      )
    );

describe('a run that does not get to the end', () => {
  test('a judge that failed is asked again on the next run, and nothing else is', async () => {
    const failing = world({answers: {judge: () => 'nothing'}});

    await failing.truth('start');
    await expect(failing.truth('run')).resolves.toBe(0);
    await failing.truth('report');

    expect(reportText()).toContain('prose: 1 of 1 claims not judged');

    const {calls, truth} = world();

    await expect(truth('run')).resolves.toBe(0);

    expect(calls.map(({brief}) => brief)).toStrictEqual([
      'judge',
      'judge',
      'judge',
      'judge',
      'rejudge',
      'confirm',
      'rejudge',
      'confirm',
    ]);

    const again = world();

    await expect(again.truth('run')).resolves.toBe(0);
    expect(again.calls).toStrictEqual([]);
  });

  // Finding stops at $75 and settling at $85, and a first call reserves $3.
  test('finding that runs out of money still confirms what it found', async () => {
    const {calls, truth} = world({costUsd: 0.5});

    await truth('start --cap 100');
    await truth('charge --usd 71 --for audit');
    await expect(truth('run')).resolves.toBe(3);

    expect(calls.map(({brief}) => brief)).toStrictEqual([
      'extract',
      'judge',
      'judge',
      'rejudge',
      'confirm',
    ]);
  });

  test('no call takes the spending past 85% of the cap', async () => {
    const {calls, truth} = world({costUsd: 1});

    await truth('start --cap 10');
    await expect(truth('run')).resolves.toBe(3);

    // $6 is spent, and the first re-judging call would reserve $3.
    expect(calls).toHaveLength(6);

    // Raising the cap is what lets it go on.
    await expect(truth('run --cap 100')).resolves.toBe(0);
    expect(calls.length).toBeGreaterThan(6);
  });

  test('money spent elsewhere counts against the cap', async () => {
    const {calls, truth} = world();

    await truth('start --cap 100');
    await truth('charge --usd 74 --for audit');
    await expect(truth('run')).resolves.toBe(3);

    expect(calls.filter(({brief}) => brief === 'extract')).toStrictEqual([]);
  });
});

const finishFirstRun = async (): Promise<void> => {
  const {truth} = world();

  await truth('start');
  await truth('run');
  await truth('finish');
};

describe('a later run', () => {
  test('reads only changed lines and judges only claims something changed under', async () => {
    await finishFirstRun();
    write('wiki/concepts/Guide.md', [
      ...GUIDE.with(2, 'The script exits 2 when the lookup fails.'),
      '',
      'It exits 0 on success.',
    ]);
    commitToMain();

    const {calls, truth} = world();

    await truth('start');
    await expect(truth('run')).resolves.toBe(0);

    expect(
      (calls[0]?.rows as Chunk[]).map(({end, start}) => [start, end])
    ).toStrictEqual([
      [3, 3],
      [6, 7],
    ]);
    // The code claims: the false one again, and the true one as the sample.
    expect(asked(calls, 'judge')).toStrictEqual([
      ['The script exits 2 when the lookup fails.', 'It exits 0 on success.'],
      ['The script exits 2 when the lookup fails.', 'It exits 0 on success.'],
      [
        '# Exits 1 when the lookup fails.',
        'echo "The lookup found three results."',
      ],
      [
        '# Exits 1 when the lookup fails.',
        'echo "The lookup found three results."',
      ],
    ]);

    await truth('report');
    expect(reportText()).toContain('0 of 1 sampled claims');

    await truth('finish');
    expect(ledgerRows().map(({claim}) => claim)).toStrictEqual([
      'The script exits 2 when the lookup fails.',
      'It exits 0 on success.',
      '# Exits 1 when the lookup fails.',
      'echo "The lookup found three results."',
    ]);
  });

  test('a statement that is gone is forgotten, not judged', async () => {
    await finishFirstRun();
    write('wiki/concepts/Guide.md', GUIDE.toSpliced(2, 2));
    commitToMain();

    const {calls, truth} = world();

    await truth('start');
    await truth('run');
    await truth('finish');

    expect(asked(calls, 'judge').flat()).not.toContain(GUIDE[2]);
    expect(ledgerRows().map(({claim}) => claim)).not.toContain(GUIDE[2]);
  });

  test('a claim nothing changed under stays, and a moved one is kept once', async () => {
    const items = Array.from(
      {length: 130},
      (_item, index) => `Item ${index} has results.`
    );

    write('wiki/concepts/List.md', [...items, GUIDE[2] ?? '']);
    commitToMain();
    await finishFirstRun();

    const before = ledgerRows().length;

    const moved = items.slice(80);

    // Fifty true ones and the false one go to the top.
    write('wiki/concepts/List.md', [
      ...moved,
      GUIDE[2] ?? '',
      ...items.slice(0, 80),
    ]);
    commitToMain();

    const {calls, truth} = world();

    await truth('start');
    await truth('run');
    await truth('finish');

    const judged = asked(calls, 'judge').flat();

    const timesJudged = (text: string | undefined): number =>
      judged.filter((claim) => claim === text).length;

    // Once by each judge, and the false one stands in two files.
    expect(new Set(moved.map((text) => timesJudged(text)))).toStrictEqual(
      new Set([2])
    );
    expect(timesJudged(GUIDE[2])).toBe(4);
    expect(ledgerRows()).toHaveLength(before);
  });

  test('a file whose extraction failed is read whole', async () => {
    const failing = world({answers: {extract: () => 'nothing'}});

    await failing.truth('start');
    await failing.truth('run');
    await failing.truth('finish');

    const {calls, truth} = world();

    await truth('start');
    await truth('run');

    expect((calls[0]?.rows as Chunk[]).map(({path: file}) => file)).toContain(
      'wiki/concepts/Guide.md'
    );
  });

  test('a rewording once rejected is not checked again', async () => {
    const rejecting = world({
      answers: {
        'wording-check': (rows: readonly WordingToCheck[]) =>
          checkWording(rows).map((row) => ({...row, verdict: 'reject'})),
      },
    });

    await rejecting.truth('start');
    await rejecting.truth('run');
    await rejecting.truth('finish');

    const {calls, truth} = world();

    await truth('start --full');
    await truth('run');

    expect(asked(calls, 'wording')).toHaveLength(1);
    expect(asked(calls, 'wording-check')).toStrictEqual([]);
  });
});

test('a changed tree stops the run before anything is confirmed', async () => {
  const {calls, truth} = world({
    answers: {
      wording: (rows: readonly Chunk[], tree: string) => {
        writeFileSync(path.join(tree, 'stray.txt'), 'x');

        return reword(rows);
      },
    },
  });

  await truth('start');
  await expect(truth('run')).resolves.toBe(3);

  expect(calls.map(({brief}) => brief)).toStrictEqual([
    'extract',
    'judge',
    'judge',
    'wording',
  ]);
});

test('a rewording of text a fix replaces is left to the fix', async () => {
  const {calls, truth} = world({
    answers: {
      wording: (rows: readonly Chunk[]) =>
        reword(rows).map((row) => ({
          ...row,
          old: 'when the lookup fails.',
        })),
    },
  });

  await truth('start');
  await expect(truth('run')).resolves.toBe(0);

  expect(asked(calls, 'wording')).toHaveLength(1);
  expect(asked(calls, 'wording-check')).toStrictEqual([]);
});

test('a rewording is checked against every fact its old text states', async () => {
  const {calls, truth} = world({
    answers: {
      wording: (rows: readonly Chunk[]) =>
        reword(rows).map((row) => ({...row, line: 5})),
    },
  });

  write('wiki/concepts/Guide.md', [
    ...GUIDE.slice(0, 4),
    `${WORDY}, and it exits 2, from the root.`,
  ]);
  commitToMain();
  await truth('start');
  await truth('run');

  const [row] = calls.find(({brief}) => brief === 'wording-check')
    ?.rows as WordingToCheck[];

  expect(row?.claims.map(({claim}) => claim)).toStrictEqual([
    `${WORDY}, and it exits 2, from the root.`,
  ]);
});

test('a true sentence over wrong code is reported and not edited', async () => {
  const {truth} = world({
    answers: {
      confirm: (rows: readonly Claim[]) =>
        rejudge(rows).map((row) => ({...row, behavior_bug: true})),
    },
  });

  await truth('start');
  await truth('run');

  const folder = fixWorktree();

  await truth('fix --area wiki', folder);
  await truth('report');

  expect(execGaiaGit(['status', '--porcelain'], folder)).toBe('');
  expect(reportText()).toMatch(
    /Behavior bugs to file as issues\n(?:\n?- .*)*\n- wiki\/concepts\/Guide\.md:3/
  );
});

test('falses are confirmed against main as it is by then', async () => {
  const {calls, truth} = world();

  await truth('start');

  const pinned = git('rev-parse', 'HEAD');

  write('wiki/concepts/Guide.md', ['New first line.', ...GUIDE]);

  const moved = commitToMain();

  await expect(truth('run')).resolves.toBe(0);

  const headOf = (brief: string): string =>
    execGaiaGit(
      ['rev-parse', 'HEAD'],
      calls.find((call) => call.brief === brief)?.root ?? ''
    );

  expect(headOf('rejudge')).toBe(pinned);
  expect(headOf('confirm')).toBe(moved);
});

test('a fix a test asserts waits for a person, and stays done once recorded', async () => {
  write('.gaia/tests/lookup.bats', [
    'grep "The script exits 1 when the lookup fails."',
  ]);
  commitToMain();

  const {truth} = world();

  await truth('start');
  await truth('run');

  const folder = fixWorktree();

  await truth('fix --area wiki', folder);
  await truth('report');

  expect(reportText()).toContain('1 to fix by hand');

  const id = /- (T\S+) in wiki\/concepts\/Guide\.md/.exec(reportText())?.[1];

  await expect(truth(`fixed --ids ${id}`)).resolves.toBe(0);
  await truth('fix --area wiki', folder);
  await truth('report');

  expect(reportText()).toContain('1 of 2 done, 0 to fix by hand');
});

test.each([
  ['fixes in the main checkout', 'fix --area wiki'],
  ['an area that does not exist', 'fix --area docs'],
  ['a second run beside an open one', 'start'],
  ['a fix id the run does not hold', 'fixed --ids T999-001'],
  ['a charge of nothing', 'charge --usd 0 --for audit'],
  ['a flag it does not know', 'run --fast'],
])('refuses %s', async (_name, line) => {
  const {calls, truth} = world();

  await truth('start');
  await expect(truth(line)).resolves.toBe(2);
  expect(calls).toStrictEqual([]);
});
