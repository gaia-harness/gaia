/** A run folder, its recorded rows and the records beside it, for the test-value row tests. */
import {expect} from 'vitest';
import {auditInRoot} from '../audit-in-root.js';
import {AuditStop} from '../audit-stop.js';
import type {AuditFlow} from '../session.js';
import type {Leftover} from '../state.js';
import type {NarrowPlan} from '../tier.js';
import {runWorthiness} from '../worthiness-pass.js';
import {fail, fakeEffects, ok} from './fake-effects.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {flowContext} from './fix-world.js';
import {BASE, github, OTHER_HEAD, RECORDS} from './park-accept-world.js';
import {FOLDER, HEAD} from './publish-world.js';

const RUN_FOLDER = '/main/.gaia/local/runs/feat/x';

export const RECORDED = `${RUN_FOLDER}/recorded-residuals.jsonl`;

export type CodeTest = {
  file: string;
  fullName: string;
  line: number;
  signal: string;
};

export const codeTest = (fields: Partial<CodeTest> = {}): CodeTest => ({
  file: 'a.test.ts',
  fullName: 'does a thing',
  line: 5,
  signal: 's1',
  ...fields,
});

// What the fake prune prints for a file whose signals it cannot read.
const unreadReport = (text: string): string => {
  const unread = text
    .split('\n')
    .filter((line) => line.startsWith('{"file"'))
    .map((line) => (JSON.parse(line) as CodeTest).file);

  return `${JSON.stringify({unread})}\n`;
};

export type World = {
  /** What the working tree holds; undefined when its signals cannot be read. */
  code: CodeTest[] | undefined;
  effects: FakeEffects;
  /** Where HEAD is, when not where the run left it. */
  headNow?: string;
  isPruneFailing: boolean;
  /** The prune step predates its report line, and drops what it cannot read. */
  isPruneOld: boolean;
  /** The tree holds an edit no commit does. */
  isTreeDirty: boolean;
  /** What the route step answers, per call. */
  routes: object[][];
};

export const recordedLine = (entry: CodeTest, reason: string): string =>
  JSON.stringify({
    file: entry.file,
    finding_class: 'holistic/unclassified',
    fullName: entry.fullName,
    line: entry.line,
    member: 'worthiness-evaluator',
    path: entry.file,
    reason,
    signal: entry.signal,
    source: 'worthiness',
  });

const isSameTest = (one: CodeTest, other: CodeTest): boolean =>
  one.file === other.file &&
  one.fullName === other.fullName &&
  one.signal === other.signal;

const BRANCH = 'feat/x';

const gitAnswer = (
  {args}: RunCall,
  {headNow = HEAD, isTreeDirty}: World
): ReturnType<typeof github> => {
  if (args.includes('diff')) return isTreeDirty ? fail('', 1) : ok();

  if (args.includes('--show-current')) return ok(`${BRANCH}\n`);

  return args.at(-1) === 'HEAD' ? ok(`${headNow}\n`) : undefined;
};

const fakePrune = (
  {code, effects, isPruneFailing, isPruneOld}: World,
  text: string | undefined
): ReturnType<typeof ok> => {
  // Both empty the file: an older step rewrote it in place, so a full disk
  // could cut the write short.
  if (isPruneFailing || isPruneOld) {
    if (text !== undefined) effects.files.set(RECORDED, '');

    return isPruneFailing ? fail('cannot prune', 3) : ok();
  }

  if (text === undefined) return ok('{"unread":[]}\n');

  if (code === undefined) return ok(unreadReport(text));

  const kept = text
    .split('\n')
    .filter((line) => line !== '')
    .flatMap((line) => {
      if (!line.startsWith('{"file"')) return [line];

      const row = JSON.parse(line) as CodeTest;
      const current = code.find((entry) => isSameTest(entry, row));

      return current === undefined ?
          []
        : [JSON.stringify({...row, line: current.line})];
    });

  effects.files.set(RECORDED, kept.map((line) => `${line}\n`).join(''));

  return ok('{"unread":[]}\n');
};

// The step script's own prune and settle are covered by worthiness-step.bats.
// This settle always appends, where the script's replaces a row at its line.
export const world = (): World => {
  const state: World = {
    code: [codeTest()],
    effects: fakeEffects({
      onRun: (call) => {
        const script = call.args[0] ?? '';

        if (call.command === 'ls' && call.args.at(-1) === RECORDS) {
          return ok(
            [...state.effects.files.keys()]
              .filter((file) => file.startsWith(`${RECORDS}/`))
              .map((file) => file.slice(RECORDS.length + 1))
              .join('\n')
          );
        }

        if (call.args.join(' ').includes('print_child_settings')) {
          return ok('{"permissions":{}}\n');
        }

        if (!script.endsWith('worthiness-step.sh')) {
          return call.command === 'git' ? gitAnswer(call, state) : github(call);
        }

        const option = (name: string): string =>
          call.args[call.args.indexOf(name) + 1] ?? '';
        const text = state.effects.files.get(RECORDED);

        if (call.args[1] === 'route') {
          return ok(JSON.stringify(state.routes.shift() ?? []));
        }

        if (call.args[1] === 'settle') {
          state.effects.files.set(
            RECORDED,
            `${text ?? ''}${recordedLine(
              {
                file: option('--file'),
                fullName: option('--full-name'),
                line: Number(option('--first-line')),
                signal: option('--signal'),
              },
              option('--reason')
            )}\n`
          );
        }

        return call.args[1] === 'prune' ? fakePrune(state, text) : ok();
      },
    }),
    isPruneFailing: false,
    isPruneOld: false,
    isTreeDirty: false,
    routes: [],
  };

  return state;
};

export const route = (
  entry: CodeTest,
  routed: string,
  artifact: string
): object => ({
  artifact,
  file: entry.file,
  firstLine: entry.line,
  fullName: entry.fullName,
  route: routed,
  signal: entry.signal,
});

/** One audit run of `flow`, returning its exit code. */
export const runAudit = async (
  effects: FakeEffects,
  flow: AuditFlow
): Promise<number> =>
  auditInRoot(effects, {
    flow,
    options: {
      driver: '/main/.gaia/cli/gaia',
      isKeepTemp: false,
      isLoop: false,
      isProgress: false,
      isSpecialist: false,
      mainDriver: '/main/.gaia/cli/gaia',
      mainRoot: '/main',
      pr: 12,
      root: '/tree',
    },
    preflight: {
      auditFolder: FOLDER,
      base: BASE,
      branch: BRANCH,
      machineryRoot: '/machinery',
      preAuditHead: HEAD,
      runFolder: RUN_FOLDER,
    } as Parameters<typeof auditInRoot>[1]['preflight'],
    temporaryRoot: '/audit-temp-root',
  });

/** One audit run of `flow`, returning the leftovers its record lists. */
export const audit = async (
  {effects}: World,
  flow: AuditFlow
): Promise<Leftover[]> => {
  await runAudit(effects, flow);

  const record = JSON.parse(
    effects.files.get(`${RECORDS}/record-${HEAD}.json`) ?? '{}'
  ) as {leftovers?: Leftover[]};

  // The next run reads this one's record from the head it moved off.
  effects.files.delete(`${RECORDS}/record-${HEAD}.json`);
  effects.files.set(
    `${RECORDS}/record-${OTHER_HEAD}.json`,
    JSON.stringify({...record, head: OTHER_HEAD})
  );
  effects.advance(1000);

  return record.leftovers ?? [];
};

export const worthinessPass: AuditFlow = async (session) =>
  runWorthiness(
    flowContext(session.effects as FakeEffects, session.call, {
      ...session.preflight,
      ...session.options,
      state: session.state,
    })
  );

export const parkEarly: AuditFlow = async () => {
  throw new AuditStop('parked', 'a confirmed Major was left open');
};

export const placed = (rows: readonly Leftover[]): string[] =>
  rows.map(
    ({class: rowClass, line, path, summary}) =>
      `${rowClass} ${path}:${line} ${summary}`
  );

export const FIRST_ROW =
  'worthiness/fix a.test.ts:5 does a thing: asserts nothing';

// The plan of a delta run that starts from the first run's record.
export const deltaFromFirst: NarrowPlan = {
  ancestor: OTHER_HEAD,
  isSpecialistSeed: false,
  leftovers: [
    {
      class: 'worthiness/fix',
      line: 5,
      path: 'a.test.ts',
      summary: 'does a thing: asserts nothing',
    },
  ],
  paths: ['a.test.ts'],
  priorFindings: [],
  reason: 'changes since ccccccccc',
  tier: 'delta',
};

/** A first run that records `does a thing` as a fix. */
export const recordedOnce = async (): Promise<World> => {
  const state = world();

  state.routes = [[route(codeTest(), 'fix', 'asserts nothing')]];
  expect(placed(await audit(state, worthinessPass))).toEqual([FIRST_ROW]);

  return state;
};
