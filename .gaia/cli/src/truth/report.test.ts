/** What the report says of a run's stored answers: how far it got, and the claims held false. */
import {expect, test} from 'vitest';
import {fakeEffects} from '../audit/__tests__/fake-effects.js';
import {buildReport} from './report.js';
import {writeAnswer, writeJson} from './run-store.js';
import {STAGES} from './stage-plan.js';

const RUN = '/ledger/runs/r1';
const CITED = {citations: [], searches: []};
const IDS = Array.from({length: 12}, (_item, index) => `T001-${index}`);

type Stage = {
  /** Answers unlike the stage's usual one, by claim. */
  answers?: Record<string, object>;
  missing?: string[];
  unanswered?: string[];
};

/** A finished run whose 12 claims the judge and the confirm step called false. */
const reportOf = (
  stages: Record<string, Stage>,
  extract: readonly unknown[] = [],
  {isLookingTwice = false}: {isLookingTwice?: boolean} = {}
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
    ...(stages['wording-check'] && {'wording-check': 'keep'}),
    ...(isLookingTwice && {
      'rejudge-late-code': 'hold',
      'rejudge-late-prose': 'hold',
    }),
  };
  // Half the claims are repeated as code, so both repeat stages hold some.
  const planned: Record<string, typeof claims> = {
    'rejudge-late-code': claims.slice(6),
    'rejudge-late-prose': claims.slice(0, 6),
  };

  writeJson(effects, `${RUN}/run.json`, {
    capUsd: 100,
    commit: 'c',
    id: 'r1',
    isJudgingExtracted: true,
    isLookingTwice,
    mode: 'changes',
    seed: 1,
  });
  writeJson(effects, `${RUN}/start.json`, {
    extract,
    kept: [],
    recheck: claims,
    sampled: IDS.slice(0, 2),
    wording: [],
  });

  for (const [stage, verdict] of Object.entries(verdicts)) {
    const {answers = {}, missing = [], unanswered = []} = stages[stage] ?? {};
    const rows = planned[stage] ?? claims;

    writeJson(effects, `${RUN}/plan/${stage}.json`, [rows]);
    writeAnswer(effects, RUN, {
      batch: `${stage}-001`,
      missing,
      rows: rows
        .filter(({id}) => ![...missing, ...unanswered].includes(id))
        .map(({id}) => ({...CITED, id, reason: 'r', verdict, ...answers[id]})),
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
const OPEN = 'this run is unfinished';

const CLOSED = {
  gone: {gone: true, reason: 'it left the file', verdict: 'drop'},
  unverifiable: {
    reason: 'nothing settles it',
    unverifiable: true,
    verdict: 'drop',
  },
};

test.each([
  ['every claim answered', {}, [0, 0, 0]],
  [
    'a claim the judge was closed without',
    {
      'confirm-prose': {missing: [FIRST]},
      'judge-prose': {missing: [FIRST]},
      'rejudge-prose': {missing: [FIRST]},
    },
    [1, 0, 0],
  ],
  [
    'claims closed at two later steps',
    {
      'confirm-prose': {missing: [FIRST, SECOND]},
      'rejudge-prose': {missing: [SECOND]},
    },
    [2, 1, 1],
  ],
  [
    'claims the confirm step answered and left open, one of them not a sample',
    {
      'confirm-prose': {
        answers: {[FIRST]: CLOSED.gone, [IDS[5] ?? '']: CLOSED.unverifiable},
      },
    },
    [0, 2, 1],
  ],
])(
  '%s: a finished run counts what it left',
  (_name, stages, [closed, unsettled, sampledUnsettled]) => {
    const report = reportOf(stages);

    expect(report).toContain(
      `this run is finished; claims closed without an answer: ${closed}; claims held false and left unsettled: ${unsettled}\n`
    );
    expect(report).toContain(
      `Sampled claims held false and left unsettled, open ones included: ${sampledUnsettled}.`
    );
  }
);

test('the report states the catch rate, its sample and its margin', () => {
  expect(reportOf({})).toMatch(
    /confirmed about 71% .* on 50 claims .* 12 points either way/
  );
});

const STEPS = STAGES.filter((name) => name.endsWith('-prose'));

test.each(STEPS.filter((name) => name !== 'rejudge-late-prose'))(
  'a row %s still owes leaves the run unfinished',
  (stage) => {
    // No later step was asked about it either.
    const owing = STEPS.slice(STEPS.indexOf(stage)).map((name) => [
      name,
      {unanswered: [FIRST]},
    ]);

    expect(reportOf(Object.fromEntries(owing))).toContain(OPEN);
  }
);

test('a repeat of the second look still owed leaves the run unfinished', () => {
  const stages = {
    'rejudge-late-prose': {unanswered: [FIRST]},
    'rejudge-prose': {answers: {[FIRST]: {verdict: 'drop'}}},
  };

  expect(reportOf(stages, [], {isLookingTwice: true})).toContain(OPEN);
});

test.each([
  ['answered every claim', [], [], 0],
  ['was closed without some', [FIRST, SECOND], [IDS[11] ?? ''], 3],
])(
  'a repeat of the second look that %s: the report counts them apart from the claims without an answer',
  (_name, prose, code, count) => {
    const cleared = [...prose, ...code];
    const report = reportOf(
      {
        // Nothing asks it about a claim the second look cleared.
        'confirm-prose': {missing: cleared},
        'rejudge-late-code': {missing: code},
        'rejudge-late-prose': {missing: prose},
        'rejudge-prose': {
          answers: Object.fromEntries(
            cleared.map((id) => [id, {verdict: 'drop'}])
          ),
        },
      },
      [],
      {isLookingTwice: true}
    );

    expect(report).toContain(
      'this run is finished; claims closed without an answer: 0;'
    );
    expect(report).toContain(
      `claims whose repeat of the second look was closed without an answer, so the first answer stands: ${count}\n`
    );
  }
);

test('a rewording check still owed leaves the run unfinished', () => {
  const report = reportOf({'wording-check': {unanswered: [FIRST]}});

  expect(report).toContain(
    'this run is unfinished, with rewordings still to read or check'
  );
  expect(report).not.toContain('this run is finished');
});

test('a rewording closed without a check is counted and the run is not finished', () => {
  const report = reportOf({'wording-check': {missing: [FIRST, SECOND]}});

  expect(report).toContain('rewordings closed without a check: 2\n');
  expect(report).toContain('some rewordings were never checked');
  expect(report).not.toContain('this run is finished');
});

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

test('a file not read yet leaves the run unfinished', () => {
  const chunk = {
    end: 9,
    path: 'wiki/concepts/B.md',
    start: 1,
    stratum: 'concepts',
    words: 9,
  };

  expect(reportOf({}, [chunk])).toContain(OPEN);
});
