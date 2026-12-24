/**
 * Records the replay tapes on a machine that still has every audited head:
 *
 *   pnpm --dir .gaia/cli exec tsx src/audit-floor/build-tapes.ts \
 *     --runs test-fixtures/audit-floor/runs.json \
 *     --repository <git checkout> --machinery <revision> --out <folder> \
 *     [--findings <findings table>]
 *
 * `--runs` is a run table, whose fields `run-table.ts` describes. The tape set
 * in `--out` is replaced once every run is recorded. Needs git 2.41 or newer.
 * Without `--findings` the tapes hold no security
 * history, which is how the committed tapes are built from the committed
 * table. With the local findings table (a JSON array of `{run, security}`
 * rows), the runs that raised a security finding are recorded as the driver
 * saw them: those tapes are for the local security half and never committed.
 * Given a local run table that keeps each run's `tier`, they also carry the
 * live driver's tier, which the committed table leaves out.
 */
import {readFileSync} from 'node:fs';
import {parseArgs} from 'node:util';
import {recordTapes} from './record-tapes.js';
import {securityRunsOf} from './run-table.js';

const {values} = parseArgs({
  options: {
    findings: {type: 'string'},
    machinery: {type: 'string'},
    out: {type: 'string'},
    repository: {type: 'string'},
    runs: {type: 'string'},
  },
});
const {findings, machinery, out, repository, runs} = values;

if (
  machinery === undefined ||
  out === undefined ||
  repository === undefined ||
  runs === undefined
) {
  throw new Error(
    'usage: build-tapes.ts --runs <file> --repository <checkout> --machinery <revision> --out <folder> [--findings <file>]'
  );
}

const runTable: unknown = JSON.parse(readFileSync(runs, 'utf8'));

if (
  findings !== undefined &&
  !(
    Array.isArray(runTable) &&
    runTable.some(
      (run) => typeof run === 'object' && run !== null && 'tier' in run
    )
  )
) {
  process.stderr.write(
    `build-tapes: no run in ${runs} has a tier, so the security tapes will not carry the live driver's tier; pass a local run table that keeps it.\n`
  );
}

recordTapes({
  machinery,
  out,
  repository,
  runs: runTable,
  securityRuns:
    findings === undefined ? undefined : (
      securityRunsOf(JSON.parse(readFileSync(findings, 'utf8')))
    ),
});
