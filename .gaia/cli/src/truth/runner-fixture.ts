/** A world for the runner's tests: each call's answer is the test's to choose. */
import path from 'node:path';
import {fakeEffects, ok} from '../audit/__tests__/fake-effects.js';
import type {DetachedSpec} from '../audit/effects.js';
import type {Batch, RunContext} from './runner.js';

export const RUN = '/ledger/runs/r1';

export type Answer = {
  cost?: number;
  error?: string;
  hangs?: boolean;
  /** The API refused the call on a usage limit, worded as `error`. */
  isRefused?: boolean;
  /** The call exits cleanly and leaves no `out.json`. */
  isUnwritten?: boolean;
  rows?: unknown;
};

export const batch = (id: string, over: Partial<Batch> = {}): Batch => ({
  brief: 'judge',
  gate: (_asked, answer) =>
    Array.isArray(answer) ?
      {isOk: true, rejected: [], rows: answer}
    : {isOk: false, problem: 'not a list'},
  id,
  input: [{id}],
  model: 'sonnet',
  root: '/tree',
  stage: 'judge-prose',
  unitsOf: (rows) => rows.length,
  ...over,
});

type MarkedRow = {id: string; isBad?: boolean};

/** A batch whose answer may leave some of its rows marked bad. */
export const markedRows = (id: string, names: readonly string[]): Batch =>
  batch(id, {
    gate: (_asked, answer) => {
      if (!Array.isArray(answer)) return {isOk: false, problem: 'not a list'};

      const rows = answer as MarkedRow[];

      return {
        isOk: true,
        rejected: rows
          .filter(({isBad}) => isBad)
          .map((row) => ({id: row.id, problem: 'bad'})),
        rows: rows.filter(({isBad}) => !isBad),
      };
    },
    input: names.map((name) => ({id: name})),
  });

export const twoRows = (): Batch => markedRows('j-0', ['a', 'b']);

export const ids = (count: number) =>
  Array.from({length: count}, (_item, index) => `j-${index}`);

/** A world where each call writes `answers(id, attempt, asked)` and exits. */
export const world = (
  answers: (
    id: string,
    attempt: number,
    asked: readonly {id: string}[]
  ) => Answer,
  {window = ''}: {window?: string} = {}
) => {
  const attempts = new Map<string, number>();
  const live = {most: 0, now: 0};
  const effects = fakeEffects({
    onRun: ({args}) => (args.includes('windows') ? ok(window) : undefined),
    onSpawn: (spec: DetachedSpec, fake) => {
      const folder = path.dirname(spec.stdoutFile);
      const id = path.basename(path.dirname(folder));
      const attempt = (attempts.get(id) ?? 0) + 1;
      const asked = JSON.parse(
        fake.files.get(path.join(folder, 'in.json')) ?? '[]'
      ) as {id: string}[];
      const {
        cost = 0.1,
        error,
        hangs,
        isRefused,
        isUnwritten,
        rows = [],
      } = answers(id, attempt, asked);

      attempts.set(id, attempt);
      live.now += 1;
      live.most = Math.max(live.most, live.now);

      return {
        exited: new Promise((resolve) => {
          setTimeout(() => {
            live.now -= 1;

            if (hangs) {
              fake.advance(3_600_000);
              resolve({code: null, signal: 'SIGTERM'});

              return;
            }

            fake.files.set(
              spec.stdoutFile,
              JSON.stringify({
                is_error: error !== undefined,
                result: error ?? 'done',
                ...(isRefused && {
                  api_error: 'usage_limit_reached',
                  api_error_status: 429,
                  api_error_type: 'rate_limit_error',
                }),
                total_cost_usd: cost,
              })
            );

            if (!isUnwritten) {
              fake.files.set(
                path.join(folder, 'out.json'),
                JSON.stringify(rows)
              );
            }

            resolve({code: error === undefined ? 0 : 1, signal: null});
          }, 1);
        }),
        pid: 100,
      };
    },
  });

  effects.files.set('/repo/.gaia/cli/src/truth/briefs/judge.md', 'Judge.');

  const context: RunContext = {
    children: new Set(),
    effects,
    isPastProjection: false,
    limitUsd: 100,
    repoRoot: '/repo',
    runFolder: RUN,
    stages: () => [{id: 'judge-prose', priorRate: 0.001, totalUnits: 1000}],
  };

  return {attempts, context, effects, live};
};
