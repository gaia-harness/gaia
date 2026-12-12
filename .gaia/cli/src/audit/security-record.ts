/**
 * The local record of the diverted security findings a run left unfixed. Their
 * detail never reaches the PR or the public leftovers, so this file, in the
 * protected audit folder, is where a person finds them.
 */
import {z} from 'zod';
import path from 'node:path';
import type {Effects} from './effects.js';
import {recordDirectory} from './record.js';
import {isFlagged} from './run-security.js';
import type {Finding} from './state.js';
import {parseJson} from './step-helpers.js';

/**
 * A diverted security finding the run did not fix. A flagged one the
 * challenger refuted counts, so a person can check the refutation; a refuted
 * finding that was only marked by its file does not.
 */
export const isUnfixedSecurity = (finding: Finding): boolean =>
  finding.isSecurity &&
  finding.outcome !== 'fixed' &&
  (finding.outcome !== 'refuted' || isFlagged(finding));

/** An unfixed security finding the challenger did not refute. */
export const isStandingSecurity = (finding: Finding): boolean =>
  isUnfixedSecurity(finding) && finding.outcome !== 'refuted';

/** The security record's file name for `pr`. */
export const securityRecordName = (pr: number): string => `security-${pr}.json`;

// Loose, so an earlier entry is carried over with every field it holds.
const writtenRecordSchema = z.object({
  findings: z.array(
    z.looseObject({file: z.string(), id: z.string(), summary: z.string()})
  ),
});

const entryKey = ({
  file,
  id,
  summary,
}: {
  file: string;
  id: string;
  summary: string;
}): string => JSON.stringify([id, file, summary]);

/**
 * Writes `security-<pr>.json` for this head, replacing an earlier run's.
 * `isAdded` keeps the earlier entries ahead of these: a run cleared by accepts
 * holds only part of the accepted findings' detail. An earlier record that
 * cannot be parsed is then left as it is.
 */
export const writeSecurityRecord = (
  {
    effects,
    isAdded = false,
    mainRoot,
    pr,
  }: {effects: Effects; isAdded?: boolean; mainRoot: string; pr: number},
  head: string,
  findings: readonly Finding[]
): void => {
  const file = path.join(recordDirectory(mainRoot), securityRecordName(pr));
  const text = isAdded ? effects.readFile(file) : undefined;
  const earlier = writtenRecordSchema.safeParse(
    text === undefined ? {findings: []} : parseJson(text)
  );

  if (!earlier.success) return;

  const unfixed = findings.filter(isUnfixedSecurity).map((finding) => ({
    failureScenario: finding.failureScenario,
    file: finding.file,
    id: finding.id,
    ...(finding.line === undefined ? {} : {line: finding.line}),
    outcome: finding.outcome,
    severity: finding.severity,
    summary: finding.summary,
  }));

  const kept = new Set(earlier.data.findings.map(entryKey));
  const recorded = [
    ...earlier.data.findings,
    ...unfixed.filter((finding) => !kept.has(entryKey(finding))),
  ];

  effects.writeFile(
    file,
    `${JSON.stringify({findings: recorded, head, pr, schema: 1}, null, 2)}\n`
  );
};
