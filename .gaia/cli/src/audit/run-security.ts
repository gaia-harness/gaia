/**
 * This run's security set, and the one rule every stage applies with it: a
 * finding in a file that holds a non-refuted security finding of this run is
 * security, whatever its reviewer's own `security` flag said. It keeps
 * findings marked security out of the public summary when another reviewer,
 * earlier or later in the run, reports the same issue without the flag. The
 * set is never carried to another run: a pull request that ever raised a
 * security finding is audited in full from then on (`security-seen.ts`).
 */
import path from 'node:path';
import {escapeRegExp} from '../util/escape-regexp.js';
import {citedPath} from './repo-relative.js';
import type {Finding, ModelCallRecord, Ruling} from './state.js';

/** The files of this run's security findings, or every file when one names none. */
export type RunSecuritySet = {files: ReadonlySet<string>; isEveryFile: boolean};

/**
 * A finding's file as findings compare it: the cited path (`citedPath`)
 * normalized, so `./src/a.ts`, `src//a.ts` and a diff's `b/src/a.ts` match
 * `src/a.ts`. A
 * real top-level `a/` or `b/` folder is stripped too.
 */
export const comparableFile = (file: string): string => {
  const named = citedPath(file);

  return named === '' ? '' : (
      path.posix
        .normalize(named)
        .replace(/^[ab]\//, '')
        .replace(/\/$/, '')
    );
};

/**
 * The file findings compare a finding by: the tracked file it names, else its
 * cited path normalized (`comparableFile`).
 */
export const findingFile = (
  finding: Pick<Finding, 'file' | 'trackedFile'>
): string => finding.trackedFile ?? comparableFile(finding.file);

/** The reviewer's own flag; a finding built without one counts its mark. */
export const isFlagged = (finding: Finding): boolean =>
  finding.isFlaggedSecurity ?? finding.isSecurity;

/** The set from this run's findings: each non-refuted flagged finding's file. */
export const runSecuritySet = (
  findings: readonly Finding[]
): RunSecuritySet => {
  const security = findings.filter(
    (finding) => isFlagged(finding) && finding.outcome !== 'refuted'
  );

  return {
    files: new Set(security.map((finding) => findingFile(finding))),
    // A security finding with no file cannot say which findings share its
    // file, so every finding counts as security for publication. So does any
    // security finding once a finding is `isUnlisted`: a listing failed during
    // the run, so a finding may name a security finding's file in another spelling.
    isEveryFile:
      security.length > 0 &&
      (security.some((finding) => findingFile(finding) === '') ||
        findings.some((finding) => finding.isUnlisted)),
  };
};

/** Whether `set` makes `finding` security, whatever its own flag says. */
export const isCoveredBy = (set: RunSecuritySet, finding: Finding): boolean =>
  set.isEveryFile || set.files.has(findingFile(finding));

/** Whether this run holds a security finding a later stage must not narrow around. */
export const holdsSecurity = (findings: readonly Finding[]): boolean =>
  runSecuritySet(findings).files.size > 0;

/** The findings the run's set neither covers nor carries the security mark for. */
export const clearOfSecurity = (findings: readonly Finding[]): Finding[] => {
  const set = runSecuritySet(findings);

  return findings.filter(
    (finding) => !finding.isSecurity && !isCoveredBy(set, finding)
  );
};

/**
 * A flagged security finding is never deferred: a deferred one flagged as security
 * reopens, so the security handling settles it.
 */
export const reopenDeferredSecurity = (finding: Finding): void => {
  if (finding.outcome !== 'deferred') return;

  finding.outcome = 'open';
  delete finding.deferral;
  delete finding.isQuestionCarried;
  delete finding.question;
  delete finding.unsettled;
  finding.notes.push('deferred, then flagged security: reopened');
};

/**
 * Sets each finding's mark, in place, to its own flag or the set's cover, and
 * returns them: a mark the set gave is taken back once the set no longer
 * covers the file. Applied as findings enter state, when the leftovers settle,
 * and again before publishing.
 */
export const markRunSecurity = <Marked extends Finding>(
  findings: Marked[],
  set: RunSecuritySet
): Marked[] => {
  for (const finding of findings) {
    finding.isSecurity = isFlagged(finding) || isCoveredBy(set, finding);

    // Only the finding's own flag reopens it: a cover a later refute ends would
    // leave it reopened, undeferred and settled as a residual.
    if (finding.isFlaggedSecurity === true) reopenDeferredSecurity(finding);
  }

  return findings;
};

/**
 * A requirement conflict the judge settled by precedence that `set` now
 * covers: it stands, since a security conflict is never settled that way. Read
 * from the set at each park, so a cover a later refute ends restores the
 * ruling, and the outcome stays disputed so no challenger or fixer takes it up.
 */
export const isSecurityHeldConflict = (
  finding: Finding,
  set: RunSecuritySet
): boolean =>
  finding.isPrecedenceSettled === true &&
  finding.outcome === 'disputed' &&
  (isFlagged(finding) || isCoveredBy(set, finding));

/** The ids of `findings` the set covers or that carry the security mark. */
const securityIds = (findings: readonly Finding[]): ReadonlySet<string> => {
  const set = runSecuritySet(findings);

  return new Set(
    findings
      .filter((finding) => finding.isSecurity || isCoveredBy(set, finding))
      .map((finding) => finding.id)
  );
};

/**
 * The rulings and call labels as the public comment shows them, by the
 * findings' final security marks: a ruling or a step label written before its
 * finding was marked security would otherwise publish its id, location and
 * reasoning.
 */
export const publicRunText = (
  rulings: readonly Ruling[],
  calls: readonly ModelCallRecord[],
  findings: readonly Finding[]
): {calls: ModelCallRecord[]; rulings: string[]} => {
  const ids = securityIds(findings);
  // A label names a finding by its whole id: `review#1` must not match inside
  // `review#10` or `fix-review#1`.
  const alternatives = [...ids].map(escapeRegExp).join('|');
  const idPattern =
    ids.size === 0 ?
      undefined
    : new RegExp(String.raw`(?<![\w#-])(${alternatives})(?![\w#-])`, 'g');

  return {
    calls: calls.map((call) =>
      idPattern === undefined ? call : (
        {...call, label: call.label.replace(idPattern, 'a security finding')}
      )
    ),
    rulings: rulings.map((ruling) =>
      ids.has(ruling.findingId) ? ruling.securityText : ruling.text
    ),
  };
};
