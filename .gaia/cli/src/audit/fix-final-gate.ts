/**
 * The final tier of the gate with its repairs, each a fix of its own, and the
 * checks left to CI that a run can owe at its end.
 */
import path from 'node:path';
import {AuditStop} from './audit-stop.js';
import {MAX_GATE_REPAIRS} from './fix-gate-repairs.js';
import type {FixOutcome} from './fix.js';
import {runFix} from './fix.js';
import {runSteps} from './gate-steps.js';
import {e2eStep, runGate, unitStep} from './gate.js';
import {isPlaywrightOwed, isSuiteOwedHere} from './left-to-ci.js';
import {addFindings} from './review.js';
import type {Finding, FlowContext} from './state.js';
import {timeStage} from './state.js';
import {gitText} from './step-helpers.js';

/**
 * Runs, before the run ends, the checks that were left to CI and are owed again
 * (`isSuiteOwedHere`, `isPlaywrightOwed`); parks when one fails.
 */
export const runOwedChecks = async (context: FlowContext): Promise<void> => {
  const steps = [
    ...(isSuiteOwedHere(context) ? [unitStep] : []),
    ...(isPlaywrightOwed(context) ? [e2eStep] : []),
  ];

  if (steps.length === 0) return;

  context.stage?.('Checks');

  const {failedStep, isPassing} = await timeStage(context, 'Checks', async () =>
    runSteps(context, {
      label: 'owed-checks',
      logFile: path.join(context.auditFolder, 'gate-owed-checks.log'),
      steps,
      tier: 'final',
    })
  );

  if (!isPassing) {
    throw new AuditStop('parked', `final gate: ${failedStep ?? 'unknown'}`);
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
