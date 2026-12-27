/**
 * The local record of the diverted security findings a run left unfixed. Their
 * detail never reaches the PR or the public leftovers, so this file, in the
 * protected audit folder, is where a person finds them.
 */
import {z} from 'zod';
import path from 'node:path';
import type {Effects} from './effects.js';
import {listRecords, recordDirectory} from './record.js';
import {
  findingFile,
  isFlagged,
  isTrackedSpelling,
  statedProblem,
} from './run-security.js';
import type {Finding} from './state.js';
import {PR_BODY_FILE} from './state.js';
import {parseJson} from './step-helpers.js';

/**
 * A disputed finding only another's words mark security. It is settled as an
 * unmarked one would be.
 */
export const isSettledByWordsAlone = (finding: Finding): boolean =>
  finding.isSecurityByWords === true && finding.outcome === 'disputed';

/**
 * A diverted security finding the run did not fix. A flagged one that was
 * refuted counts, so a person can check the refutation; a refuted finding
 * marked only by the run's security set does not, nor does one
 * `isSettledByWordsAlone`.
 */
export const isUnfixedSecurity = (finding: Finding): boolean =>
  finding.isSecurity &&
  finding.outcome !== 'fixed' &&
  !isSettledByWordsAlone(finding) &&
  (finding.outcome !== 'refuted' || isFlagged(finding));

/** An unfixed security finding that was not refuted. */
export const isStandingSecurity = (finding: Finding): boolean =>
  isUnfixedSecurity(finding) && finding.outcome !== 'refuted';

/**
 * A security finding this run recorded instead of parking on, since the merge
 * base is proven to have it already. One a later review reopened is not.
 */
export const isRecordedPreexisting = (finding: Finding): boolean =>
  finding.preexisting !== undefined && finding.outcome === 'recorded';

/** What every local security file says of a finding. */
export const recordedDetail = ({
  failureScenario,
  file,
  id,
  line,
  severity,
  summary,
}: Finding): Pick<
  Finding,
  'failureScenario' | 'file' | 'id' | 'line' | 'severity' | 'summary'
> => ({
  failureScenario,
  file,
  id,
  ...(line === undefined ? {} : {line}),
  severity,
  summary,
});

/** The security record's file name for `pr`. */
export const securityRecordName = (pr: number): string => `security-${pr}.json`;

// Loose, so an earlier entry is carried over with every field it holds.
const writtenRecordSchema = z.object({
  findings: z.array(
    z.looseObject({file: z.string(), id: z.string(), summary: z.string()})
  ),
});

type RecordedEntry = z.infer<typeof writtenRecordSchema>['findings'][number];

// A rerun can reuse the id of a security finding, which `record-<head>.json`
// leaves out, so an id alone does not tell two runs' findings apart. Any
// difference here keeps both entries: one too many is acceptable, a lost one is
// not.
const entryKey = ({
  failureScenario,
  file,
  id,
  line,
  outcome,
  raisedAt,
  severity,
  summary,
}: RecordedEntry): string =>
  JSON.stringify([
    id,
    file,
    line,
    raisedAt,
    severity,
    outcome === 'refuted',
    summary,
    failureScenario,
  ]);

/**
 * Where a finding stands and what it states, undefined when it names no file,
 * line, commit or problem: a caller must never take two undefined keys for one
 * finding. A line means the same place only in one commit. The file is compared
 * as cited and the line is not looked up. `dropRecordedReRaised` also checks
 * both; `writeSecurityRecord` is looser on purpose, since it does not run git.
 */
export const siteKey = ({
  file,
  line,
  raisedAt,
  summary,
}: {
  file: string;
  line?: unknown;
  raisedAt?: unknown;
  summary: string;
}): string | undefined => {
  const problem = statedProblem(summary);

  return (
      file === '' ||
        problem === '' ||
        // A review can give 0 when it has no line.
        typeof line !== 'number' ||
        line < 1 ||
        raisedAt === undefined ||
        raisedAt === ''
    ) ?
      undefined
    : JSON.stringify([file, line, raisedAt, problem]);
};

/**
 * The file a finding cites, or the pull request's description, and the problem
 * it states, as two runs' findings compare. Undefined when either is missing or
 * the file is not cited as tracked (`isTrackedSpelling`): nothing then shows
 * that two findings are one.
 */
export const problemKey = (
  finding: Pick<Finding, 'file' | 'isUnlisted' | 'summary' | 'trackedFile'>
): string | undefined => {
  const problem = statedProblem(finding.summary);
  const isExact = finding.file === PR_BODY_FILE || isTrackedSpelling(finding);

  return finding.file === '' || problem === '' || !isExact ?
      undefined
    : JSON.stringify([finding.file, problem]);
};

// Two entries are one finding only when they cite one file and line and state one
// problem: one line can hold two holes. A finding that cites no line, or states
// no problem, counts alone. Its id alone does not tell it apart (see `entryKey`).
const countProblems = (
  entries: readonly {
    failureScenario?: unknown;
    file: string;
    id: string;
    line?: unknown;
    raisedAt?: unknown;
    summary: string;
    trackedFile?: string;
  }[]
): number =>
  new Set(
    entries.map((entry) => {
      const alone = [entry.id, entry.raisedAt, entry.failureScenario];

      return JSON.stringify([
        findingFile(entry),
        // An older record can hold line 0 for none.
        Number(entry.line ?? 0) > 0 ? entry.line : alone,
        statedProblem(entry.summary) || alone,
      ]);
    })
  ).size;

// How many findings in the written record `file` carry a proof; 0 when it cannot
// be read.
const countRecordedProofs = (
  effects: Pick<Effects, 'readFile'>,
  file: string
): number => {
  const record = writtenRecordSchema.safeParse(
    parseJson(effects.readFile(file) ?? '')
  );

  return record.success ?
      countProblems(
        record.data.findings.filter((entry) => entry.proof !== undefined)
      )
    : 0;
};

/**
 * How many security findings were recorded since the merge base already has
 * them, and the local file with their detail and proof: a clean verdict would
 * otherwise hide that a person still has them to rule on. A run on accepts
 * starts without the findings its parked run recorded, so it counts the record
 * too. `securityRecord` is undefined when the run was interrupted or its publish
 * failed, even after the file was written: the line then names the proof files
 * each finding was kept in and counts this run's findings alone. On accepts, when
 * the earlier record cannot be read, `securityRecord` is the timestamped file
 * beside it, which holds this run's findings alone, so the count does too.
 */
export const preexistingLine = (
  {effects, mainRoot, pr}: {effects: Effects; mainRoot: string; pr: number},
  {accepted, findings}: {accepted: readonly unknown[]; findings: Finding[]},
  securityRecord: string | undefined
): string | undefined => {
  const found = countProblems(findings.filter(isRecordedPreexisting));
  const count =
    accepted.length > 0 && securityRecord !== undefined ?
      Math.max(found, countRecordedProofs(effects, securityRecord))
    : found;

  if (count === 0) return undefined;

  const location =
    securityRecord ??
    path.join(recordDirectory(mainRoot), `security-preexisting-${pr}-*.json`);

  return `${count} security ${count === 1 ? 'finding' : 'findings'} the merge base already has, recorded and not fixed: ${location}`;
};

const withheldSchema = z.object({
  head: z.string(),
  withheldProblems: z.array(z.string()),
});

/**
 * The `problemKey` of each finding the count of the park at `head` covers, less
 * those that have none; empty when its record does not say, as one an older
 * driver wrote.
 */
export const readWithheldProblems = (
  {
    effects,
    mainRoot,
    pr,
  }: {effects: Pick<Effects, 'readFile'>; mainRoot: string; pr: number},
  head: string
): string[] => {
  const file = path.join(recordDirectory(mainRoot), securityRecordName(pr));
  const record = withheldSchema.safeParse(
    parseJson(effects.readFile(file) ?? '')
  );

  return record.success && record.data.head === head ?
      record.data.withheldProblems
    : [];
};

/**
 * Writes `security-<pr>.json` for this head, replacing an earlier run's.
 * `isAdded` keeps the earlier entries ahead of these: a run cleared by accepts
 * holds only part of the accepted findings' detail. An earlier record that
 * cannot be read is then left as it is, and this run's own findings go to
 * `security-<pr>.<time>.json` beside it. This run's entry replaces an earlier one
 * with the same `entryKey`. An earlier entry whose file, line and stated problem
 * match a finding this run fixed is dropped when both lines were counted in one
 * commit. `withheldProblems` goes in beside the findings, for a rerun on accepts
 * (`readWithheldProblems`). Returns the file it wrote, or undefined when it wrote
 * none.
 */
export const writeSecurityRecord = (
  {
    effects,
    isAdded = false,
    mainRoot,
    pr,
    withheldProblems = [],
  }: {
    effects: Effects;
    isAdded?: boolean;
    mainRoot: string;
    pr: number;
    withheldProblems?: readonly string[];
  },
  head: string,
  findings: readonly Finding[]
): string | undefined => {
  const file = path.join(recordDirectory(mainRoot), securityRecordName(pr));
  const text = isAdded ? effects.readFile(file) : undefined;
  // `readFile` answers undefined for a file it cannot open too, so only the
  // folder's listing shows that there is no earlier record.
  const isAbsent =
    !isAdded ||
    (text === undefined &&
      listRecords({effects, mainRoot})?.includes(securityRecordName(pr)) ===
        false);
  const earlier = writtenRecordSchema.safeParse(
    isAbsent ? {findings: []} : parseJson(text ?? '')
  );

  const unfixed = findings.filter(isUnfixedSecurity).map((finding) => ({
    ...recordedDetail(finding),
    outcome: finding.outcome,
    ...(finding.raisedAt === undefined ? {} : {raisedAt: finding.raisedAt}),
    ...(isRecordedPreexisting(finding) ? {proof: finding.preexisting} : {}),
  }));

  const write = (target: string, recorded: readonly object[]): string => {
    effects.writeFile(
      target,
      `${JSON.stringify({findings: recorded, head, pr, schema: 1, ...(withheldProblems.length === 0 ? {} : {withheldProblems})}, null, 2)}\n`
    );

    return target;
  };

  if (!earlier.success) {
    // The unreadable record stays for a person, and keeps later runs full.
    const stamp = effects.now().toISOString().replaceAll(':', '-');

    return unfixed.length > 0 ?
        write(file.replace(/\.json$/, `.${stamp}.json`), unfixed)
      : undefined;
  }

  const current = new Set(unfixed.map((finding) => entryKey(finding)));
  // A rerun can raise a recorded problem under a new id and fix it.
  const fixed = new Set(
    findings
      .filter((finding) => finding.outcome === 'fixed')
      .map((finding) => siteKey(finding))
  );
  // A finding with no site matches none.
  fixed.delete(undefined);

  const carried = earlier.data.findings.filter(
    (entry) => !current.has(entryKey(entry)) && !fixed.has(siteKey(entry))
  );

  return write(file, [...carried, ...unfixed]);
};
