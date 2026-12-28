import {numberStopping} from '../accept.js';
import type {StoppingFinding} from '../accept.js';
import {auditFlow} from '../audit-flow.js';
import type {AuditSummary} from '../comment.js';
import type {FindingThreads} from '../finding-threads.js';
import {PARK_COMMENT_MARKER} from '../publish-comments.js';
import {publishVerdict} from '../publish.js';
import {emptyAuditState} from '../state.js';
import type {AuditState, Finding} from '../state.js';
import {argvOf, fail, fakeEffects, ok} from './fake-effects.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {
  contextFor,
  FOLDER,
  HEAD,
  isGh,
  isSummaryWrite,
  summary,
} from './publish-world.js';

export const RECORDS = '/main/.gaia/local/protected/audit';

export const STOPPING = `${RECORDS}/stopping-12.json`;

export const OTHER_HEAD = 'c'.repeat(40);

export const BASE = 'b'.repeat(40);

/** The threads of a session whose test is not about them. */
export const quietThreads: FindingThreads = {
  answer: async () => {},
  postSummary: (_effects, {render}) => render(() => undefined).isWithheld,
  sync: async () => {},
};

export const finding = (overrides: Partial<Finding>): Finding => ({
  category: 'defect',
  failureScenario: 'a null id crashes the reader',
  file: 'src/a.ts',
  id: 'review#1',
  isSecurity: false,
  line: 3,
  notes: [],
  outcome: 'open',
  severity: 'Major',
  source: 'review',
  summary: 'the reader dereferences a null id',
  ...overrides,
});

export const github = (call: RunCall): ReturnType<typeof ok> | undefined => {
  if (isGh(call, 'repo', 'view')) return ok('o/r\n');

  if (isGh(call, 'pr', 'view')) return ok(`${HEAD}\n`);

  return undefined;
};

export const published = (overrides: Partial<AuditSummary>): FakeEffects => {
  const effects = fakeEffects({onRun: github});

  publishVerdict(contextFor(effects), summary(overrides));

  return effects;
};

export const isReferenceScan = (call: RunCall): boolean =>
  call.args.some((argument) => argument.endsWith('machine-local-ref-lib.sh'));

export const parkArguments = (effects: FakeEffects): readonly string[] =>
  effects.runs.find((run) =>
    run.args.some((argument) => argument.endsWith('autonomy-park.sh'))
  )?.args ?? [];

export const stoppingFile = (
  effects: FakeEffects
): {findings: StoppingFinding[]; head: string} =>
  JSON.parse(effects.files.get(STOPPING) ?? '{}') as {
    findings: StoppingFinding[];
    head: string;
  };

// Left open after the last stage, so accepting it all clears the head.
export const parked = {
  isEveryStageRun: true,
  reason: 'a confirmed Major was left open: review#2',
  stoppingFindings: [
    finding({id: 'review#2', severity: 'Major'}),
    finding({
      file: 'src/b.ts',
      id: 'review#1',
      isSecurity: true,
      severity: 'Critical',
      summary: 'the token is logged in plain text',
    }),
  ],
  verdict: 'parked',
} as const;

// A park comment 4242 from an earlier run, and a failing summary post: the
// failingPost-th (1-based).
export const failingSummaryPost = (
  isParkCommentUnchecked: boolean,
  failingPost: number
): FakeEffects => {
  let posts = 0;

  return fakeEffects({
    onRun: (call) => {
      if (
        isParkCommentUnchecked &&
        call.options?.input?.startsWith('**The audit stopped') === true
      ) {
        return {exitCode: 2, stderr: 'cannot scan', stdout: ''};
      }

      if (isGh(call, 'api', 'user')) return ok('someone\n');

      if (
        argvOf(call).some((argument) => argument.includes(PARK_COMMENT_MARKER))
      ) {
        return ok('4242\n');
      }

      if (isSummaryWrite(call)) {
        posts += 1;

        if (posts === failingPost) return fail('offline');
      }

      return github(call);
    },
  });
};

export const isParkCommentDeleted = (effects: FakeEffects): boolean =>
  effects.runs
    .map(argvOf)
    .some((argv) => argv.includes('repos/o/r/issues/comments/4242'));

export const acceptContext = (effects: FakeEffects) => ({
  base: BASE,
  effects,
  mainRoot: '/main',
  pr: 12,
});

/** Records a person's accept of each of `stopping` on `head`. */
export const acceptStopping = (
  effects: FakeEffects,
  head: string,
  stopping: readonly StoppingFinding[]
): void => {
  effects.files.set(
    `${RECORDS}/accept-${head}.json`,
    JSON.stringify({
      accepted: stopping.map((accepted) => ({
        at: '2026-12-08T00:00:00Z',
        // No impact of its own, so a reader falls back to the head's record.
        finding: {...accepted, impact: undefined},
        reason: `reason ${accepted.number}`,
      })),
      head,
      pr: 12,
      schema: 1,
    })
  );
};

export const seedAccepts = (
  effects: FakeEffects,
  head: string,
  numbers: readonly number[]
): void => {
  const stopping = numberStopping(parked.stoppingFindings);

  acceptStopping(
    effects,
    head,
    numbers.flatMap((number) => stopping[number - 1] ?? [])
  );
};

/** What an audit at `HEAD` over the park and accepts in `effects` holds. One the accepts do not end throws, with `state` filled so far. */
export const rerunAcceptedPark = async (
  effects: FakeEffects,
  state: AuditState = emptyAuditState()
): Promise<AuditState> => {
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
