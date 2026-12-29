/** One audit with the test judge beside its first review, for the test-judge tests. */
import {runDefaultFlow} from '../default-flow.js';
import {runFix} from '../fix.js';
import {unacceptedAuthored} from '../minor-rubric.js';
import type {CallResult} from '../model.js';
import {addFindings} from '../review.js';
import {runFlow} from '../run.js';
import type {FlowContext} from '../state.js';
import {runWorthiness} from '../worthiness-pass.js';
import {callResult} from './challenge-fixtures.js';
import {harness as defaultHarness} from './default-flow-harness.js';
import {fail, ok} from './fake-effects.js';
import {treeWorld} from './fix-drop-world.js';
import {commits, fixer, flowContext} from './fix-world.js';
import {harness as specialistHarness} from './run-harness.js';

const TEST_FILE = 'src/c.ts';

export const ARTIFACT = 'it passes when the code throws';

export const routed = (
  route: string,
  {
    artifact = null,
    fullName = 'saves a row',
    judgedAt = null,
    signal = 's1',
  }: {
    artifact?: null | string;
    fullName?: string;
    judgedAt?: null | string;
    signal?: string;
  } = {}
): object => ({
  artifact,
  file: TEST_FILE,
  firstLine: 1,
  fullName,
  judgedAt,
  route,
  signal,
});

type Run = {
  /** What the judge says of each test it is asked about, by name. */
  answers?: Record<string, object>;
  flow: 'default' | 'specialist';
  /** The first judgment commits, moving HEAD. */
  isCommitting?: boolean;
  /** The judge's verdicts cannot be recorded. */
  isRecordFailing?: boolean;
  judgment?: Partial<CallResult>;
  /** When a commit last changed the test's file. */
  lastCommitAt?: string;
  /** What the route step answers, per call. */
  routes: object[][];
};

/** One audit whose first review raises a Minor in src/d.ts, the only file that holds the pull request's own lines. */
export const audit = async ({
  answers = {},
  flow,
  isCommitting = false,
  isRecordFailing = false,
  judgment = {},
  lastCommitAt,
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
  const {effects, world} = treeWorld({worthinessRoutes: routes});
  const {files, run} = effects;
  const asked: string[] = [];

  effects.run = (command, args, options) => {
    if (args.includes('log') && args.at(-1) === TEST_FILE && lastCommitAt) {
      return ok(`${Date.parse(lastCommitAt) / 1000}\n`);
    }

    return isRecordFailing && args[1] === 'record' ?
        fail('missing verdict', 1)
      : run(command, args, options);
  };

  let isRaised = false;

  files.set(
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

        world.changed = [];
        fixer(world, effects, {
          changes: ['src/d.ts'],
          entries: context.state.findings.map(({file, id}) => ({
            changed_paths: [file],
            disposition: 'fixed',
            finding_class: `defect/${id}`,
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

export const outcomes = ({state}: FlowContext): string[] =>
  state.findings.map(({file, outcome}) => `${file} ${outcome}`);

export const rows = ({state}: FlowContext): string[] =>
  state.leftovers.map((row) => `${row.class} ${row.summary}`);
