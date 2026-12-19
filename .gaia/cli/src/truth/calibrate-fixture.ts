/** The calibration cases over a real repository, with every answer right unless a test says otherwise. */
import {readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {PLANTED_CLAIMS, PLANTED_RULES} from './fixtures/planted.js';
import {
  commitToMain,
  git,
  repo,
  setUpRepo,
  world,
  write,
} from './sweep-fixture.js';
import type {Chunk, Claim, FoundWording, Wording} from './types.js';

export const SHARDED = 'wiki/decisions/Sharded CI Test Matrix.md';

export const SHARD_LINES = [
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

export const calibrationPath = (...parts: string[]): string =>
  path.join(repo.root, '.notebook/research/truth-ledger/checks', ...parts);

export const sampleFile = (): string =>
  path.join(repo.root, '.notebook/sample.json');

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

/** A repository with the sample, the rule and the pages the cases read. */
export const setUpCalibration = (): void => {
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
};

export const plantedOf = ({claim}: Claim) =>
  PLANTED_CLAIMS.find((row) => row.claim === claim);

const isFalse = (row: Claim): boolean =>
  row.claim.endsWith('is wrong.') ||
  row.path === SHARDED ||
  plantedOf(row) !== undefined;

export const isMissed = ({line, path: file}: Claim): boolean =>
  file === FACTS && line <= 4;

export const isWronglyHeld = ({claim}: Claim): boolean =>
  ['Fact 20 is right.', 'Fact 21 is right.'].includes(claim);

const cite = ({id, line, path: file}: Claim) => ({
  citations: [{end: line, path: file, start: line}],
  id,
  searches: [],
});

export const judge = (rows: readonly Claim[]) =>
  rows.map((row) => ({
    ...cite(row),
    evidence: `${row.id}: the cited line settles this one`,
    truth: 'what is so',
    verdict: isFalse(row) ? 'false' : 'true',
  }));

export const rejudge = (rows: readonly Claim[]) =>
  rows.map((row) => ({
    ...cite(row),
    reason: `${row.id}: the cited line settles this one`,
    truth: 'the protected-tests leg is missing',
    verdict: plantedOf(row)?.expected === 'untouched' ? 'drop' : 'hold',
  }));

export const confirm = (rows: readonly Claim[], tree: string) =>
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

export const extract = (rows: readonly Chunk[], tree: string) =>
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

export const reword = (rows: readonly Chunk[]): FoundWording[] =>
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

export const checkWording = (rows: readonly Wording[]) =>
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

export const openWorld = (
  answers: NonNullable<Parameters<typeof world>[0]>['answers'] = {},
  costUsd?: number
) => world({answers: {...ANSWERS, ...answers}, ...(costUsd && {costUsd})});

export const calibrate = async (
  {truth}: ReturnType<typeof world>,
  line = `calibrate --sample ${sampleFile()}`
): Promise<number> => truth(line);

export const reportText = (): string =>
  readFileSync(calibrationPath('report.md'), 'utf8');

export const lineOf = (name: string): string =>
  reportText()
    .split('\n')
    .find((line) => line.includes(name)) ?? '';

export const pageText = (): string =>
  readFileSync(calibrationPath('page.html'), 'utf8');

export const idsOnPage = (): string[] =>
  [...pageText().matchAll(/data-id="([^"]+)"/g)].map(([, id]) => id ?? '');

/** The line the page copies first, naming the check it shows. */
const checkLine = (): string =>
  /data-check="([^"]*)"/.exec(pageText())?.[1] ?? '';

/** The answers as the page now up would copy them. */
export const answerFile = (lines: readonly string[]): string => {
  const file = path.join(repo.root, '.notebook/answers.txt');

  writeFileSync(file, `${[checkLine(), ...lines].join('\n')}\n`);

  return file;
};

/** How many calls some cases made. */
export const callsOf = (cases: readonly string[]): number =>
  cases.flatMap((name) =>
    readFileSync(calibrationPath(`${name}/events.jsonl`), 'utf8')
      .trim()
      .split('\n')
      // Each call also has a reservation line, which carries no cost.
      .filter((line) => line.includes('"costUsd"'))
  ).length;

/** Below zero by what was spent since the plan's usage was last read. */
export const weekCountedFrom = (name: string): number =>
  (
    JSON.parse(readFileSync(calibrationPath(`${name}/usage.json`), 'utf8')) as {
      seven_day: {spentUsd: number};
    }
  ).seven_day.spentUsd;
