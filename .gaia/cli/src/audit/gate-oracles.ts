/** The specialist audit's advisory tools, run over the audited change. */
import path from 'node:path';
import {runBoundedAsync} from './bounded-run.js';
import {oracleOutcome} from './oracle-notice.js';
import type {FlowContext} from './state.js';
import {logEvent, timeStage} from './state.js';

const ORACLES_TIMEOUT_SECONDS = 1200;

const READ_STEPS_MILLISECONDS = 2000;

// By the names the script writes to its `steps` file.
const STEP_NAMES = new Map([
  ['advisories', 'Security scan'],
  ['knip', 'Knip'],
  ['react-doctor', 'React Doctor'],
]);

/**
 * Shows each tool as a step while the script runs, from the lines the script
 * writes as one starts and ends. The returned function ends the reading and
 * every step still open.
 */
const showToolSteps = (
  {effects, startStep}: Pick<FlowContext, 'effects' | 'startStep'>,
  stepsFile: string
): (() => void) => {
  if (startStep === undefined) return () => {};

  const running = new Map<string, () => void>();
  let readCount = 0;
  let cancelTimer: (() => void) | undefined;

  const isStopped = (): boolean => effects.isStopped?.() === true;

  const readSteps = (): void => {
    // What follows the last line break is a line still being written.
    const lines = (effects.readFile(stepsFile) ?? '').split('\n').slice(0, -1);

    for (const line of lines.slice(readCount)) {
      const [tool = '', event] = line.split(' ');
      const name = STEP_NAMES.get(tool);

      if (name !== undefined && event === 'start' && !running.has(tool)) {
        running.set(tool, startStep(name));
      }

      if (event === 'end') {
        running.get(tool)?.();
        running.delete(tool);
      }
    }

    readCount = lines.length;
  };

  const readLater = (): void => {
    cancelTimer = effects.setTimer(READ_STEPS_MILLISECONDS, () => {
      if (isStopped()) return;

      readSteps();
      readLater();
    });
  };

  readLater();

  return () => {
    cancelTimer?.();

    if (!isStopped()) readSteps();

    for (const endStep of running.values()) endStep();
  };
};

/**
 * Runs react-doctor, knip and the advisories over the audited change. The
 * table is advisory only: it is kept in the audit folder and never gates.
 */
export const runOracles = async (context: FlowContext): Promise<string> => {
  const script = path.join(
    context.machineryRoot,
    '.gaia/scripts/audit-frontend-oracles.sh'
  );
  const folder = path.join(context.auditFolder, 'oracles');
  const endToolSteps = showToolSteps(context, path.join(folder, 'steps'));
  const result = await timeStage(context, 'Oracles', async () =>
    runBoundedAsync(context, ORACLES_TIMEOUT_SECONDS, [
      'bash',
      script,
      '--root',
      context.root,
      '--base',
      context.base,
      '--out',
      folder,
    ])
  ).finally(endToolSteps);
  // A timeout or failure must not read as a clean run with nothing to report.
  const failure =
    result.exitCode === 0 ?
      []
    : [
        `The oracle script did not finish (exit ${result.exitCode}); an oracle it did not reach did not run.`,
      ];
  const table = [result.stdout.trim(), ...failure]
    .filter((part) => part !== '')
    .join('\n\n');

  // The script prints its table and never writes it, so this is its only copy.
  context.effects.mkdir(folder);
  context.effects.writeFile(path.join(folder, 'results.md'), `${table}\n`);
  context.state.oracles = oracleOutcome(table);
  logEvent(context, {exitCode: result.exitCode, kind: 'oracles'});

  return table;
};
