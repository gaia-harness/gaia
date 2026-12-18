/** What a rerun that a person's accepts end carries from the parked run's record. */
import {describe, expect, test} from 'vitest';
import {auditFlow} from '../audit-flow.js';
import {renderComment} from '../comment.js';
import type {AuditSummary} from '../comment.js';
import {publishVerdict} from '../publish.js';
import {REASON_TAGS} from '../reason-tags.js';
import type {RecordFinding} from '../record.js';
import type {AuditState, Leftover} from '../state.js';
import {emptyAuditState, PR_BODY_FILE} from '../state.js';
import {summary} from './comment-fixtures.js';
import {
  BASE,
  finding,
  parked,
  published,
  RECORDS,
  seedAccepts,
} from './park-accept-world.js';
import {
  contextFor,
  FOLDER,
  HEAD,
  summary as runSummary,
} from './publish-world.js';

const LEFTOVER: Leftover = {
  class: 'worthiness/deletion',
  line: 3,
  path: 'src/a.test.ts',
  summary: 'renders: asserts nothing',
  test: {fullName: 'renders', signal: 's1'},
};

// As a record from before rows named their test lists one.
const UNNAMED_LEFTOVER: Leftover = {
  class: 'worthiness/deletion',
  line: 9,
  path: 'src/a.test.ts',
  summary: 'an unnamed test that asserts nothing',
};

// The record of a park that ran every stage, with `findings` added and
// `leftovers` set, and the rerun that accepting the whole park ends.
// `interrupted` is what each run between the two held when it was interrupted.
const rerunOnAccepts = async (
  findings: readonly RecordFinding[],
  route = 'default',
  {
    interrupted = [],
    leftovers = [],
  }: {
    interrupted?: readonly Partial<AuditSummary>[];
    leftovers?: Leftover[];
  } = {}
): Promise<AuditState> => {
  const effects = published(parked);
  const recordFile = `${RECORDS}/record-${HEAD}.json`;
  const record = JSON.parse(effects.files.get(recordFile) ?? '{}') as {
    findings?: unknown[];
  };

  effects.files.set(
    recordFile,
    JSON.stringify({
      ...record,
      findings: [...(record.findings ?? []), ...findings],
      leftovers,
      route,
    })
  );

  for (const held of interrupted) {
    publishVerdict(
      contextFor(effects),
      runSummary({reason: 'rate limit', verdict: 'interrupted', ...held})
    );
  }

  seedAccepts(effects, HEAD, [1, 2]);

  const state = emptyAuditState();

  await auditFlow({
    call: () => {
      throw new Error('no model call may run');
    },
    effects,
    options: {
      isSpecialist: false,
      mainRoot: '/main',
      pr: 12,
      root: '/main/.claude/worktrees/x',
    },
    preflight: {
      auditFolder: FOLDER,
      base: BASE,
      isEndedByAccept: true,
      machineryRoot: '/machinery',
      preAuditHead: HEAD,
      runFolder: '/main/.gaia/local/runs/feat/x',
    },
    state,
  } as unknown as Parameters<typeof auditFlow>[0]);

  return state;
};

const SIBLING: RecordFinding = {
  file: 'src/other.ts',
  id: 'review#8',
  line: 7,
  outcome: 'recorded',
  severity: 'Major',
  sibling: true,
  summary: 'the twin reader dereferences a null id',
};

describe('a rerun on the accepted head', () => {
  test.each([
    ['recorded', 'default'],
    ['polish', 'default'],
    ['recorded', 'loop'],
  ] as const)(
    'lists a Major the parked run left %s, after a %s park',
    async (outcome, route) => {
      const state = await rerunOnAccepts([{...SIBLING, outcome}], route);

      expect(state.findings).toMatchObject([{id: 'review#8', outcome}]);
      expect(state.leftovers).toMatchObject([
        {class: `audit-${outcome}`, path: 'src/other.ts', severity: 'Major'},
      ]);
    }
  );

  test('lists a recorded Major the person accepted only as their accept', async () => {
    const [accepted] = parked.stoppingFindings;
    const state = await rerunOnAccepts([
      {
        ...SIBLING,
        file: accepted.file,
        severity: accepted.severity,
        summary: accepted.summary,
      },
    ]);

    expect(state.leftovers).toEqual([]);
  });

  test('keeps the parked run’s findings on the pull request’s description', async () => {
    const state = await rerunOnAccepts([
      {
        ...SIBLING,
        file: PR_BODY_FILE,
        summary: 'The body claims a compatible migration.',
      },
    ]);

    expect(state.findings).toMatchObject([
      {file: PR_BODY_FILE, id: 'review#8', outcome: 'recorded'},
    ]);
    expect(state.leftovers).toEqual([]);
  });

  test('keeps the requirement question of a disputed Minor in its row', async () => {
    const {findings, leftovers} = await rerunOnAccepts([
      {
        ...SIBLING,
        notes: ['dispute: the rows are read; brief: BRIEF-SILENT'],
        question: 'may old records be dropped?',
        severity: 'Minor',
      },
    ]);

    expect(leftovers).toMatchObject([
      {question: 'may old records be dropped?', tag: REASON_TAGS.outOfScope},
    ]);
    expect(
      renderComment(summary({findings, leftovers, verdict: 'clean'}))
    ).toContain('Unsettled: may old records be dropped?');
  });
});

describe('a run interrupted between the park and its accepts leaves the rerun what the park left standing', () => {
  const standing: RecordFinding[] = [
    {
      file: 'src/a.ts',
      id: 'review#5',
      line: 9,
      outcome: 'recorded',
      severity: 'Minor',
      summary: 'a recorded nit',
    },
    SIBLING,
    {
      file: PR_BODY_FILE,
      id: 'pr-review#1',
      outcome: 'recorded',
      severity: 'Minor',
      summary: 'the description names a removed flag',
    },
  ];

  // Every interruption, a signal or a rate-limited call, publishes what the run
  // held then: nothing until its stages start, then what they left so far.
  test.each<[string, ...Partial<AuditSummary>[]]>([
    ['before its brief is built', {}],
    ['in its stages', {findings: [finding({id: 'review#5', outcome: 'open'})]}],
    ['twice', {}, {findings: [finding({id: 'review#5', outcome: 'open'})]}],
    [
      'after its PR review replaced the description findings',
      {
        findings: [
          finding({
            file: PR_BODY_FILE,
            id: 'pr-review#2',
            outcome: 'recorded',
          }),
        ],
      },
    ],
  ])('%s', async (_name, ...interrupted) => {
    for (const route of ['default', 'loop']) {
      const state = await rerunOnAccepts(standing, route, {
        interrupted,
        leftovers: [LEFTOVER, UNNAMED_LEFTOVER],
      });

      const uninterrupted = await rerunOnAccepts(standing, route, {
        leftovers: [LEFTOVER, UNNAMED_LEFTOVER],
      });

      expect(state.findings).toEqual(uninterrupted.findings);
      expect(state.leftovers).toEqual(uninterrupted.leftovers);
      expect(
        state.leftovers.filter((entry) => entry.class === LEFTOVER.class)
      ).toEqual([LEFTOVER]);
    }
  });

  // Its own verdict refuses an accept of the older park, and its own findings
  // keep a later run from narrowing past them.
  test.each([
    ['a parked', parked, true],
    ['a clean', {verdict: 'clean'}, false],
  ] as const)(
    'its own verdict and findings replace %s record',
    (_name, earlier, isParkKept) => {
      const effects = published(earlier);

      publishVerdict(
        contextFor(effects),
        runSummary({
          findings: [finding({id: 'review#7', severity: 'Critical'})],
          verdict: 'interrupted',
        })
      );

      const record = JSON.parse(
        effects.files.get(`${RECORDS}/record-${HEAD}.json`) ?? '{}'
      ) as Record<string, unknown>;

      expect(record).toMatchObject({
        findings: [{id: 'review#7', severity: 'Critical'}],
        verdict: 'interrupted',
      });
      expect('park' in record).toBe(isParkKept);
    }
  );
});
