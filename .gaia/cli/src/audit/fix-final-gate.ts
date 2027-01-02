/**
 * The final tier of the gate with its repairs, each a fix of its own, and
 * Playwright when a run owes it at its end.
 */
import path from 'node:path';
import {AuditStop} from './audit-stop.js';
import {MAX_GATE_REPAIRS} from './fix-gate-repairs.js';
import type {FixOutcome} from './fix.js';
import {runFix} from './fix.js';
import {recordPlaywrightPass} from './gate-changes.js';
import {runSteps} from './gate-steps.js';
import {e2eStep, runGate} from './gate.js';
import {isPlaywrightOwed} from './left-to-ci.js';
import {announcedStage} from './progress-file.js';
import {addFindings} from './review.js';
import type {Finding, FlowContext} from './state.js';
import {gitText} from './step-helpers.js';

/**
 * Runs Playwright before the run ends when it is owed (`isPlaywrightOwed`);
 * parks when it fails. A later run's final tier runs it with no record of that.
 */
export const runOwedPlaywright = async (
  context: FlowContext
): Promise<void> => {
  if (!isPlaywrightOwed(context)) return;

  const {failedStep, isPassing} = await announcedStage(
    context,
    'Checks',
    async () =>
      runSteps(context, {
        label: 'owed-e2e',
        logFile: path.join(context.auditFolder, 'gate-owed-e2e.log'),
        steps: [e2eStep],
        tier: 'final',
      })
  );

  if (!isPassing) {
    throw new AuditStop('parked', `final gate: ${failedStep ?? 'unknown'}`);
  }

  recordPlaywrightPass(context);
};

/**
 * Runs `flow` and returns its answer. A park while Playwright is still owed says not every stage ran,
 * so that an accept of it reruns the later stages, the final gate among them,
 * rather than ending the next run.
 */
export const runKeepingPlaywrightOwed = async <Answer>(
  context: FlowContext,
  flow: (context: FlowContext) => Promise<Answer>
): Promise<Answer> => {
  try {
    return await flow(context);
  } catch (error) {
    if (context.state.isEveryStageRun && isPlaywrightOwed(context)) {
      context.state.isEveryStageRun = false;
    }

    throw error;
  }
};

/**
 * Runs the final tier; a failing step gets one repair (`maximumRepairs` in
 * all), each committed through a fix with its own fix tier. Still failing
 * parks; a refused step (exit 75) parks with no repair.
 */
export const repairFinalGate = async (
  context: FlowContext,
  maximumRepairs = MAX_GATE_REPAIRS
): Promise<FixOutcome> => {
  const before = gitText(context, 'rev-parse', 'HEAD');
  const repaired = new Set<string>();
  const heldOut: Finding[] = [];
  const repairs: Finding[] = [];
  let gate = await runGate(context, 'final', 'final-1');

  while (!gate.isPassing) {
    const failedStep = gate.failedStep ?? 'unknown';

    if (repaired.has(failedStep) || repaired.size >= maximumRepairs) {
      throw new AuditStop('parked', `final gate: ${failedStep}`);
    }

    repaired.add(failedStep);
    const [repair] = addFindings(context, 'final-gate', [
      {
        failure_scenario: `the final gate fails at its ${failedStep} step; the log is ${gate.logFile}, read its end`,
        file: '',
        severity: 'Major',
        summary: `the final gate fails at its ${failedStep} step`,
      },
    ]);

    if (repair !== undefined) {
      repairs.push(repair);
      repair.challenger = 'stands';
      repair.challengerText = 'a failing gate step is not challenged';
    }

    // eslint-disable-next-line no-await-in-loop -- the final tier reruns on the repair this fix commits
    const outcome = await runFix(context, 'final-gate', repair ? [repair] : []);

    heldOut.push(...outcome.heldOut);
    // eslint-disable-next-line no-await-in-loop -- the final tier reruns on the repair just committed
    gate = await runGate(context, 'final', `final-${repaired.size + 1}`);
  }

  // A step that now passes was repaired, whatever the fixer's own entry said.
  for (const finding of repairs.filter(
    (candidate) => candidate.outcome === 'open'
  )) {
    finding.outcome = 'fixed';
  }

  const after = gitText(context, 'rev-parse', 'HEAD');

  return {after, before, heldOut, isCommitted: after !== before};
};
