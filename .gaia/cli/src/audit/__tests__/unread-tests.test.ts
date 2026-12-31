/** Changed story files whose tests the merge gate could not read: fixed in the run, and never the end of a clean one. */
import {describe, expect, test, vi} from 'vitest';
import {auditFlow} from '../audit-flow.js';
import {parkOnLeftovers} from '../leftover-settle.js';
import type {AuditRecord} from '../record.js';
import {emptyAuditState} from '../state.js';
import type {AuditState} from '../state.js';
import {rerun, STANDING} from './accepted-park-world.js';
import {fail, fakeEffects, ok} from './fake-effects.js';
import type {FakeEffects} from './fake-effects.js';
import {
  finding,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';
import {RECORD} from './index-harness.js';
import {
  acceptStopping,
  github,
  parked,
  published,
  rerunAcceptedPark,
  stoppingFile,
} from './park-accept-world.js';
import {FOLDER, HEAD, isGh} from './publish-world.js';
import {audit, outcomes, routed} from './test-judge-world.js';
import {runAudit} from './test-rows-world.js';
import {
  planSinceCleanRecord,
  REASON,
  STORY,
  unreadFinding,
} from './unread-tests-world.js';

vi.mock(import('../default-flow.js'), async (importOriginal) => {
  const original = await importOriginal();

  return {
    ...original,
    // Without steps it is the call `auditFlow` makes: a flow that finds nothing.
    runDefaultFlow: async (context, steps) => {
      if (steps !== undefined) await original.runDefaultFlow(context, steps);
    },
  };
});

const unreadable = (file = STORY): object => ({
  file,
  isOldFormat: false,
  reason: `extract-test-signals: ${REASON.replace(STORY, file)}`,
});

describe.each(['default', 'light', 'specialist'] as const)(
  'in the %s audit',
  (flow) => {
    test('the first fix round rewrites the story, and the tests beside it are judged', async () => {
      const {asked, commitCount, context, stop} = await audit({
        flow,
        routes: [
          {tests: [routed('evaluate')], unreadable: [unreadable()]},
          {tests: [routed('keep')], unreadable: [unreadable()]},
          [routed('keep')],
        ],
      });

      expect(stop).toBeUndefined();
      expect(outcomes(context)).toEqual(['src/d.ts fixed', `${STORY} fixed`]);
      expect(commitCount).toBe(1);
      expect(asked).toContain('test-judge');
      expect(context.state.route).toBe(flow);
      expect(context.state.findings[1]?.failureScenario).toContain(REASON);
    });
  }
);

describe.each(['default', 'light', 'specialist'] as const)(
  'a story the %s audit fixed that is refused again',
  (flow) => {
    test('parks and is reported with the reason it is refused for now', async () => {
      const now = `${STORY}: its play function is a spread`;
      const {context, stop} = await audit({
        flow,
        routes: [
          {tests: [], unreadable: [unreadable()]},
          ...Array.from({length: 4}, () => ({
            tests: [],
            unreadable: [{file: STORY, isOldFormat: false, reason: now}],
          })),
        ],
      });
      const story = context.state.findings.find(
        ({source}) => source === 'unread-test'
      );

      expect(stop).toMatchObject({
        message: expect.stringContaining(now) as string,
        verdict: 'parked',
      });
      expect(story?.failureScenario).toContain(now);
      expect(story?.failureScenario).not.toContain(REASON);
    });
  }
);

test('a story whose fix needed more than its budget parks with the reason it is refused for', () => {
  const {call} = scriptedCalls([]);
  const context = flowContext(worldEffects(newWorld()), call);

  context.state.findings = [
    finding({file: STORY, outcome: 'scope-exceeded', source: 'unread-test'}),
  ];
  context.state.unreadTests = [
    {file: STORY, isOldFormat: false, reason: REASON},
  ];

  expect(() => parkOnLeftovers(context)).toThrow(REASON);
});

/** A whole audit whose flow finds nothing; `routes` holds each route step's result. */
const wholeAudit = async (
  routes: ReturnType<typeof ok>[],
  state: AuditState = emptyAuditState(),
  record?: Partial<AuditRecord>
): Promise<{effects: FakeEffects; stop: unknown}> => {
  const effects = fakeEffects({
    onRun: (call) => {
      if (call.command === 'ls' && record !== undefined) {
        return ok(`record-${HEAD}.json`);
      }

      if (call.args[1] === 'route') return routes.shift();

      return isGh(call, 'pr', 'view') ?
          ok(JSON.stringify({body: '', closingIssuesReferences: []}))
        : undefined;
    },
  });

  effects.files.set(
    '/machinery/.gaia/audit/prompts/review-brief.md',
    'Brief the review.'
  );

  if (record !== undefined) {
    effects.files.set(
      RECORD,
      JSON.stringify({
        audit_folder: '/audit',
        base: 'b'.repeat(40),
        driver: '/main/.gaia/cli/gaia',
        head: HEAD,
        pr: 12,
        reason: 'a break was left',
        route: 'default',
        route_reason: 'one review',
        schema: 1,
        verdict: 'parked',
        written_at: '2026-12-09T00:00:00.000Z',
        ...record,
      })
    );
  }

  const stop = await auditFlow({
    call: () => {
      throw new Error('no model call may run');
    },
    effects,
    options: {isSpecialist: false, mainRoot: '/main', pr: 12, root: '/x'},
    preflight: {
      auditFolder: FOLDER,
      base: 'b'.repeat(40),
      isEndedByAccept: false,
      machineryRoot: '/machinery',
      preAuditHead: HEAD,
      runFolder: '/main/.gaia/local/runs/feat/x',
    },
    state,
  } as unknown as Parameters<typeof auditFlow>[0]).then(
    () => undefined,
    (error: unknown) => error
  );

  return {effects, stop};
};

const unread = (...files: string[]): ReturnType<typeof ok> => ({
  ...ok(JSON.stringify({tests: [], unreadable: files.map(unreadable)})),
  exitCode: 4,
});

test("a break of an audit's own fix that an earlier run left at this head is held open, marked as carried in", async () => {
  const state = emptyAuditState();

  const {stop} = await wholeAudit([ok('[]'), ok('[]')], state, {
    findings: [
      {
        file: 'src/a.ts',
        fix_break: true,
        id: 'own-fix-review-1#1',
        outcome: 'recorded',
        severity: 'Minor',
        summary: 'the last row is gone',
      },
    ],
  });

  expect(stop).toBeUndefined();
  expect(state.findings).toMatchObject([
    {id: 'own-fix-review-1#1', isCarriedIn: true, outcome: 'open'},
  ]);
});

test('a run that cannot list the changed tests parks before the brief, saying what to do', async () => {
  const {effects, stop} = await wholeAudit([
    fail(
      'Worthiness presence gate: the classifier cannot run.\n\nNext step: install the dependencies.\n\nFailed: classifier, exit 3',
      3
    ),
  ]);

  expect(stop).toMatchObject({
    message:
      'the merge gate would refuse this pull request: the changed tests could not be listed. Failed: classifier, exit 3 Next step: install the dependencies.',
    verdict: 'parked',
  });
  expect(effects.files.get(`${FOLDER}/events.jsonl`)).not.toContain(
    'brief-sources'
  );
});

test('a changed-tests listing that fails in a run with a security finding names no file', async () => {
  const state = {
    ...emptyAuditState(),
    findings: [
      finding({
        file: 'src/login.test.ts',
        isFlaggedSecurity: true,
        isSecurity: true,
      }),
    ],
  };
  const {effects, stop} = await wholeAudit(
    [
      ok('[]'),
      fail('Failed: test-signal extractor, exit 1, src/login.test.ts: boom', 3),
    ],
    state
  );

  expect(stop).toMatchObject({
    message: `the merge gate would refuse this pull request: the changed tests could not be listed. The step's output is in ${FOLDER}/events.jsonl.`,
    verdict: 'parked',
  });
  expect(effects.files.get(`${FOLDER}/events.jsonl`)).toContain(
    'src/login.test.ts: boom'
  );
});

test('a run whose flow ended clean parks on a story still unread, and only counts one a security finding covers', async () => {
  const covered = 'src/login.stories.tsx';
  const state = {
    ...emptyAuditState(),
    findings: [
      finding({file: covered, isFlaggedSecurity: true, isSecurity: true}),
    ],
  };
  const {stop} = await wholeAudit(
    [unread(STORY, covered), unread(STORY, covered)],
    state
  );

  expect(stop).toMatchObject({
    message: `the merge gate would refuse this pull request: it cannot read the tests of 2 changed story files; ${REASON}; 1 recorded locally`,
    verdict: 'parked',
  });
});

test.each([
  {outcome: 'fixed' as const},
  {
    outcome: 'disputed' as const,
    refutation: {by: 'Requirements' as const, reason: 'the brief keeps it'},
  },
])(
  'a finding called $outcome reopens when its story still cannot be read',
  async (settled) => {
    const state = {
      ...emptyAuditState(),
      findings: [{...unreadFinding, ...settled}],
    };

    await wholeAudit([unread(STORY), unread(STORY)], state);

    expect(state.findings[0]?.outcome).toBe('open');
    expect(state.findings[0]?.refutation).toBeUndefined();
  }
);

test.each([
  [0, 'prose'],
  [1, 'delta'],
])(
  'a prose-only rerun with %i unread stories takes the %s tier',
  (unreadCount, tier) => {
    expect(planSinceCleanRecord(unreadCount).tier).toBe(tier);
  }
);

test('a run whose stories all read ends clean', async () => {
  const {stop} = await wholeAudit([unread(STORY), ok('[]')]);

  expect(stop).toBeUndefined();
});

test('the rerun after a cut-short park hands the story it cannot read to a fix', async () => {
  const {context, fixed} = await rerun([STANDING], {
    runPrReview: async ({state}) => {
      state.unreadTests = [{file: STORY, isOldFormat: false, reason: REASON}];

      return [];
    },
  });

  expect(fixed).toContain('unread-test#1');
  expect(outcomes(context)).toContain(`${STORY} fixed`);
});

/** One whole run, publish included, whose route steps answer `routes`. */
const publishedRun = async (
  routes: ReturnType<typeof ok>[]
): Promise<{effects: FakeEffects; exitCode: number}> => {
  const effects = fakeEffects({
    onRun: (call) => {
      if (call.args[1] === 'route') return routes.shift();

      if (call.args.join(' ').includes('print_child_settings')) {
        return ok('{"permissions":{}}\n');
      }

      // A HEAD git cannot read parks the run for another reason.
      if (call.command === 'git' && call.args.at(-1) === 'HEAD') {
        return ok(`${HEAD}\n`);
      }

      if (call.args.includes('--show-current')) return ok('feat/x\n');

      return (
          isGh(call, 'pr', 'view') &&
            call.args.some((argument) => argument.includes('closingIssues'))
        ) ?
          ok(JSON.stringify({body: '', closingIssuesReferences: []}))
        : github(call);
    },
  });

  effects.files.set(
    '/machinery/.gaia/audit/prompts/review-brief.md',
    'Brief the review.'
  );
  effects.files.set('/machinery/.claude/settings.json', '{}');

  return {effects, exitCode: await runAudit(effects, auditFlow)};
};

// `--undo` is the run putting the pull request back in draft.
const readyCalls = ({runs}: FakeEffects): number =>
  runs.filter(
    (call) => isGh(call, 'pr', 'ready') && !call.args.includes('--undo')
  ).length;

test.each([
  {
    isReady: 0,
    reason: REASON,
    routes: [unread(STORY), unread(STORY)],
    verdict: 'parked',
  },
  {isReady: 1, reason: '', routes: [ok('[]'), ok('[]')], verdict: 'clean'},
])(
  'a run that ends $verdict marks the pull request ready $isReady times',
  async ({isReady, reason, routes, verdict}) => {
    const {effects} = await publishedRun(routes);

    expect(readyCalls(effects)).toBe(isReady);

    const record = effects.files.get(
      `/main/.gaia/local/protected/audit/record-${HEAD}.json`
    );

    expect(record).toContain(`"verdict": "${verdict}"`);
    expect(record).toContain(reason);
  }
);

test('a run that a person’s accepts end parks on a story it cannot read', async () => {
  const effects = published(parked);
  const {run} = effects;

  acceptStopping(effects, HEAD, stoppingFile(effects).findings);
  effects.run = (command, args, options) =>
    args[1] === 'route' ? unread(STORY) : run(command, args, options);

  await expect(rerunAcceptedPark(effects)).rejects.toMatchObject({
    message: expect.stringContaining(REASON) as string,
    verdict: 'parked',
  });
});
