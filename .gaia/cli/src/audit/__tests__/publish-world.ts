import type {ProcessResult} from '../../util/run-process.js';
import type {AuditSummary} from '../comment.js';
import {createFindingThreads} from '../finding-threads.js';
import type {PublishContext} from '../publish.js';
import {emptyAuditState} from '../state.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {argvOf, isReviewPost, ok} from './fake-effects.js';

/** The audited head every publish fixture uses. */
export const HEAD = 'a'.repeat(40);

export const FOLDER = '/main/.gaia/local/runs/feat/x/audit/t';

export const DRIVER = '/main/.gaia/cli/gaia';

export const contextFor = (effects: FakeEffects): PublishContext => {
  const shared = {
    auditFolder: FOLDER,
    base: 'b'.repeat(40),
    machineryRoot: '/machinery',
    mainRoot: '/main',
    pr: 12,
    root: '/main/.claude/worktrees/x',
  };

  return {
    ...shared,
    driver: DRIVER,
    effects,
    run: {
      requested_audit: 'default',
      started_at: '2026-12-06T00:00:00.000Z',
    },
    threads: createFindingThreads({
      ...shared,
      calls: [],
      preAuditHead: HEAD,
      pullRequestId: 'PR',
      state: emptyAuditState(),
    }),
  };
};

export const summary = (
  overrides: Partial<AuditSummary> = {}
): AuditSummary => ({
  accepted: [],
  calls: [],
  ciNotOurs: [],
  findings: [],
  head: HEAD,
  isEveryStageRun: false,
  isSpecialistRequested: false,
  isUnattended: false,
  leftovers: [],
  pricedCalls: [],
  reason: '',
  requirements: [],
  route: 'specialist',
  routeReason: 'default',
  securityTests: [],
  sources: undefined,
  specialistAuditSignal: undefined,
  stoppingFindings: [],
  tests: [],
  testValue: undefined,
  verdict: 'clean',
  wallSeconds: 0,
  ...overrides,
});

export const isGh = (call: RunCall, ...head: string[]): boolean => {
  const [command, ...args] = argvOf(call);

  return command === 'gh' && head.every((part, index) => args[index] === part);
};

/** Whether a call posts the run's review or replaces its body. */
export const isSummaryWrite = (call: RunCall): boolean =>
  isReviewPost(call) ||
  (call.args.includes('PUT') &&
    call.args.some((argument) => /\/pulls\/\d+\/reviews\/\d+$/.test(argument)));

/** GitHub's answers for a pull request whose head is `prHead`. */
export const githubAt =
  (prHead: string) =>
  (call: RunCall): ProcessResult | undefined => {
    if (isGh(call, 'repo', 'view')) return ok('o/r\n');

    if (isGh(call, 'pr', 'view') && call.args.includes('headRefOid')) {
      return ok(`${prHead}\n`);
    }

    return undefined;
  };

/** The `--detail` the park script was handed, if it ran. */
export const parkDetail = (effects: FakeEffects): string | undefined => {
  const args = effects.runs.find((run) =>
    run.args.some((argument) => argument.endsWith('autonomy-park.sh'))
  )?.args;

  return args?.[args.indexOf('--detail') + 1];
};
