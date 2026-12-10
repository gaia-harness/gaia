/**
 * The local record of the diverted security findings a run left unfixed. Their
 * detail never reaches the PR or the public leftovers, so this file, in the
 * protected audit folder, is where a person finds them.
 */
import path from 'node:path';
import type {Effects} from './effects.js';
import {recordDirectory} from './record.js';
import type {Finding} from './state.js';

/** A diverted security finding the run did not fix. */
export const isUnfixedSecurity = (finding: Finding): boolean =>
  finding.isSecurity && finding.outcome !== 'fixed';

/** Writes `security-<pr>.json`, replacing an earlier run's, for this head. */
export const writeSecurityRecord = (
  {effects, mainRoot, pr}: {effects: Effects; mainRoot: string; pr: number},
  head: string,
  findings: readonly Finding[]
): void => {
  const unfixed = findings.filter(isUnfixedSecurity).map((finding) => ({
    failureScenario: finding.failureScenario,
    file: finding.file,
    id: finding.id,
    ...(finding.line === undefined ? {} : {line: finding.line}),
    outcome: finding.outcome,
    severity: finding.severity,
    summary: finding.summary,
  }));

  effects.writeFile(
    path.join(recordDirectory(mainRoot), `security-${pr}.json`),
    `${JSON.stringify({findings: unfixed, head, pr, schema: 1}, null, 2)}\n`
  );
};
