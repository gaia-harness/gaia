import {afterEach, beforeEach, expect, test} from 'vitest';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {realEffects} from '../audit/effects.js';
import {execGaiaGit} from '../util/git-env.js';
import {caseFolder} from './calibration-cases.js';
import type {CaseName} from './calibration-cases.js';
import {knownClaims} from './calibration-grade.js';
import {projectFullRun} from './calibration-rates.js';
import {writeAnswer, writeJson} from './run-store.js';
import {removeRepo, repo, setUpRepo, write} from './sweep-fixture.js';

beforeEach(setUpRepo);

afterEach(removeRepo);

const put = (name: CaseName, file: string, value: unknown): void => {
  writeJson(realEffects, path.join(caseFolder(repo.root, name), file), value);
};

const answer = (
  name: CaseName,
  batch: string,
  rows: readonly unknown[]
): void => {
  writeAnswer(realEffects, caseFolder(repo.root, name), {
    batch,
    rows,
    unanswered: [],
  });
};

/** One accepted call of a stage: what it cost and how many units it did. */
type Spent = [stage: string, usd: number, units: number];

const spend = (name: CaseName, rows: readonly Spent[]): void => {
  const folder = path.relative(repo.root, caseFolder(repo.root, name));

  write(
    path.join(folder, 'events.jsonl'),
    rows.map(([stage, costUsd, units]) =>
      JSON.stringify({batch: `${stage}-001`, costUsd, isOk: true, stage, units})
    )
  );
};

type Known = {
  expected: 'false' | 'true';
  first: {soft?: boolean; verdict: string};
  rejudged?: 'drop' | 'hold';
  /** What the repeat of the second look said. */
  repeated?: 'drop' | 'hold';
};

const addOldCase = (
  name: 'old-e' | 'old-f',
  {
    claimCount,
    known,
    stratum,
    words,
  }: {claimCount: number; known: Known[]; stratum: string; words: number}
) => {
  const text = stratum === 'scripts' ? 'code' : 'prose';
  const claims = known.map(({expected}, index) => ({
    claim: `claim ${index}`,
    expected,
    id: `T000-00${index + 1}`,
    kind: 'behavior',
    line: index + 1,
    path: 'a.md',
    stratum,
    surface: 'doc',
  }));
  const answers = known.map(({first}, index) => ({
    citations: [],
    id: claims[index]?.id,
    searches: [],
    ...first,
  }));
  const saidOf = (look: 'rejudged' | 'repeated') =>
    known.flatMap(({[look]: verdict}, index) =>
      verdict === undefined ? [] : [{id: claims[index]?.id, verdict}]
    );
  const repeats = saidOf('repeated');
  const chunk = {end: 9, path: 'a.md', start: 1, stratum, words};

  put(name, 'run.json', {
    isJudgingExtracted: false,
    ...(repeats.length > 0 && {isLookingTwice: true}),
  });
  put(name, 'start.json', {extract: [chunk], recheck: claims, wording: []});
  put(name, 'plan/extract.json', [[chunk]]);
  answer(name, 'extract-001', [
    {
      claims: Array.from({length: claimCount}, () => ({line: 1, quote: 'q'})),
      path: 'a.md',
    },
  ]);
  put(name, `plan/judge-${text}.json`, [claims]);
  answer(name, `judge-${text}-001`, answers);

  for (const [stage, rows] of [
    [`rejudge-${text}`, saidOf('rejudged')],
    [`rejudge-late-${text}`, repeats],
  ] as const) {
    put(name, `plan/${stage}.json`, [rows]);
    answer(name, `${stage}-001`, rows);
  }

  return {claims, commit: 'c', extracted: []};
};

/** Projects a full run over a tree of 2,000 words of prose and 1,000 of code. */
const projectOverMain = () => {
  const tree = path.join(caseFolder(repo.root, 'main'), 'tree');
  const relative = path.relative(repo.root, tree);

  mkdirSync(tree, {recursive: true});
  write(path.join(relative, 'wiki/concepts/A.md'), ['word '.repeat(2000)]);
  write(path.join(relative, '.gaia/scripts/a.sh'), ['word '.repeat(1000)]);
  execGaiaGit(['init', '-q'], tree);
  execGaiaGit(['add', '-A'], tree);

  const context = {
    children: new Set<never>(),
    effects: realEffects,
    mainRoot: repo.root,
    repoRoot: repo.root,
    runFolder: '',
  };

  return projectFullRun(context, knownClaims(context));
};

test('a full run is projected from the measured rates and doubtful shares', () => {
  const runs = [
    addOldCase('old-e', {
      claimCount: 30,
      known: [
        // A known false is always doubtful, and says nothing about real text.
        {expected: 'false', first: {verdict: 'false'}, rejudged: 'hold'},
        {expected: 'true', first: {verdict: 'false'}, rejudged: 'hold'},
        {
          expected: 'true',
          first: {soft: true, verdict: 'true'},
          rejudged: 'drop',
        },
        {expected: 'true', first: {verdict: 'true'}},
        {expected: 'true', first: {verdict: 'true'}},
      ],
      stratum: 'concepts',
      words: 1000,
    }),
    addOldCase('old-f', {
      claimCount: 20,
      known: [
        // No second look was answered, so each is taken to be repeated.
        {expected: 'true', first: {verdict: 'unsure'}},
        {expected: 'true', first: {verdict: 'true'}},
      ],
      stratum: 'scripts',
      words: 500,
    }),
  ];

  writeJson(
    realEffects,
    path.join(caseFolder(repo.root, 'main'), '../sample.json'),
    {runs}
  );
  spend('old-e', [
    ['extract', 0.1, 1],
    ['judge-prose', 1, 5],
    ['rejudge-prose', 0.6, 3],
    ['confirm-prose', 0.8, 2],
  ]);
  spend('old-f', [
    ['extract', 0.2, 0.5],
    ['judge-code', 0.4, 2],
    ['rejudge-code', 0.1, 1],
  ]);
  spend('main', [
    ['wording', 2, 10],
    ['wording-check', 1, 20],
  ]);
  // Planted text is no measure of real text.
  spend('planted', [['wording', 99, 1]]);

  const stages = projectOverMain();

  expect(
    stages.map(({rate, stage, units}) => [
      stage,
      Number(units.toFixed(3)),
      rate === undefined ? undefined : Number(rate.toFixed(3)),
    ])
  ).toStrictEqual([
    ['extract', 3, 0.2],
    ['judge-prose', 72, 0.2],
    ['judge-code', 18, 0.2],
    ['rejudge-prose', 36, 0.2],
    // One of the two looked at again was not held false; the rate is the one it starts from.
    ['rejudge-late-prose', 18, 0.024],
    // Nothing was repeated, so 1 in 38 of those is added to the one held false.
    ['confirm-prose', 18.474, 0.4],
    ['rejudge-code', 9, 0.1],
    ['rejudge-late-code', 9, 0.024],
    ['confirm-code', 0.237, undefined],
    ['wording', 2.09, 0.2],
    ['wording-check', 4.18, 0.05],
  ]);
});

test('the share confirmed is counted from the repeats a calibration holds', () => {
  const known: Known[] = [
    {
      expected: 'true',
      first: {verdict: 'false'},
      rejudged: 'drop',
      repeated: 'hold',
    },
    {
      expected: 'true',
      first: {verdict: 'false'},
      rejudged: 'drop',
      repeated: 'drop',
    },
    {expected: 'true', first: {verdict: 'true'}},
    {expected: 'true', first: {verdict: 'true'}},
  ];
  const shape = {claimCount: 1, known, stratum: 'concepts', words: 1000};

  writeJson(
    realEffects,
    path.join(caseFolder(repo.root, 'main'), '../sample.json'),
    {runs: [addOldCase('old-e', shape), addOldCase('old-f', shape)]}
  );

  const confirm = projectOverMain().find(
    ({stage}) => stage === 'confirm-prose'
  );

  // One in four of the 72 claims, with no allowance beside it.
  expect(confirm).toStrictEqual({
    stage: 'confirm-prose',
    unit: 'claim',
    units: 18,
  });
});
