/**
 * Scores a scope rule against a label file, for the labels CI cannot hold:
 *
 *   pnpm --dir .gaia/cli exec tsx src/audit-floor/replay-cli.ts \
 *     --tapes <folder> --labels <file> [--rule driver|post-fix-anchor] \
 *     [--baseline <file>] [--machinery <checkout>]
 *
 * `--machinery` is the checkout whose machinery the replay reads, this one by
 * default. `--baseline` holds the drops already accepted, as
 * `test-fixtures/audit-floor/baseline.json` does; without one, none is. Prints
 * one JSON object: each run's planned tier, and its recorded tier where the
 * tape holds one, the rows the rule drops and how they differ from the
 * baseline, the rows reviewed only as a handed-on finding, any question a tape
 * could not answer, the rows raised in a run with no tape, and the taped
 * machinery files whose content in the checkout has changed since recording,
 * with a count of the driver's inline tier-plan scripts that have.
 * Exits 1 when the drops differ from the baseline, or when any of the last
 * three is non-empty: the first two leave rows unchecked, and the third means
 * the taped answers may lag the scripts.
 *
 * CI scores the committed tapes without the drift check: re-recording needs
 * every audited head in one machine's object store, and routine changes to
 * the taped scripts would otherwise fail CI with no fix there.
 */
import path from 'node:path';
import {parseArgs} from 'node:util';
import {
  baselineDifference,
  inlineScriptDrift,
  loadBaseline,
  loadLabels,
  loadMachineryDigests,
  loadTapes,
  machineryDrift,
} from './load.js';
import {inlineScriptDigests, scopeRuleSchema} from './replay.js';
import {scoreRule} from './score.js';
import {securityTraces} from './tape.js';

const {values} = parseArgs({
  options: {
    baseline: {type: 'string'},
    labels: {type: 'string'},
    machinery: {
      default: path.resolve(import.meta.dirname, '../../../..'),
      type: 'string',
    },
    rule: {default: 'driver', type: 'string'},
    tapes: {type: 'string'},
  },
});

if (values.tapes === undefined || values.labels === undefined) {
  throw new Error(
    'usage: replay-cli.ts --tapes <folder> --labels <file> [--rule driver|post-fix-anchor] [--baseline <file>] [--machinery <checkout>]'
  );
}

const rule = scopeRuleSchema.parse(values.rule);
const tapes = loadTapes(values.tapes);
const recorded = loadMachineryDigests(values.tapes);
const changedScripts = inlineScriptDrift(
  recorded,
  inlineScriptDigests(tapes, values.machinery)
);
const drift = [
  ...machineryDrift(recorded, values.machinery),
  ...(changedScripts > 0 ?
    [`${changedScripts} inline tier-plan script(s) in the driver`]
  : []),
];
const score = scoreRule(rule, {
  machinery: values.machinery,
  rows: loadLabels(values.labels),
  tapes,
});

const difference = baselineDifference(
  score.dropped,
  values.baseline === undefined ? [] : loadBaseline(values.baseline)[rule]
);

process.stdout.write(
  `${JSON.stringify(
    {
      ...score,
      ...difference,
      drift,
      rule,
      runs: score.runs.map(({plan, run}, index) => ({
        reason: plan.reason,
        recordedTier: tapes[index]?.recordedTier,
        run,
        tier: plan.tier,
      })),
    },
    undefined,
    2
  )}\n`
);

const SECURITY_FORM =
  'security tapes: --runs <local run table with tier> --findings <findings table>';
const COMMITTED_FORM =
  'committed tapes: --runs test-fixtures/audit-floor/runs.json';

// Tapes carrying the security history are re-recorded with the findings
// table, from the local run table that keeps the live driver's tier. Security
// tapes can carry no trace (a pull request's only security run was its last),
// so with none both forms are printed.
const recordForms =
  tapes.some((tape) => securityTraces(tape).length > 0) ?
    [SECURITY_FORM]
  : [COMMITTED_FORM, SECURITY_FORM];

if (drift.length > 0) {
  process.stderr.write(
    `replay-cli: taped machinery changed since recording (${drift.join(', ')}); record the tapes again on a machine holding every audited head with build-tapes.ts:\n  pnpm --dir .gaia/cli exec tsx src/audit-floor/build-tapes.ts <arguments> --repository <checkout> --machinery <revision> --out <tapes folder>\n  ${recordForms.join('\n  ')}\n`
  );
}

const problems = [
  ...difference.noLongerDropped,
  ...difference.notAccepted,
  ...drift,
  ...score.missing,
  ...score.untaped,
];

process.exitCode = problems.length > 0 ? 1 : 0;
