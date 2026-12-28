/** Running the audit gate's steps: in order, or side by side. */
import type {ProcessResult} from '../util/run-process.js';
import {unfinishedPark} from './audit-stop.js';
import {runBoundedAsync} from './bounded-run.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';

export type GateResult = {
  /** The failed step's own output, without that of a step run beside it. */
  failedLog?: string;
  failedStep?: string;
  isPassing: boolean;
  logFile: string;
  /** The steps that ran and passed, when the gate did. */
  passed?: readonly string[];
};

export type GateStep = {
  args: readonly string[];
  command: string;
  /** Added to the driver's environment for this step. */
  env?: Readonly<Record<string, string>>;
  /** A step run in this one's place, and judged instead, when `applies` matches this one's result. */
  fallback?: {applies: (result: ProcessResult) => boolean; step: GateStep};
  /** Keeps all of the step's stdout in the gate log, not only its end. */
  isLoggedWhole?: boolean;
  /** Whether a failure is run once more after the steps beside it end, and the second result judged: for a step that reads files one of them rewrites. */
  isRetriedAlone?: boolean;
  /** Whether a step that did not fail says it tested nothing, so it is logged as skipped. */
  isSkipped?: (result: ProcessResult) => boolean;
  /** Whether the result fails the step, and what to add to the log; else a non-zero exit fails it. Exit 75 parks before either. */
  judge?: (result: ProcessResult) => {isFailing: boolean; log: string};
  name: string;
  timeoutSeconds: number;
};

export type GateTier = 'final' | 'fix';

/**
 * A step, steps that run at the same time, none of which changes a tracked
 * file, or a function that gives either when `runSteps` reaches it: for a step
 * whose building has effects the steps before it must precede, or whose choice
 * depends on what they wrote.
 */
export type PlannedGateStep = (() => ReadyGateStep) | ReadyGateStep;

type ReadyGateStep = GateStep | {sideBySide: readonly GateStep[]};

const LOG_TAIL_CHARACTERS = 20_000;

// `pnpm pw` exits 75 when another run holds the Storybook lock, or when a
// Storybook server with no lock behind it is still listening: no test ran, so
// there is nothing for a repair to fix.
const parkOnRefusal = (step: GateStep, {exitCode}: ProcessResult): void => {
  if (exitCode === 75) {
    throw unfinishedPark(
      `final gate: ${step.name} was refused: another run was using this checkout's Storybook build, or a Storybook server was still listening`
    );
  }
};

type StepContext = Pick<FlowContext, 'auditFolder' | 'effects' | 'root'>;

type StepRun = {
  /** What the step's own judge threw, which stops the gate for that reason. */
  abandoned?: {error: unknown};
  isFailing: boolean;
  isSkipped: boolean;
  log: string;
  name: string;
};

const judgeStep = (step: GateStep, result: ProcessResult): StepRun => {
  const output = `${result.stdout.slice(step.isLoggedWhole ? 0 : -LOG_TAIL_CHARACTERS)}\n${result.stderr.slice(-LOG_TAIL_CHARACTERS)}\n===== ${step.name} exit ${result.exitCode}\n`;

  try {
    parkOnRefusal(step, result);

    const verdict = step.judge?.(result) ?? {
      isFailing: result.exitCode !== 0,
      log: '',
    };

    return {
      isFailing: verdict.isFailing,
      isSkipped: step.isSkipped?.(result) ?? false,
      // The judge's note goes last, since a repair reads the log's end.
      log: output + verdict.log,
      name: step.name,
    };
  } catch (error) {
    return {
      abandoned: {error},
      isFailing: true,
      isSkipped: false,
      log: output,
      name: step.name,
    };
  }
};

const commandLineOf = ({args, command}: GateStep): string =>
  [command, ...args].join(' ');

const runCommand = async (
  context: StepContext,
  step: GateStep
): Promise<ProcessResult> =>
  runBoundedAsync(context, step.timeoutSeconds, {
    argv: [step.command, ...step.args],
    env: step.env && {...process.env, ...step.env},
  });

const runStep = async (
  context: StepContext,
  step: GateStep
): Promise<StepRun> => {
  const result = await runCommand(context, step);

  if (!step.fallback?.applies(result)) return judgeStep(step, result);

  const {step: fallback} = step.fallback;
  const run = judgeStep(fallback, await runCommand(context, fallback));

  return {
    ...run,
    log: `===== ${fallback.name}: ${commandLineOf(fallback)}\n${run.log}`,
  };
};

const readySteps = (planned: PlannedGateStep): readonly GateStep[] => {
  const ready = typeof planned === 'function' ? planned() : planned;

  return 'sideBySide' in ready ? ready.sideBySide : [ready];
};

// The results come back in planned order. The log ends with the first failing
// step's output, since a repair reads its end.
const runTogether = async (
  context: StepContext,
  ready: readonly GateStep[],
  logFile: string
): Promise<StepRun[]> => {
  for (const step of ready) {
    context.effects.appendFile(
      logFile,
      `===== ${step.name}: ${commandLineOf(step)}\n`
    );
  }

  const runs = await Promise.all(
    ready.map(async (step) => runStep(context, step))
  );

  for (const [index, step] of ready.entries()) {
    if (step.isRetriedAlone && runs[index]?.isFailing) {
      // eslint-disable-next-line no-await-in-loop -- each rerun has the tree to itself
      runs[index] = await runStep(context, step);
    }
  }

  const failing = runs.filter((run) => run.isFailing);

  for (const run of [
    ...runs.filter((other) => !other.isFailing),
    ...failing.toReversed(),
  ]) {
    context.effects.appendFile(logFile, run.log);
  }

  return runs;
};

/**
 * Runs `steps` in order, logging each, and stops at the first that fails. Steps
 * that run side by side all finish; when several fail, the first in planned
 * order is the one that failed the gate.
 */
export const runSteps = async (
  context: StepContext,
  {
    label,
    logFile,
    steps,
    tier,
  }: {
    label: string;
    logFile: string;
    steps: readonly PlannedGateStep[];
    tier: 'suite' | GateTier;
  }
): Promise<GateResult> => {
  const passed: string[] = [];
  const skipped: string[] = [];

  for (const planned of steps) {
    // eslint-disable-next-line no-await-in-loop -- the tier stops at its first failing step
    const runs = await runTogether(context, readySteps(planned), logFile);
    const failed = runs.find((run) => run.isFailing);

    if (failed !== undefined) {
      logEvent(context, {failed: failed.name, kind: 'gate', label, tier});

      if (failed.abandoned !== undefined) throw failed.abandoned.error;

      return {
        failedLog: failed.log,
        failedStep: failed.name,
        isPassing: false,
        logFile,
      };
    }

    for (const run of runs) {
      (run.isSkipped ? skipped : passed).push(run.name);
    }
  }

  logEvent(context, {
    kind: 'gate',
    label,
    passed: passed.join(','),
    ...(skipped.length > 0 && {skipped: skipped.join(',')}),
    tier,
  });

  return {isPassing: true, logFile, passed};
};
