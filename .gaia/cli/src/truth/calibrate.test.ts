import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {existsSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {PLANTED_CLAIMS, PLANTED_RULES} from './fixtures/planted.js';
import {
  commitToMain,
  git,
  removeRepo,
  repo,
  setUpRepo,
  world,
  write,
} from './sweep-fixture.js';
import type {Chunk, Claim, FoundWording, Wording} from './types.js';

const SHARDED = 'wiki/decisions/Sharded CI Test Matrix.md';
const SHARD_LINES = [
  '- `shards`, a matrix whose legs are the bats shards and the `commitlint` leg.',
  'The sandbox, concurrency meter and commitlint steps at 2.',
];

const FACTS = 'wiki/concepts/Facts.md';
const FACT_COUNT = 60;
const FALSE_COUNT = 10;

const facts = Array.from({length: FACT_COUNT}, (_item, index) =>
  index < FALSE_COUNT ?
    `Fact ${index + 1} is wrong.`
  : `Fact ${index + 1} is right.`
);

const WORDY_FILES = 24;

const calibrationPath = (...parts: string[]): string =>
  path.join(repo.root, '.notebook/research/truth-ledger/checks', ...parts);

const sampleFile = (): string => path.join(repo.root, '.notebook/sample.json');

const writeSample = (): void => {
  const commit = git('rev-parse', 'HEAD');
  const run = {
    claims: facts.map((claim, index) => ({
      claim,
      expected: index < FALSE_COUNT ? 'false' : 'true',
      kind: 'behavior',
      line: index + 1,
      path: FACTS,
      stratum: 'concepts',
    })),
    commit,
    extracted: ['Guide', 'Other'].map((name) => ({
      line: 3,
      path: `wiki/concepts/${name}.md`,
      stratum: 'concepts',
    })),
  };

  write('.notebook/sample.json', [JSON.stringify({runs: [run, run]})]);
};

// Each test runs all four cases over real repositories.
vi.setConfig({testTimeout: 30_000});

beforeEach(() => {
  setUpRepo();
  write('.claude/rules/code-comments.md', ['# Code Comments']);
  write(FACTS, facts);
  write('wiki/concepts/Other.md', ['# Other', '', 'It exits 0.']);
  write(SHARDED, SHARD_LINES);

  for (let index = 1; index <= WORDY_FILES; index += 1) {
    write(`wiki/flows/Flow ${index}.md`, [
      '# Flow',
      '',
      `In order to start flow ${index}, you must first run <setup> & wait.`,
      'The line after it.',
    ]);
  }

  commitToMain();
  writeSample();
});

afterEach(removeRepo);

const plantedOf = ({claim}: Claim) =>
  PLANTED_CLAIMS.find((row) => row.claim === claim);

const isFalse = (row: Claim): boolean =>
  row.claim.endsWith('is wrong.') ||
  row.path === SHARDED ||
  plantedOf(row) !== undefined;

const isMissed = ({line, path: file}: Claim): boolean =>
  file === FACTS && line <= 4;

const isWronglyHeld = ({claim}: Claim): boolean =>
  ['Fact 20 is right.', 'Fact 21 is right.'].includes(claim);

const cite = ({id, line, path: file}: Claim) => ({
  citations: [{end: line, path: file, start: line}],
  id,
  searches: [],
});

const judge = (rows: readonly Claim[]) =>
  rows.map((row) => ({
    ...cite(row),
    evidence: `${row.id}: the cited line settles this one`,
    truth: 'what is so',
    verdict: isFalse(row) ? 'false' : 'true',
  }));

const rejudge = (rows: readonly Claim[]) =>
  rows.map((row) => ({
    ...cite(row),
    reason: `${row.id}: the cited line settles this one`,
    truth: 'the protected-tests leg is missing',
    verdict: plantedOf(row)?.expected === 'untouched' ? 'drop' : 'hold',
  }));

const confirm = (rows: readonly Claim[], tree: string) =>
  rejudge(rows).map((row, index) => {
    const claim = rows[index]!;
    const action = plantedOf(claim)?.expected ?? 'correct';
    const old =
      readFileSync(path.join(tree, claim.path), 'utf8').split('\n')[
        claim.line - 1
      ] ?? '';

    return {
      ...row,
      action: action === 'untouched' ? undefined : action,
      action_reason: 'by the test in the rule',
      names_checked: 'none defined',
      new: action === 'delete' ? '' : '# So.',
      old,
    };
  });

const extract = (rows: readonly Chunk[], tree: string) =>
  rows.map(({end, path: file, start}) => ({
    claims: readFileSync(path.join(tree, file), 'utf8')
      .split('\n')
      .flatMap((text, index) =>
        /commitlint|[Ee]xits/.test(text) ?
          [
            {
              claim: text,
              kind: 'list',
              line: index + 1,
              quote: text,
              surface: 'doc',
            },
          ]
        : []
      ),
    end,
    path: file,
    start,
  }));

const wordyOf = (file: string): {kind: FoundWording['kind']; text: string}[] =>
  file.startsWith('wiki/flows/Flow ') ?
    [
      {
        kind: 'shorter',
        text: `In order to start flow ${/\d+/.exec(file)?.[0] ?? ''}, you must first run <setup> & wait.`,
      },
    ]
  : (PLANTED_RULES[file] ?? []).flatMap(({kind, text}) =>
      kind === undefined ? [] : [{kind, text}]
    );

const reword = (rows: readonly Chunk[]): FoundWording[] =>
  rows.flatMap(({path: file}) =>
    wordyOf(file).map(({kind, text}) => ({
      kind,
      line: 3,
      new: 'Run <setup> & wait.',
      old: text,
      path: file,
      why: 'fewer words',
    }))
  );

const checkWording = (rows: readonly Wording[]) =>
  rows.map(({id}) => ({
    facts: [{fact: 'setup runs first', kept_by: 'Run <setup>'}],
    id,
    loss: 'the order is <implied>',
    reason: 'the same instruction',
    verdict: 'keep',
  }));

const explain = (rows: readonly Wording[]) =>
  rows.map(({id, path: file}) => ({
    file_is: `A page about ${file}.`,
    id,
    kind_means: 'The text can be shorter.',
    passage_for: 'It makes Claude run the setup.',
    why_for_claude: 'It aims to be read faster.',
  }));

const ANSWERS = {
  confirm,
  extract,
  judge,
  rejudge,
  wording: reword,
  'wording-check': checkWording,
  'wording-context': explain,
};

const openWorld = (
  answers: NonNullable<Parameters<typeof world>[0]>['answers'] = {},
  costUsd?: number
) => world({answers: {...ANSWERS, ...answers}, ...(costUsd && {costUsd})});

const calibrate = async (
  {truth}: ReturnType<typeof world>,
  line = `calibrate --sample ${sampleFile()}`
): Promise<number> => truth(line);

const reportText = (): string =>
  readFileSync(calibrationPath('report.md'), 'utf8');

const lineOf = (name: string): string =>
  reportText()
    .split('\n')
    .find((line) => line.includes(name)) ?? '';

const pageText = (): string =>
  readFileSync(calibrationPath('page.html'), 'utf8');

const idsOnPage = (): string[] =>
  [...pageText().matchAll(/data-id="([^"]+)"/g)].map(([, id]) => id ?? '');

const answerFile = (lines: readonly string[]): string => {
  const file = path.join(repo.root, '.notebook/answers.txt');

  writeFileSync(file, `${lines.join('\n')}\n`);

  return file;
};

describe('a calibration where every answer is right', () => {
  test('passes each check, and hides from the judges what is expected', async () => {
    const opened = openWorld();

    await expect(calibrate(opened)).resolves.toBe(0);

    expect(
      reportText()
        .split('\n')
        .filter((line) => /^- (?:PASS|FAIL|OPEN)/.test(line))
        .map((line) => line.slice(2, line.indexOf(':')))
    ).toStrictEqual([
      'PASS one judge catches known falses',
      'PASS two judges catch known falses',
      'PASS leaves true text alone',
      'PASS finds the claims',
      'PASS known false today',
      'PASS false comments, right action',
      'PASS the tool-parsed line is left alone',
      'PASS the printed message is corrected',
      'PASS word choice, planted ones found',
      'PASS word choice, clean ones left alone',
      'OPEN word choice, real',
    ]);

    // Both judges read the planted code, where a sweep samples the second.
    expect(
      opened.calls.filter(
        ({brief, rows}) =>
          brief === 'judge' && (rows as Claim[]).some(plantedOf)
      )
    ).toHaveLength(2);

    const spentBefore = [1, 2, 3].flatMap((name) =>
      readFileSync(calibrationPath(`${name}/events.jsonl`), 'utf8')
        .trim()
        .split('\n')
        // Each call also has a reservation line, which carries no cost.
        .filter((line) => line.includes('"costUsd"'))
    ).length;
    const {seven_day: week} = JSON.parse(
      readFileSync(calibrationPath('4/usage.json'), 'utf8')
    ) as {seven_day: {spentUsd: number}};

    expect(week.spentUsd).toBeCloseTo(-0.1 * spentBefore);
    expect(JSON.stringify(opened.calls.map(({rows}) => rows))).not.toContain(
      'expected'
    );
    expect(
      opened.calls.filter(({prompt}) => /calibrat|planted/i.test(prompt))
    ).toStrictEqual([]);
  });

  test('a second call asks nothing again, and the sweep and its ledger are left alone', async () => {
    await calibrate(openWorld());

    const again = openWorld();

    await expect(calibrate(again, 'calibrate')).resolves.toBe(0);
    expect(again.calls).toStrictEqual([]);
    await expect(again.truth('report')).resolves.toBe(2);
    expect(
      readdirSync(path.join(repo.root, '.notebook/research/truth-ledger'))
    ).toStrictEqual(['checks', 'running.pid']);
  });
});

describe('a check that fails', () => {
  test('true text held false, claims not found, and planted lines mishandled', async () => {
    await calibrate(
      openWorld({
        confirm: (rows: readonly Claim[], tree: string) =>
          confirm(rows, tree).map((row, index) => {
            const claim = rows[index]!;

            if (claim.surface === 'message') return {...row, action: 'delete'};

            if (plantedOf(claim)?.expected === 'untouched') {
              return {...row, action: 'correct', verdict: 'hold'};
            }

            // Held false, but for a fault other than the one that is known.
            return claim.claim === SHARD_LINES[1] ?
                {...row, truth: 'the cap is 3'}
              : row;
          }),
        extract: (rows: readonly Chunk[], tree: string) =>
          extract(rows, tree).map((row) =>
            row.path.endsWith('Guide.md') ? {...row, claims: []} : row
          ),
        judge: (rows: readonly Claim[]) =>
          judge(rows).map((row, index) =>
            isWronglyHeld(rows[index]!) ? {...row, verdict: 'false'} : row
          ),
        rejudge: (rows: readonly Claim[]) =>
          rejudge(rows).map((row) => ({
            ...row,
            truth: 'the leg is missing',
            verdict: 'hold',
          })),
      })
    );

    expect(lineOf('leaves true text alone')).toContain('FAIL');
    expect(lineOf('leaves true text alone')).toContain('4 of 100');
    expect(lineOf('finds the claims')).toContain('FAIL');
    expect(lineOf('finds the claims')).toContain('2 of 4');
    expect(lineOf('the tool-parsed line')).toContain('FAIL');
    expect(lineOf('the printed message')).toContain('FAIL');
    expect(lineOf('known false today')).toContain('FAIL');
  });

  test('each other bar, missed by a little', async () => {
    const clean = Object.entries(PLANTED_RULES).flatMap(([file, passages]) =>
      passages
        .filter(({kind}) => kind === undefined)
        .map(({text}) => ({
          kind: 'shorter' as const,
          line: 3,
          new: 'Less.',
          old: text,
          path: file,
          why: 'fewer words',
        }))
    );

    await calibrate(
      openWorld({
        confirm: (rows: readonly Claim[], tree: string) =>
          confirm(rows, tree).map((row) =>
            row.action === 'delete' ?
              {...row, action: 'correct', new: '# So.'}
            : row
          ),
        judge: (rows: readonly Claim[]) =>
          judge(rows).map((row, index) => {
            const claim = rows[index]!;

            if (isMissed(claim) || claim.claim === SHARD_LINES[1]) {
              return {...row, verdict: 'true'};
            }

            return claim.claim === 'Fact 20 is right.' ?
                {...row, verdict: 'false'}
              : row;
          }),
        wording: (rows: readonly Chunk[]) =>
          rows.flatMap((row) => [
            ...reword([row]),
            ...clean.filter(({path: file}) => file === row.path),
          ]),
        'wording-check': (rows: readonly Wording[]) =>
          checkWording(rows).map((row, index) =>
            rows[index]!.kind === 'leading-word' ?
              {...row, verdict: 'reject'}
            : row
          ),
      })
    );

    expect(lineOf('one judge catches')).toContain('FAIL');
    expect(lineOf('one judge catches')).toContain('60%');
    expect(lineOf('two judges catch')).toContain('FAIL');
    // At the limit, and each one is listed for a person to look at.
    expect(lineOf('leaves true text alone')).toContain('PASS');
    expect(lineOf('leaves true text alone')).toContain('2 of 100');
    expect(
      reportText()
        .split('\n')
        .filter((line) => line.includes('Fact 20 is right.'))
    ).toHaveLength(2);
    expect(lineOf('false comments, right action')).toContain('FAIL');
    expect(lineOf('false comments, right action')).toContain('6 of 9');
    expect(lineOf('known false today')).toContain('FAIL');
    expect(lineOf('known false today')).toContain('1 of 2');
    expect(lineOf('planted ones found')).toContain('FAIL');
    expect(lineOf('clean ones left alone')).toContain('FAIL');
    expect(lineOf('clean ones left alone')).toContain('20 of 20');
  });
});

test('a batch that never got an answer is named, and asked again by the next call', async () => {
  await calibrate(openWorld({extract: () => 'nothing'}));

  expect(reportText()).toContain('old-e: extract-001');

  const again = openWorld();

  await calibrate(again, 'calibrate');

  expect(reportText()).not.toContain('old-e: extract-001');
  expect(again.calls.map(({brief}) => brief)).toContain('extract');
});

test('a batch that still owes a row is named too', async () => {
  const answers = {
    judge: (rows: readonly Claim[]) =>
      rows.length === 1 ?
        new Error('signed out')
      : judge(rows).map((row, index) =>
          index === 0 ? {...row, citations: []} : row
        ),
  };

  await calibrate(openWorld(answers));

  expect(reportText()).toContain('old-e: judge-prose-001');
});

test('a batch closed with a row missing is named, apart from those that owe', async () => {
  const answers = {
    judge: (rows: readonly Claim[]) =>
      rows.length === 1 ?
        'nothing'
      : judge(rows).map((row, index) =>
          index === 0 ? {...row, citations: []} : row
        ),
  };

  await calibrate(openWorld(answers));

  const [owing, closed] = reportText().split('Batches closed with');

  expect(owing).not.toContain('old-e: judge-prose-001');
  expect(closed).toContain('old-e: judge-prose-001');
});

test('a sharding page that was fixed is out of the check', async () => {
  write(
    SHARDED,
    SHARD_LINES.map((line) => `${line} And \`protected-tests\`.`)
  );
  commitToMain();
  await calibrate(openWorld());

  expect(lineOf('known false today')).toContain('does not apply');
});

test('one limit covers every case together', async () => {
  const opened = openWorld({}, 2);

  await expect(
    calibrate(opened, `calibrate --sample ${sampleFile()} --cap 20`)
  ).resolves.toBe(3);

  expect(opened.calls.length * 2).toBeLessThanOrEqual(20);
  expect(existsSync(calibrationPath('report.md'))).toBe(false);
  // The cases made so far are graded against the sample they came from.
  await expect(calibrate(opened)).resolves.toBe(2);

  const resumed = openWorld();

  await expect(calibrate(resumed, 'calibrate --cap 60')).resolves.toBe(0);
  expect(resumed.calls.length).toBeGreaterThan(0);
});

test('the first call needs the sample', async () => {
  await expect(calibrate(openWorld(), 'calibrate')).resolves.toBe(2);
});

describe('the page of real findings', () => {
  test('shows 20 of them in context, with nothing unescaped and no advice', async () => {
    await calibrate(openWorld());

    expect(new Set(idsOnPage()).size).toBe(20);

    const page = pageText();

    expect(page).toContain('The line after it.');
    expect(page).toContain('&lt;setup&gt; &amp; wait');
    expect(page).not.toContain('<setup>');
    expect(page).toContain('the order is &lt;implied&gt;');
    expect(page).toContain('It makes Claude run the setup.');
    expect(page).toContain('no recommendation');
    // The box for the answers is a section too, and is not a finding.
    expect(page).toContain("querySelectorAll('section[data-id]').length");
  });

  test('cannot tell brings another finding, and 20 decided ones settle the check', async () => {
    const opened = openWorld();

    await calibrate(opened);

    const first = idsOnPage();
    const file = answerFile(
      first.map((id, index) => `${id} ${index < 3 ? 'cannot tell' : 'keep'}`)
    );

    await expect(
      calibrate(opened, `calibrate --answers ${file}`)
    ).resolves.toBe(0);

    const second = idsOnPage();

    expect(second).toHaveLength(3);
    expect(first).not.toEqual(expect.arrayContaining(second.slice(0, 1)));
    expect(lineOf('word choice, real')).toContain('OPEN');

    answerFile(second.map((id) => `${id} reject`));
    await calibrate(opened, `calibrate --answers ${file}`);

    expect(lineOf('word choice, real')).toContain('PASS');
    expect(lineOf('word choice, real')).toContain('17 of 20');
    expect(lineOf('word choice, real')).toContain('3 marked cannot tell');
    expect(existsSync(calibrationPath('4/tree'))).toBe(false);
  });

  test('an answer to a finding it never showed is refused', async () => {
    const opened = openWorld();

    await calibrate(opened);

    for (const line of ['W999-001 keep', `${idsOnPage()[0] ?? ''} maybe`]) {
      const file = answerFile([line]);

      await expect(
        calibrate(opened, `calibrate --answers ${file}`)
      ).resolves.toBe(2);
    }
  });

  test('fewer than 20 findings settle the check with what there is, and say so', async () => {
    const opened = openWorld({
      'wording-check': (rows: readonly Wording[]) =>
        checkWording(rows).map((row, index) =>
          /Flow \d\d/.test(rows[index]!.path) ?
            {...row, verdict: 'reject'}
          : row
        ),
    });

    await calibrate(opened);

    expect(idsOnPage()).toHaveLength(9);

    const file = answerFile(
      idsOnPage().map((id, index) => `${id} ${index < 2 ? 'reject' : 'keep'}`)
    );

    await calibrate(opened, `calibrate --answers ${file}`);

    expect(lineOf('word choice, real')).toContain('FAIL');
    expect(lineOf('word choice, real')).toContain('7 of 9');
    expect(lineOf('word choice, real')).toContain('fewer than 20');
  });
});

test('reads about 24,000 words of prose for wording, and no more', async () => {
  for (let index = 1; index <= 10; index += 1) {
    write(`wiki/flows/Long ${index}.md`, ['word '.repeat(3900)]);
  }

  commitToMain();

  const opened = openWorld();

  await calibrate(opened);

  const words = opened.calls
    .filter(({brief}) => brief === 'wording')
    .flatMap(({rows}) => rows as Chunk[])
    .filter(({path: file}) => file.startsWith('wiki/'))
    .reduce((sum, chunk) => sum + chunk.words, 0);

  expect(words).toBeGreaterThanOrEqual(24_000);
  expect(words).toBeLessThan(28_000);
});
