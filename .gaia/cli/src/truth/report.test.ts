/** What the report says of a run's stored answers: the verdict on the bar, and the claims held false. */
import {expect, test} from 'vitest';
import {fakeEffects} from '../audit/__tests__/fake-effects.js';
import {buildReport} from './report.js';
import {writeAnswer, writeJson} from './run-store.js';

const RUN = '/ledger/runs/r1';
const CITED = {citations: [], searches: []};
const IDS = Array.from({length: 12}, (_item, index) => `T001-${index}`);

type Stage = {
  /** Answers unlike the stage's usual one, by claim. */
  answers?: Record<string, object>;
  missing?: string[];
  unanswered?: string[];
};

/** A finished run whose 12 claims both judges and the confirm step called false. */
const reportOf = (
  stages: Record<string, Stage>,
  extract: readonly unknown[] = []
): string => {
  const effects = fakeEffects({});
  const claims = IDS.map((id, index) => ({
    claim: id,
    id,
    kind: 'count',
    line: index + 1,
    path: 'wiki/concepts/A.md',
    stratum: 'concepts',
    surface: 'doc',
  }));

  const verdicts = {
    'confirm-prose': 'hold',
    'judge-prose': 'false',
    'rejudge-prose': 'hold',
    'second-prose': 'false',
  };

  writeJson(effects, `${RUN}/run.json`, {
    capUsd: 100,
    commit: 'c',
    id: 'r1',
    isJudgingExtracted: true,
    mode: 'full',
    secondShare: 0.2,
    seed: 1,
  });
  writeJson(effects, `${RUN}/start.json`, {
    extract,
    kept: [],
    recheck: claims,
    sampled: [],
    wording: [],
  });

  for (const [stage, verdict] of Object.entries(verdicts)) {
    const {answers = {}, missing = [], unanswered = []} = stages[stage] ?? {};

    writeJson(effects, `${RUN}/plan/${stage}.json`, [claims]);
    writeAnswer(effects, RUN, {
      batch: `${stage}-001`,
      missing,
      rows: IDS.filter((id) => ![...missing, ...unanswered].includes(id)).map(
        (id) => ({...CITED, id, reason: 'r', verdict, ...answers[id]})
      ),
      unanswered,
    });
  }

  return buildReport({
    children: new Set(),
    effects,
    mainRoot: '/repo',
    repoRoot: '/repo',
    runFolder: RUN,
  });
};

const [FIRST = '', SECOND = ''] = IDS;
const OPEN = 'no verdict on the bar while the run is unfinished';

test.each([
  ['every claim answered', {}, /below the bar$/m],
  [
    'claims the judges were closed without',
    {
      'confirm-prose': {missing: [FIRST]},
      'judge-prose': {missing: [FIRST]},
      'rejudge-prose': {missing: [FIRST]},
      'second-prose': {missing: [FIRST]},
    },
    /below the bar; claims closed without an answer, not in this figure: 1$/m,
  ],
  [
    'claims closed at two later steps',
    {
      'confirm-prose': {missing: [FIRST, SECOND]},
      'rejudge-prose': {missing: [SECOND]},
    },
    /below the bar; claims closed without an answer, not in this figure: 2$/m,
  ],
])('%s: the bar has its verdict', (_name, stages, wanted) => {
  expect(reportOf(stages)).toMatch(wanted);
  expect(reportOf(stages)).not.toContain(OPEN);
});

test.each(['judge-prose', 'second-prose', 'rejudge-prose', 'confirm-prose'])(
  'a row %s still owes leaves the bar without a verdict',
  (stage) => {
    expect(reportOf({[stage]: {unanswered: [FIRST]}})).toContain(OPEN);
  }
);

test('a claim closed at one step and open at the next is still open', () => {
  expect(
    reportOf({
      'confirm-prose': {unanswered: [FIRST]},
      'judge-prose': {missing: [FIRST]},
    })
  ).toContain(OPEN);
});

test('every claim held false is confirmed, dropped as needing no fix, or named as not settled', () => {
  const [amended = '', dropped = '', gone = '', unverifiable = ''] = IDS;
  const [missing = '', unanswered = ''] = IDS.slice(4);
  const report = reportOf({
    'confirm-prose': {
      answers: {
        [amended]: {verdict: 'amend'},
        [dropped]: {reason: 'it is true', verdict: 'drop'},
        [gone]: {gone: true, reason: 'it left the file', verdict: 'drop'},
        [unverifiable]: {
          reason: 'nothing settles it',
          unverifiable: true,
          verdict: 'drop',
        },
      },
      missing: [missing],
      unanswered: [unanswered],
    },
  });
  const sectionOf = (heading: string): string[] =>
    report.split(`## ${heading}\n\n`)[1]?.split('\n\n', 1)[0]?.split('\n') ??
    [];

  expect(sectionOf('Confirmed false, by kind')).toStrictEqual(['- count: 7']);
  expect(
    sectionOf('Held false, then dropped by the confirm step as needing no fix')
  ).toStrictEqual(['- claims: 1']);
  expect(
    sectionOf('Held false, then not settled by the confirm step')
  ).toStrictEqual([
    `- wiki/concepts/A.md:3: ${gone} (gone) it left the file`,
    `- wiki/concepts/A.md:4: ${unverifiable} (unverifiable) nothing settles it`,
    `- wiki/concepts/A.md:5: ${missing} (closed without an answer)`,
    `- wiki/concepts/A.md:6: ${unanswered} (no answer yet)`,
  ]);
});

test('a code bug the confirm step drops the sentence over is still to be filed', () => {
  const report = reportOf({
    'confirm-prose': {
      answers: {
        [FIRST]: {
          behavior_bug: true,
          reason: 'the code is wrong',
          verdict: 'drop',
        },
      },
    },
  });

  expect(report).toContain(
    `## Behavior bugs to file as issues\n\n- wiki/concepts/A.md:1: ${FIRST} the code is wrong\n`
  );
});

test('a file not read yet leaves the bar without a verdict', () => {
  const chunk = {
    end: 9,
    path: 'wiki/concepts/B.md',
    start: 1,
    stratum: 'concepts',
    words: 9,
  };

  expect(reportOf({}, [chunk])).toContain(OPEN);
});
