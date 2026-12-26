import type {FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {fakeEffects, ok} from './fake-effects.js';

export const NEW_HEAD = 'b'.repeat(40);

export const OLD_HEAD = 'a'.repeat(40);

export const MOVED_HEAD = 'c'.repeat(40);

const BRANCH = 'feat/x';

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
    const sha = /commits\/([0-9a-f]+)\//.exec(endpoint)?.[1] ?? '';

    if (!endpoint.endsWith('check-runs')) return heads[sha]?.statuses;

    reads.set(sha, (reads.get(sha) ?? 0) + 1);

    return (reads.get(sha) ?? 0) > 1 ?
        (pending[sha]?.shift() ?? heads[sha]?.runs)
      : heads[sha]?.runs;
  };
};

export const setup = (options: {
  /** Annotation titles by check run id. */
  annotations?: Record<number, string>;
  /** Every context the base branch declares; else `required` and GAIA-Audit. */
  declared?: string[];
  /** Where HEAD is, when not where the run's last fix left it. */
  headNow?: string;
  heads?: Heads;
  /** What `gh run view --json jobs` prints. */
  jobs?: string;
  laterRuns?: LaterRuns;
  /** What `gh run view --log-failed` prints. */
  log?: string;
  required?: string[];
  wait: {exitCode: number; stderr?: string};
}): {context: FlowContext; effects: FakeEffects} => {
  const readCheckRows = checkRowReader(
    options.heads ?? {},
    options.laterRuns ?? {}
  );
  const effects = fakeEffects({
    onRun: (call: RunCall) => {
      if (call.command === 'git') {
        return ok(
          call.args.includes('--show-current') ?
            `${BRANCH}\n`
          : `${options.headNow ?? NEW_HEAD}\n`
        );
      }

      if (call.command === 'gh' && call.args[0] === 'pr') return ok('main\n');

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

      if (call.args[0] === '-c') {
        return ok(
          JSON.stringify(
            options.declared ?? [
              ...(options.required ?? ['test']),
              'GAIA-Audit',
            ]
          )
        );
      }

      return call.args[0]?.endsWith('pr-wait-merge.sh') ?
          {
            exitCode: options.wait.exitCode,
            stderr: options.wait.stderr ?? '',
            stdout: '',
          }
        : ok();
    },
  });
  const context: FlowContext = {
    auditFolder: '/audit',
    base: 'base',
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
      fixes: [
        {
          after: NEW_HEAD,
          before: OLD_HEAD,
          isCommitted: true,
          label: 'round-1',
          outcome: 'committed',
          round: 1,
        },
      ],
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
