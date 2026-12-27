/**
 * This run's security set, and the one rule every stage applies with it: a
 * finding in a file that holds a non-refuted security finding of this run is
 * security, whatever its reviewer's own `security` flag said, and so is one that
 * states the problem of such a finding, or of a security finding a person
 * accepted on any head. It keeps an issue out of the public summary when another
 * reviewer, earlier or later in the run, reports it without the flag. Only an
 * accept carries words to another run: a pull request that ever raised a
 * security finding is audited in full from then on (`security-seen.ts`).
 */
import path from 'node:path';
import {problemText} from '../residue/left-row.js';
import {escapeRegExp} from '../util/escape-regexp.js';
import type {Acceptance} from './accept.js';
import {citedPath} from './repo-relative.js';
import {staleReferenceSummary, withoutSameDefect} from './same-defect.js';
import type {Finding, ModelCallRecord} from './state.js';

/**
 * The problem a summary states, as findings compare it: a sibling's counts as
 * its origin's.
 */
export const statedProblem = (summary: string): string =>
  problemText(withoutSameDefect(summary));

/**
 * The files of this run's security findings, or every file when one names none,
 * and the problems (`statedProblem`) they and any accepts given with them state,
 * plus the summary of any stale reference to a finding they mark.
 */
export type RunSecuritySet = {
  files: ReadonlySet<string>;
  isEveryFile: boolean;
  words: ReadonlySet<string>;
};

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

/**
 * Whether a finding cites its tracked file exactly. Git finds nothing for some
 * other spellings, such as `a.ts:4`, and one can stand for two files, since a
 * real top-level `a/` or `b/` is cut as a diff's. An `isUnlisted` finding never
 * does: a listing failed, so its tracked file may come from a list that lacks a
 * file a fix commit added.
 */
export const isTrackedSpelling = ({
  file,
  isUnlisted,
  trackedFile,
}: Pick<Finding, 'file' | 'isUnlisted' | 'trackedFile'>): boolean =>
  isUnlisted !== true && file === trackedFile;

/** The reviewer's own flag; a finding built without one counts its mark. */
export const isFlagged = (
  finding: Pick<Finding, 'isFlaggedSecurity' | 'isSecurity'>
): boolean => finding.isFlaggedSecurity ?? finding.isSecurity;

/**
 * The set from this run's findings: each non-refuted flagged finding's file and
 * words, and the words, never the file, of each of `accepts` a person gave on a
 * security finding. The words cover any stale reference to a finding they mark.
 */
export const runSecuritySet = (
  findings: readonly Finding[],
  accepts: readonly Acceptance[] = []
): RunSecuritySet => {
  const security = findings.filter(
    (finding) => isFlagged(finding) && finding.outcome !== 'refuted'
  );
  const words = new Set(
    [
      ...security,
      ...accepts
        .map(({finding}) => finding)
        .filter(({isSecurity}) => isSecurity),
    ]
      .map(({summary}) => statedProblem(summary))
      // A finding with no summary states no problem two findings can share.
      .filter((problem) => problem !== '')
  );
  // A stale reference has words of its own, but it names a withheld finding's id
  // and, by its path, points at the hole.
  const staleWords = findings
    .filter(({summary}) => words.has(statedProblem(summary)))
    .map(({id}) => statedProblem(staleReferenceSummary(id)));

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
    words: new Set([...words, ...staleWords]),
  };
};

/** Whether `summary` states the problem of a security finding in `set`. */
export const hasSecurityWords = (
  set: RunSecuritySet,
  summary: string
): boolean => set.words.has(statedProblem(summary));

/** Whether a security finding in `set` shares `finding`'s file. */
const isFileCovered = (
  set: RunSecuritySet,
  finding: Pick<Finding, 'file' | 'trackedFile'>
): boolean => set.isEveryFile || set.files.has(findingFile(finding));

/** Whether `finding`'s own flag or its file, never its words, makes it security. */
const isHeldBy = (set: RunSecuritySet, finding: Finding): boolean =>
  isFlagged(finding) || isFileCovered(set, finding);

/** Whether `set` makes `finding` security, whatever its own flag says. */
export const isCoveredBy = (
  set: RunSecuritySet,
  finding: Pick<Finding, 'file' | 'summary' | 'trackedFile'>
): boolean =>
  isFileCovered(set, finding) || hasSecurityWords(set, finding.summary);

/**
 * Whether the security handling holds `finding`: its own flag, or a security
 * finding of `findings` in its file. One marked only by a security finding's
 * words keeps its text out of what is published and out of later reviews, and is
 * otherwise fixed, challenged, ruled on and deferred like any other finding.
 */
export const isHeldAsSecurity = (
  findings: readonly Finding[],
  finding: Finding
): boolean => finding.isSecurity && isHeldBy(runSecuritySet(findings), finding);

/** Whether this run holds a security finding a later stage must not narrow around. */
export const holdsSecurity = (findings: readonly Finding[]): boolean =>
  runSecuritySet(findings).files.size > 0;

/** Whether a published park reason may name no unmoved file: the run holds a security finding or did security work. */
export const withholdsNames = (run: {
  findings: readonly Finding[];
  hasSecurityWork?: boolean;
}): boolean => run.hasSecurityWork === true || holdsSecurity(run.findings);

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
 * covers the finding. Applied as findings enter state, when the leftovers settle,
 * and again before publishing.
 */
export const markRunSecurity = <Marked extends Finding>(
  findings: Marked[],
  set: RunSecuritySet
): Marked[] => {
  for (const finding of findings) {
    const isHeld = isHeldBy(set, finding);
    const isByWords = !isHeld && hasSecurityWords(set, finding.summary);

    finding.isSecurity = isHeld || isByWords;

    if (isByWords) {
      finding.isSecurityByWords = true;
    } else {
      delete finding.isSecurityByWords;
    }

    // Only the finding's own flag reopens it: a cover a later refute ends would
    // leave it reopened, undeferred and settled untracked.
    if (finding.isFlaggedSecurity === true) reopenDeferredSecurity(finding);
  }

  return findings;
};

/** A requirement conflict the judge settled by precedence, its outcome unchanged since. */
const isPrecedenceSettledConflict = (finding: Finding): boolean =>
  finding.isPrecedenceSettled === true && finding.outcome === 'disputed';

/**
 * A requirement conflict the judge settled by precedence that is now flagged
 * security or in a file `set` covers: it stands, since a security conflict is never settled that way. Read
 * from the set at each park, so a cover a later refute ends restores the
 * ruling, and the outcome stays disputed so no challenger or fixer takes it up.
 */
export const isSecurityHeldConflict = (
  finding: Finding,
  set: RunSecuritySet
): boolean => isPrecedenceSettledConflict(finding) && isHeldBy(set, finding);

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
 * The calls with every security finding's id taken out of their labels, by the
 * findings' final security marks, so no public text built from them can name
 * one whose label was written before its mark.
 */
export const publicCalls = (
  calls: readonly ModelCallRecord[],
  findings: readonly Finding[]
): ModelCallRecord[] => {
  const ids = securityIds(findings);
  // A label names a finding by its whole id: `review#1` must not match inside
  // `review#10` or `fix-review#1`.
  const alternatives = [...ids].map(escapeRegExp).join('|');
  const idPattern =
    ids.size === 0 ?
      undefined
    : new RegExp(String.raw`(?<![\w#-])(${alternatives})(?![\w#-])`, 'g');

  return calls.map((call) =>
    idPattern === undefined ? call : (
      {...call, label: call.label.replace(idPattern, 'a security finding')}
    )
  );
};
