/** The test judge beside the first review: a weak test the pull request wrote is tightened in the one fix round, and any other verdict is only recorded. */
import {describe, expect, test} from 'vitest';
import {runDefaultFlow} from '../default-flow.js';
import {runFix} from '../fix.js';
import {unacceptedAuthored} from '../minor-rubric.js';
import type {CallResult} from '../model.js';
import {recheckFindings} from '../review-scope.js';
import {addFindings} from '../review.js';
import {runFlow} from '../run.js';
import type {FlowContext} from '../state.js';
import {runWorthiness} from '../worthiness-pass.js';
import {callResult} from './challenge-fixtures.js';
import {harness as defaultHarness} from './default-flow-harness.js';
import {treeWorld} from './fix-drop-world.js';
import {commits, fixer, flowContext} from './fix-world.js';
import {harness as specialistHarness} from './run-harness.js';

const TEST_FILE = 'src/c.ts';
const ARTIFACT = 'it passes when the code throws';

const routed = (
  route: string,
  {
    artifact = null,
    fullName = 'saves a row',
    signal = 's1',
  }: {artifact?: null | string; fullName?: string; signal?: string} = {}
): object => ({
  artifact,
  file: TEST_FILE,
  firstLine: 1,
  fullName,
  route,
  signal,
});

const WEAK = routed('fix', {artifact: ARTIFACT});
const TIGHTENED = {signal: 's2'};

const SIBLING = {fullName: 'refuses a bad row', signal: 's9'};

type Run = {
  /** What the last judgment says of each test it is asked about, by name. */
  answers?: Record<string, object>;
  /** What the fixer reports for the weak test. */
  disposition?: string;
  flow: 'default' | 'specialist';
  /** Each gate step's exit codes, in order. */
  gate?: Record<string, number[]>;
  /** The first judgment commits, moving HEAD. */
  isCommitting?: boolean;
  judgment?: Partial<CallResult>;
  /** What the route step answers, per call. */
  routes: object[][];
};

/** One audit whose first review raises a Minor in src/d.ts, the only file that holds the pull request's own lines. */
const audit = async ({
  answers = {},
  disposition = 'fixed',
  flow,
  gate = {},
  isCommitting = false,
  judgment = {},
  routes,
}: Run): Promise<{
  asked: string[];
  commitCount: number;
  context: FlowContext;
  stop: unknown;
}> => {
  const {context, steps} =
    flow === 'default' ?
      defaultHarness({})
    : specialistHarness({route: 'specialist'});
  const {effects, world} = treeWorld({gate, worthinessRoutes: routes});
  const asked: string[] = [];
  let isRaised = false;

  effects.files.set(
    '/machinery/.gaia/audit/prompts/worthiness.md',
    '{{VERDICT_FILE}} {{TESTS}}'
  );
  Object.assign(
    context,
    flowContext(
      effects,
      async (spec) => {
        asked.push(spec.resume === undefined ? spec.step : 'continued');

        if (spec.kind === 'worthiness') {
          if (isCommitting) world.head = 'moved';

          // Only a test the judge was asked about routes differently next.
          for (const [name, answer] of Object.entries(answers)) {
            if (spec.prompt.includes(`› ${name}`)) {
              world.worthinessRoutes[0] = (world.worthinessRoutes[0] ?? []).map(
                (stored) =>
                  'fullName' in stored && stored.fullName === name ?
                    answer
                  : stored
              );
            }
          }

          return callResult(judgment);
        }

        const weakAnswer =
          spec.resume === undefined ? disposition : 'cannot_fix';
        const isTightened =
          weakAnswer === 'fixed' &&
          context.state.findings.some(({testName}) => testName !== undefined);

        if (!isTightened) world.changed = [];

        fixer(world, effects, {
          changes: isTightened ? ['src/d.ts', TEST_FILE] : ['src/d.ts'],
          entries: context.state.findings.map(({file, id}) => ({
            changed_paths: file === TEST_FILE && !isTightened ? [] : [file],
            disposition: file === TEST_FILE ? weakAnswer : 'fixed',
            finding_class: `defect/${id}`,
            reason: 'gate: it breaks a check',
          })),
        })(spec);

        return callResult({});
      },
      {state: context.state}
    )
  );
  context.isUnacceptedAuthored = unacceptedAuthored(
    context,
    ({file}) => file === 'src/d.ts'
  );
  steps.runFix = runFix;
  steps.runWorthiness = runWorthiness;

  steps.runReview = async (reviewed, {step}) => {
    if (isRaised) return [];

    isRaised = true;

    return addFindings(reviewed, step, [
      {file: 'src/d.ts', line: 1, severity: 'Minor', summary: 'a small defect'},
    ]);
  };

  const stop = await (
    'runSpecialistFlow' in steps ?
      runDefaultFlow(context, steps)
    : runFlow(context, steps)).then(
    () => undefined,
    (error: unknown) => error
  );

  return {asked, commitCount: commits(world).length, context, stop};
};

const outcomes = ({state}: FlowContext): string[] =>
  state.findings.map(({file, outcome}) => `${file} ${outcome}`);

const rows = ({state}: FlowContext): string[] =>
  state.leftovers.map((row) => `${row.class} ${row.summary}`);

describe.each(['default', 'specialist'] as const)('in the %s audit', (flow) => {
  test("a weak test is tightened in the review's own fix round, and judged again", async () => {
    const {asked, commitCount, context, stop} = await audit({
      flow,
      routes: [
        [routed('evaluate')],
        [WEAK],
        [routed('evaluate', TIGHTENED)],
        [routed('keep', TIGHTENED)],
      ],
    });

    expect(stop).toBeUndefined();
    expect(outcomes(context)).toEqual(['src/d.ts fixed', 'src/c.ts fixed']);
    expect(commitCount).toBe(1);
    expect(asked.filter((step) => !step.startsWith('fix'))).toEqual([
      'test-judge',
      'worthiness',
    ]);
    expect(rows(context)).toEqual([]);
  });

  test('a delete verdict changes no file and is recorded for a person', async () => {
    const DELETE = routed('delete', {artifact: 'a copy'});
    const {asked, context, stop} = await audit({
      flow,
      routes: [[routed('evaluate')], [DELETE], [DELETE]],
    });

    expect(stop).toBeUndefined();
    expect(outcomes(context)).toEqual(['src/d.ts fixed']);
    expect(asked).not.toContain('worthiness');
    expect(rows(context)).toEqual(['worthiness/delete saves a row: a copy']);
  });

  test.each(['cannot_fix', 'disputed'])(
    'a weak test the fixer answers %s is one recorded row, and never parks',
    async (disposition) => {
      const {asked, context, stop} = await audit({
        disposition,
        flow,
        routes: [[WEAK], [WEAK]],
      });

      expect(stop).toBeUndefined();
      expect(outcomes(context)).toEqual([
        'src/d.ts fixed',
        'src/c.ts recorded',
      ]);
      expect(asked.every((step) => step.startsWith('fix'))).toBe(true);
      expect(rows(context)).toEqual([
        `worthiness/fix saves a row: ${ARTIFACT}`,
      ]);
    }
  );

  test('a tightened test that is still weak is not reported as fixed', async () => {
    const STILL = routed('fix', {artifact: 'still hollow', ...TIGHTENED});
    const {context} = await audit({
      flow,
      routes: [[WEAK], [routed('evaluate', TIGHTENED)], [STILL]],
    });

    expect(outcomes(context)).toEqual(['src/d.ts fixed', 'src/c.ts recorded']);
    expect(rows(context)).toEqual(['worthiness/fix saves a row: still hollow']);
  });

  describe('a fix that adds a second test and leaves the judged one unchanged', () => {
    test('keeps the finding fixed when the judge says the complaint is met', async () => {
      const {asked, context, stop} = await audit({
        answers: {'saves a row': routed('keep')},
        flow,
        routes: [
          [WEAK],
          [WEAK, routed('evaluate', SIBLING)],
          [WEAK, routed('keep', SIBLING)],
        ],
      });

      expect(stop).toBeUndefined();
      expect(asked.filter((step) => step === 'worthiness')).toHaveLength(1);
      expect(outcomes(context)).toEqual(['src/d.ts fixed', 'src/c.ts fixed']);
      expect(rows(context)).toEqual([]);
    });

    test('records the finding with the new reason when it is not met', async () => {
      const {context, stop} = await audit({
        answers: {'saves a row': routed('fix', {artifact: 'still hollow'})},
        flow,
        routes: [
          [WEAK],
          [WEAK, routed('evaluate', SIBLING)],
          [WEAK, routed('keep', SIBLING)],
        ],
      });

      expect(stop).toBeUndefined();
      expect(outcomes(context)).toEqual([
        'src/d.ts fixed',
        'src/c.ts recorded',
      ]);
      expect(rows(context)).toEqual([
        'worthiness/fix saves a row: still hollow',
      ]);
    });
  });

  test('a tightened test that fails a check costs the other fix nothing', async () => {
    const {asked, commitCount, context, stop} = await audit({
      flow,
      gate: {typecheck: [1]},
      routes: [[WEAK], [WEAK]],
    });

    expect(stop).toBeUndefined();
    expect(asked).toContain('continued');
    expect(outcomes(context)).toEqual(['src/d.ts fixed', 'src/c.ts recorded']);
    expect(commitCount).toBe(1);
  });

  test('a judge that fails leaves its tests unjudged and the run goes on', async () => {
    const UNJUDGED = [routed('evaluate')];
    const {context, stop} = await audit({
      flow,
      judgment: {isOk: false},
      routes: [UNJUDGED, UNJUDGED, UNJUDGED, UNJUDGED],
    });

    expect(stop).toBeUndefined();
    expect(outcomes(context)).toEqual(['src/d.ts fixed']);
    expect(context.state.testValue).toEqual({
      checked: 0,
      recorded: 0,
      unjudged: 1,
    });
  });

  test('a judge that changes the tree parks the run, and its head is not reviewed', async () => {
    const {context, stop} = await audit({
      flow,
      isCommitting: true,
      routes: [[routed('evaluate')]],
    });

    expect(stop).toMatchObject({
      message: 'the worthiness evaluator changed the tree',
      verdict: 'parked',
    });
    expect(context.state.reviewedHead).toBeUndefined();
  });
});

test('no later run is handed a weak test: its verdict waits in the ledger', async () => {
  const {context} = await audit({
    disposition: 'cannot_fix',
    flow: 'default',
    routes: [[WEAK], [WEAK]],
  });

  expect(recheckFindings(context.state.findings).map(({file}) => file)).toEqual(
    ['src/d.ts']
  );
});
