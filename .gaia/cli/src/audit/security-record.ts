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
 * A disputed finding only another's words mark security. It is settled as an
 * unmarked one would be.
 */
export const isSettledByWordsAlone = (finding: Finding): boolean =>
  finding.isSecurityByWords === true && finding.outcome === 'disputed';

/**
 * A diverted security finding the run did not fix. A flagged one the
 * challenger refuted counts, so a person can check the refutation; a refuted
 * finding marked only by the run's security set does not, nor does one
 * `isSettledByWordsAlone`.
 */
export const isUnfixedSecurity = (finding: Finding): boolean =>
  finding.isSecurity &&
  finding.outcome !== 'fixed' &&
  !isSettledByWordsAlone(finding) &&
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
 * The findings `security-<pr>.json` holds that were not refuted; none when it is
 * absent or cannot be read.
 */
export const readStandingSecurity = ({
  effects,
  mainRoot,
  pr,
}: {
  effects: Pick<Effects, 'readFile'>;
  mainRoot: string;
  pr: number;
}): {file: string; id: string; summary: string}[] => {
  const file = path.join(recordDirectory(mainRoot), securityRecordName(pr));
  const record = writtenRecordSchema.safeParse(
    parseJson(effects.readFile(file) ?? '')
  );

  return record.success ?
      record.data.findings.filter((entry) => entry.outcome !== 'refuted')
    : [];
};

/**
 * Writes `security-<pr>.json` for this head, replacing an earlier run's.
 * `isAdded` keeps the earlier entries ahead of these: a run cleared by accepts
 * holds only part of the accepted findings' detail. An earlier record that
 * cannot be parsed is then left as it is, and this run's own findings go to
 * `security-<pr>.<time>.json` beside it.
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

  const unfixed = findings.filter(isUnfixedSecurity).map((finding) => ({
    failureScenario: finding.failureScenario,
    file: finding.file,
    id: finding.id,
    ...(finding.line === undefined ? {} : {line: finding.line}),
    outcome: finding.outcome,
    severity: finding.severity,
    summary: finding.summary,
  }));

  const write = (target: string, recorded: readonly object[]): void => {
    effects.writeFile(
      target,
      `${JSON.stringify({findings: recorded, head, pr, schema: 1}, null, 2)}\n`
    );
  };

  if (!earlier.success) {
    // The unreadable record stays for a person, and keeps later runs full.
    const stamp = effects.now().toISOString().replaceAll(':', '-');

    if (unfixed.length > 0) {
      write(file.replace(/\.json$/, `.${stamp}.json`), unfixed);
    }

    return;
  }

  const kept = new Set(earlier.data.findings.map(entryKey));

  write(file, [
    ...earlier.data.findings,
    ...unfixed.filter((finding) => !kept.has(entryKey(finding))),
  ]);
};
