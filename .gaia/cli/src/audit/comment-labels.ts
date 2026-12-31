/**
 * The `New` or `Carried` label the summary's rows show on a rerun. Only a run planned on an earlier run's record (a narrow tier
 * that does not read the whole branch) can compare with it; any other run labels nothing. Also the source and path a finding line names.
 */
import path from 'node:path';
import type {RowLabel} from '../residue/left-row.js';
import type {LeftoverEntry} from '../residue/leftovers.js';
import type {AuditSummary} from './comment.js';
import {citedPath} from './repo-relative.js';
import {comparableFile} from './run-security.js';
import type {Finding} from './state.js';
import {
  isWeakTest,
  PR_BODY_FILE,
  SUITE_SOURCE,
  UNREAD_TEST_SOURCE,
} from './state.js';

// A finding stores no file as `''`, a leftover as `-`; one file can be cited
// under several spellings.
const seenAs = (file: string): string => comparableFile(file) || '-';

export const narrowPlan = (summary: Pick<AuditSummary, 'tier'>) =>
  (
    summary.tier === undefined ||
    summary.tier.tier === 'full' ||
    summary.tier.isWholeBranch === true
  ) ?
    undefined
  : summary.tier;

/**
 * A finding's label on a rerun: `Carried` when the earlier record holds its
 * id, none when only its file is there (the same problem may have moved, or a
 * different one sits in that file), `New` otherwise.
 */
export const findingLabel = (
  summary: Pick<AuditSummary, 'tier'>,
  finding: Partial<Pick<Finding, 'source'>> &
    Pick<Finding, 'file' | 'id' | 'trackedFile'>
): RowLabel | undefined => {
  const plan = narrowPlan(summary);

  if (plan === undefined) return undefined;
  if (finding.id !== '' && plan.priorFindings.some(({id}) => id === finding.id))
    return 'Carried';

  // A CI finding's file is a check's name, which `seenAs` would cut.
  const asSeen =
    finding.source === 'ci' ? (file: string): string => file : seenAs;
  const seen = new Set(
    [
      ...plan.priorFindings.map(({file}) => file),
      ...(plan.leftovers ?? []).map((leftover) => leftover.path),
    ].map((file) => asSeen(file))
  );
  const isFileSeen = [finding.file, finding.trackedFile ?? finding.file].some(
    (file) => seen.has(asSeen(file))
  );

  return isFileSeen ? undefined : 'New';
};

/**
 * A leftover's label on a rerun: an entry the earlier record left or found
 * too, or a test-value row the run started with, is `Carried`; one this run
 * settled from a finding takes that finding's label; any other is labelled by
 * its file, as a finding is.
 */
export const leftoverLabel = (
  summary: AuditSummary,
  entry: LeftoverEntry
): RowLabel | undefined => {
  const plan = narrowPlan(summary);

  if (plan === undefined) return undefined;

  const isSeedEntry = (plan.leftovers ?? []).some(
    (prior) =>
      prior.class === entry.class &&
      prior.path === entry.path &&
      prior.line === entry.line &&
      prior.summary === entry.summary
  );

  // A prose or settled run settles the earlier record's findings into rows without
  // raising them again, so a row the record's own finding names is carried.
  const isPriorFinding = plan.priorFindings.some(
    (prior) =>
      seenAs(prior.file) === seenAs(entry.path) &&
      (prior.line ?? 0) === entry.line &&
      prior.summary === entry.summary
  );

  // The run also starts from the newest record's test-value rows, and an
  // interrupted run's record is never the plan's.
  const isStartingRow = (summary.seededTestRows ?? []).some(
    (prior) =>
      prior.path === entry.path &&
      prior.test?.fullName === entry.test?.fullName &&
      prior.test?.signal === entry.test?.signal
  );

  if (isSeedEntry || isPriorFinding || isStartingRow) return 'Carried';

  const raised = summary.findings.find(
    (finding) =>
      (finding.file || '-') === entry.path &&
      (finding.line ?? 0) === entry.line &&
      finding.summary === entry.summary
  );

  return findingLabel(summary, raised ?? {file: entry.path, id: ''});
};

/** The step a finding came from, as a finding line's `source` field names it. */
export const sourceLabel = (source: string): string => {
  if (source.includes('fix-review')) return 'Fix review';
  if (source.startsWith('pr-review')) return 'PR review';
  if (source === 'ci') return 'CI';
  if (source === 'final-gate') return 'Final gate';
  if (source === SUITE_SOURCE) return 'Test suite';
  if (isWeakTest({source})) return 'Test value check';
  if (source === UNREAD_TEST_SOURCE) return 'Merge gate check';
  if (source.startsWith('security-test')) return 'Security test';
  if (source.endsWith('review')) return 'Review';

  return source;
};

/**
 * The path a finding line gives, which `/gaia-codify` offers as an example. The
 * description's name and a CI check's name are no paths, and reading either as
 * one would cut it at its first space. With no tracked file, a leading `a/` or
 * `b/` stays, since nothing shows it is a diff's and not a real folder.
 */
export const publicPath = (finding: Finding): string => {
  if (finding.file === PR_BODY_FILE || finding.source === 'ci') {
    return finding.file;
  }

  if (finding.trackedFile !== undefined) return finding.trackedFile;

  const named = citedPath(finding.file);

  return named === '' ? '' : path.posix.normalize(named);
};
