import type {FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {fakeEffects, ok} from './fake-effects.js';

export const NEW_HEAD = 'b'.repeat(40);

export const OLD_HEAD = 'a'.repeat(40);

export const MOVED_HEAD = 'c'.repeat(40);

/** The tip of the base branch, as the checks read names it. */
export const BASE_TIP = 'heads/main';

/** The commit the pull request starts from. */
export const MERGE_BASE = 'base';

const BRANCH = 'feat/x';

const COMMITTED_FIX: FlowContext['state']['fixes'][number] = {
  after: NEW_HEAD,
  before: OLD_HEAD,
  isCommitted: true,
  label: 'round-1',
  outcome: 'committed',
  round: 1,
};

type Heads = Record<string, {runs?: object[]; statuses?: object[]}>;

// Later reads of a head's check runs, one per read after the first.
type LaterRuns = Record<string, object[][]>;

const lines = (rows: object[] = []): string =>
  rows.map((row) => JSON.stringify(row)).join('\n');

// Answers a check-runs or statuses read; a head's check runs come from
// `laterRuns[sha]` on every read after its first.
const checkRowReader = (
  heads: Heads,
  laterRuns: LaterRuns
): ((endpoint: string) => object[] | undefined) => {
  const pending = Object.fromEntries(
    Object.entries(laterRuns).map(([sha, runs]) => [sha, [...runs]])
  );
  const reads = new Map<string, number>();

  return (endpoint) => {
    const sha =
      /commits\/(.+)\/(?:check-runs|statuses)$/.exec(endpoint)?.[1] ?? '';

    if (!endpoint.endsWith('check-runs')) return heads[sha]?.statuses;

    reads.set(sha, (reads.get(sha) ?? 0) + 1);

    return (reads.get(sha) ?? 0) > 1 ?
        (pending[sha]?.shift() ?? heads[sha]?.runs)
      : heads[sha]?.runs;
  };
};

// Answers a `gh pr` read: the failing count, its mergeability in turn, else the
// base branch.
const prReader = (
  mergeable: readonly string[] = ['MERGEABLE'],
  failingNow = ''
): ((args: readonly string[]) => string) => {
  const answers = [...mergeable];

  return (args) => {
    if (args[1] === 'checks') return failingNow;

    if (!args.includes('mergeable')) return 'main';

    return (answers.length > 1 ? answers.shift() : answers[0]) ?? '';
  };
};

// Answers the two reads of the wait script's library: what the base branch
// requires, and the runs of the workflows among it.
const requiredReader =
  ({
    declared,
    isStandIn = false,
    required = ['test'],
    requiredWorkflows = {},
  }: {
    declared?: string[];
    isStandIn?: boolean;
    required?: string[];
    requiredWorkflows?: Record<string, object[]>;
  }): ((args: readonly string[]) => string | undefined) =>
  (args) => {
    if (args.some((arg) => arg.includes('read_required_workflow_runs'))) {
      return args.includes(NEW_HEAD) ?
          lines(Object.values(requiredWorkflows).flat())
        : '';
    }

    return args[0] === '-c' ?
        [
          JSON.stringify(declared ?? [...required, 'GAIA-Audit']),
          isStandIn ? 'yes' : 'no',
          ...Object.keys(requiredWorkflows),
        ].join('\n')
      : undefined;
  };

export const setup = (options: {
  /** Annotation titles by check run id. */
  annotations?: Record<number, string>;
  /** Every context the base branch declares; else `required` and GAIA-Audit. */
  declared?: string[];
  /** What the failing count from `gh pr checks --required` prints. */
  failingNow?: string;
  /** Where HEAD is, when not where the run's last fix left it. */
  headNow?: string;
  heads?: Heads;
  /** GitHub offers the repository no required checks. */
  isStandIn?: boolean;
  /** The run made no fix, so it leaves the head it started on. */
  isUnfixed?: boolean;
  /** What `gh run view --json jobs` prints. */
  jobs?: string;
  laterRuns?: LaterRuns;
  /** What `gh run view --log-failed` prints. */
  log?: string;
  /** What `gh pr view --json mergeable` reads, in turn; the last one repeats. */
  mergeable?: string[];
  required?: string[];
  /** The runs of the workflows a ruleset requires, by workflow, on NEW_HEAD. */
  requiredWorkflows?: Record<string, object[]>;
  /** `laterExitCode` answers every wait after the first. */
  wait: {exitCode: number; laterExitCode?: number; stderr?: string};
}): {context: FlowContext; effects: FakeEffects} => {
  let waits = 0;
  const readCheckRows = checkRowReader(
    options.heads ?? {},
    options.laterRuns ?? {}
  );
  const headNow = options.headNow ?? (options.isUnfixed ? OLD_HEAD : NEW_HEAD);
  const readRequired = requiredReader(options);
  const readPr = prReader(options.mergeable, options.failingNow);
  const effects = fakeEffects({
    onRun: (call: RunCall) => {
      if (call.command === 'git') {
        return ok(
          call.args.includes('--show-current') ? `${BRANCH}\n` : `${headNow}\n`
        );
      }

      if (call.command === 'gh' && call.args[0] === 'pr') {
        return ok(`${readPr(call.args)}\n`);
      }

      if (call.command === 'gh' && call.args[0] === 'run') {
        if (call.args.includes('--json')) return ok(options.jobs ?? '');

        return ok(options.log ?? `${'line\n'.repeat(100)}boom`);
      }

      const annotated = /check-runs\/(\d+)\/annotations$/.exec(
        call.args[2] ?? ''
      )?.[1];

      if (annotated !== undefined) {
        return ok(options.annotations?.[Number(annotated)] ?? '');
      }

      if (call.command === 'gh') {
        return ok(lines(readCheckRows(call.args[2] ?? '')));
      }

      const required = readRequired(call.args);

      if (required !== undefined) return ok(required);

      if (!call.args[0]?.endsWith('pr-wait-merge.sh')) return ok();

      waits += 1;

      const {exitCode, laterExitCode = exitCode, stderr = ''} = options.wait;

      return {
        exitCode: waits === 1 ? exitCode : laterExitCode,
        stderr,
        stdout: '',
      };
    },
  });
  const context: FlowContext = {
    auditFolder: '/audit',
    base: MERGE_BASE,
    branch: BRANCH,
    briefFile: '/brief.md',
    call: async () => {
      throw new Error('no model call expected');
    },
    effects,
    hasRequirements: true,
    isMaintainerRepo: true,
    isUnattendedAutonomy: false,
    machineryRoot: '/machinery',
    mainRoot: '/main',
    pr: 7,
    preAuditHead: OLD_HEAD,
    root: '/tree',
    runFolder: '/run',
    state: {
      ...emptyAuditState(),
      fixes: options.isUnfixed ? [] : [COMMITTED_FIX],
    },
    temporaryRoot: '/tmp-root',
  };

  return {context, effects};
};

const keepTimer = (): void => {};

// Fires each sleep at once and records its length.
export const instantSleeps = (effects: FakeEffects): number[] => {
  const slept: number[] = [];

  effects.setTimer = (ms, callback) => {
    slept.push(ms);
    queueMicrotask(callback);

    return keepTimer;
  };

  return slept;
};
