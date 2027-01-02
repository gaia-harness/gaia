/** The specialist audit's advisory tools, run over the audited change. */
import path from 'node:path';
import {runBoundedAsync} from './bounded-run.js';
import {oracleOutcome} from './oracle-notice.js';
import {timeStep} from './progress-file.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';

const ORACLES_TIMEOUT_SECONDS = 1200;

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
  const result = await timeStep(context, 'Oracles', async () =>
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
  );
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
