/** What CI found on the reviewed head joins the review's one fix round, in both audits. */
import {describe, expect, test} from 'vitest';
import {waitForCi} from '../ci.js';
import {runDefaultFlow} from '../default-flow.js';
import type {FixAbandoned} from '../fix-abandoned.js';
import {runFix} from '../fix.js';
import {fixRound} from '../run-repair.js';
import {runFlow} from '../run.js';
import type {Finding, FlowContext} from '../state.js';
import {harness as defaultHarness} from './default-flow-harness.js';
import {ok} from './fake-effects.js';
import {
  AUDIT,
  fixer,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';
import type {World} from './fix-world.js';
import {harness as specialistHarness} from './run-harness.js';

type Audit = {
  /** The class of the finding its review raises. */
  findingClass: string;
  prepare: () => {
    context: FlowContext;
    log: string[];
    run: () => Promise<void>;
  };
};

// The two steps under test; the rest of each flow stays scripted.
const realSteps = {runFix, waitForCi};

const audits: Record<string, Audit> = {
  default: {
    findingClass: 'defect/first-review#1',
    prepare: () => {
      const {context, log, steps} = defaultHarness({review: [{}]});

      return {
        context,
        log,
        run: async () => runDefaultFlow(context, {...steps, ...realSteps}),
      };
    },
  },
  specialist: {
    findingClass: 'defect/review#1',
    prepare: () => {
      const {context, log, steps} = specialistHarness({
        reviews: {review: [{}]},
      });

      return {
        context,
        log,
        run: async () => runFlow(context, {...steps, ...realSteps}),
      };
    },
  },
};

const checkRun = (name: string, state: string): string =>
  JSON.stringify({id: 1, name, state, url: ''});

// The base branch requires `build` and `test`. `build` fails on every commit of
// the pull request, and `waits` is what each CI wait exits with.
const world = (
  log: string[],
  {isRedOnBase, waits}: {isRedOnBase: boolean; waits: number[]}
): {effects: ReturnType<typeof worldEffects>; scripted: World} => {
  const scripted = newWorld();
  const effects = worldEffects(scripted);
  const {run, runAsync} = effects;

  effects.run = (command, args, options) => {
    const joined = args.join(' ');

    if (joined.includes('resolve_declared_required')) {
      return ok('["build", "test"]');
    }

    if (joined.startsWith('pr view')) return ok('main\n');

    if (joined.includes('/check-runs')) {
      const isBase = joined.includes('commits/heads/main/');
      const state = !isBase || isRedOnBase ? 'failure' : 'success';

      return ok(`${checkRun('build', state)}\n${checkRun('test', 'success')}`);
    }

    return run(command, args, options);
  };

  effects.runAsync = async (command, args, options) => {
    if (args[0]?.endsWith('pr-wait-merge.sh') !== true) {
      return runAsync(command, args, options);
    }

    log.push('ci');

    return {exitCode: waits.shift() ?? 0, stderr: '', stdout: ''};
  };

  return {effects, scripted};
};

test('a fix retried without a pre-existing finding still takes what CI found', async () => {
  const {context, steps} = defaultHarness({review: [{}]});
  const raised = (id: string, source: string): Finding =>
    ({id, notes: [], outcome: 'open', source}) as unknown as Finding;
  const preexisting = raised('security', 'review');
  const major = raised('major', 'review');
  const fromCi = raised('ci', 'ci');
  const tried: (readonly Finding[])[] = [];

  context.state.findings = [preexisting, major];

  await fixRound(
    {
      context,
      heldOut: [],
      steps: {
        ...steps,
        runFix: async (_context, _label, findings) => {
          tried.push(findings);
          const outcome = {
            after: 'a',
            before: 'a',
            heldOut: [],
            isCommitted: false,
          };

          if (tried.length > 1) return outcome;

          context.state.findings.push(fromCi);
          Object.assign(preexisting, {outcome: 'recorded', preexisting: {}});

          return {...outcome, abandoned: {} as FixAbandoned};
        },
      },
    },
    'round-1',
    [preexisting, major]
  );

  expect(tried[1]).toEqual([major, fromCi]);
});

describe.each(Object.entries(audits))(
  'the %s audit',
  (_name, {findingClass, prepare}) => {
    const start = (options: Parameters<typeof world>[1]) => {
      const {context, log, run} = prepare();
      const {effects, scripted} = world(log, options);
      const {call} = scriptedCalls([
        (spec) => {
          log.push('fixer');

          return fixer(scripted, effects, {
            entries: [findingClass, 'defect/ci#1'].map((name) => ({
              changed_paths: ['src/a.ts'],
              disposition: 'fixed',
              finding_class: name,
            })),
          })(spec);
        },
      ]);

      Object.assign(context, {call, effects});

      return {
        context,
        handed: (): string[] =>
          (
            JSON.parse(
              effects.files.get(`${AUDIT}/fix-1/dispositions.json`) ?? ''
            ) as {entries: {finding_class: string}[]}
          ).entries.map((entry) => entry.finding_class),
        order: () => log.filter((line) => line === 'ci' || line === 'fixer'),
        run,
      };
    };

    test('waits for CI before its fixer, and hands it what the review and CI found', async () => {
      const {context, handed, order, run} = start({
        isRedOnBase: false,
        waits: [4, 0],
      });

      await run();

      expect(order()).toEqual(['ci', 'fixer', 'ci']);
      expect(handed()).toEqual([findingClass, 'defect/ci#1']);
      expect(
        context.state.findings.map(({outcome, severity}) => [severity, outcome])
      ).toEqual([
        ['Major', 'fixed'],
        ['Critical', 'fixed'],
      ]);
    });

    test('hands its fixer no failure of the base branch, and does not end clean on it', async () => {
      const {handed, order, run} = start({isRedOnBase: true, waits: [4, 4]});

      await expect(run()).rejects.toMatchObject({
        message: expect.stringContaining(
          'build: it also fails on the base branch'
        ) as string,
        verdict: 'parked',
      });
      expect(order()).toEqual(['ci', 'fixer', 'ci']);
      expect(handed()).toEqual([findingClass]);
    });
  }
);
