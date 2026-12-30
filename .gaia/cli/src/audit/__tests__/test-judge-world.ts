/** One audit with the test judge beside its first review, for the test-judge tests. */
import {runDefaultFlow} from '../default-flow.js';
import {runFix} from '../fix.js';
import {unacceptedAuthored} from '../minor-rubric.js';
import type {CallResult} from '../model.js';
import {addFindings} from '../review.js';
import {runFlow} from '../run.js';
import {TEST_VALUE_SOURCE} from '../state.js';
import type {FlowContext} from '../state.js';
import {runWorthiness} from '../worthiness-pass.js';
import {callResult} from './challenge-fixtures.js';
import {harness as defaultHarness} from './default-flow-harness.js';
import {fail, ok} from './fake-effects.js';
import {treeWorld} from './fix-drop-world.js';
import {commits, fixer, flowContext} from './fix-world.js';
import type {World} from './fix-world.js';
import {harness as specialistHarness} from './run-harness.js';

const TEST_FILE = 'src/c.ts';

export const ARTIFACT = 'it passes when the code throws';

export const routed = (
  route: string,
  {
    artifact = null,
    fullName = 'saves a row',
    isAuthored = true,
    judgedAt = null,
    signal = 's1',
    verdict,
  }: {
    artifact?: null | string;
    fullName?: string;
    isAuthored?: boolean;
    judgedAt?: null | string;
    signal?: string;
    verdict?: string;
  } = {}
): object => ({
  artifact,
  authored: isAuthored,
  file: TEST_FILE,
  firstLine: 1,
  fullName,
  judgedAt,
  route,
  signal,
  verdict:
    verdict ?? (['delete', 'fix', 'keep'].includes(route) ? route : null),
});

/** A stored verdict that the test the pull request wrote is weak. */
export const WEAK = routed('fix', {artifact: ARTIFACT});

type Run = {
  /** What the judge says of each test it is asked about, by name. */
  answers?: Record<string, object>;
  /** What the fixer reports for a weak test. */
  disposition?: string;
  flow: 'default' | 'light' | 'specialist';
  /** Each gate step's exit codes, in order. */
  gate?: Record<string, number[]>;
  /** The merge base's fix verifier has no weak-test check. */
  isBaseUnguarded?: boolean;
  /** The first review raises nothing. */
  isClean?: boolean;
  /** The first judgment commits, moving HEAD. */
  isCommitting?: boolean;
  /** The fixer reports the weak test `disputed` as polish, having edited its file anyway. */
  isEditedAsPolish?: boolean;
  /** The judge's verdicts cannot be recorded. */
  isRecordFailing?: boolean;
  judgment?: Partial<CallResult>;
  /** When a commit last changed the test's file. */
  lastCommitAt?: string;
  /** What the route step answers, per call. */
  routes: World['worthinessRoutes'];
  /** The files the undo of a weak test's fix changes. */
  undoneFiles?: string[];
};

// Only a weak test is ever answered anything but `fixed`.
const isEditing = (answer: string, isPolishEdit: boolean): boolean =>
  answer === 'fixed' || isPolishEdit;

const isHandedTo =
  (isLeftOut: boolean) =>
  ({source}: {source: string}): boolean =>
    !isLeftOut || source !== TEST_VALUE_SOURCE;

const reasonOf = (isPolishEdit: boolean): string =>
  isPolishEdit ? 'polish: a clearer assertion' : 'gate: it breaks a check';

/** One audit whose first review raises a Minor in src/d.ts, the only file that holds the pull request's own lines. */
export const audit = async ({
  answers = {},
  disposition = 'fixed',
  flow,
  gate = {},
  isBaseUnguarded = false,
  isClean = false,
  isCommitting = false,
  isEditedAsPolish = false,
  isRecordFailing = false,
  judgment = {},
  lastCommitAt,
  routes,
  undoneFiles = [],
}: Run): Promise<{
  asked: string[];
  commitCount: number;
  context: FlowContext;
  stop: unknown;
}> => {
  const {context, steps} =
    flow === 'default' ? defaultHarness({}) : specialistHarness({route: flow});
  const {effects, world} = treeWorld({
    gate,
    worthinessRoutes: routes,
    writerDelta: undoneFiles,
  });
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

  let isRaised = isClean;
  // A rerun is not handed a weak test the fixer was continued over.
  let isContinued = false;

  files.set(
    '/machinery/.gaia/audit/prompts/worthiness.md',
    '{{VERDICT_FILE}} {{TESTS}}'
  );
  files.set(
    '/machinery/.gaia/scripts/audit-fix-verify-tests-lib.sh',
    isBaseUnguarded ? '' : 'add_error weak-test-lost'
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
              const [next = []] = world.worthinessRoutes;

              if (Array.isArray(next)) {
                world.worthinessRoutes[0] = next.map((stored) =>
                  'fullName' in stored && stored.fullName === name ?
                    answer
                  : stored
                );
              }
            }
          }

          return callResult(judgment);
        }

        // The fixer undoes a weak test's fix when a check it broke continues it.
        const isFirstAnswer = spec.resume === undefined;
        const [weakAnswer, isPolishEdit] =
          isFirstAnswer ?
            [disposition, isEditedAsPolish]
          : ['cannot_fix', false];
        const isLeftOut = isContinued && isFirstAnswer;

        isContinued ||= !isFirstAnswer;

        const targets = context.state.findings
          .filter(isHandedTo(isLeftOut))
          .map(({file, id, source}) => {
            const isWeak = source === TEST_VALUE_SOURCE;
            const answer = isWeak ? weakAnswer : 'fixed';

            return {
              answer,
              file,
              id,
              isEdited: isEditing(answer, isPolishEdit),
            };
          });
        const changed = targets
          .filter(({isEdited}) => isEdited)
          .map(({file}) => file);

        world.changed = [];
        fixer(world, effects, {
          changes: [...new Set(['src/d.ts', ...changed])],
          entries: targets.map(({answer, file, id, isEdited}) => ({
            changed_paths: isEdited ? [file] : [],
            disposition: answer,
            finding_class: `defect/${id}`,
            ...(answer === 'fixed' ? {} : {reason: reasonOf(isPolishEdit)}),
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
