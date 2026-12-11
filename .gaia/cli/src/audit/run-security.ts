/**
 * This run's security set, and the one rule every stage applies with it: a
 * finding in a file that holds a non-refuted security finding of this run is
 * security, whatever its reviewer's own `security` flag said. It keeps
 * findings marked security out of the public summary when a later reviewer
 * reports the same issue without the flag. The set is never carried to
 * another run: a pull request that ever raised a security finding is audited
 * in full from then on (`security-seen.ts`).
 */
import type {Finding} from './state.js';

/** The files of this run's security findings, or every file when one names none. */
export type RunSecuritySet = {files: ReadonlySet<string>; isEveryFile: boolean};

/** The set from this run's findings: each non-refuted security finding's file. */
export const runSecuritySet = (
  findings: readonly Finding[]
): RunSecuritySet => {
  const security = findings.filter(
    (finding) => finding.isSecurity && finding.outcome !== 'refuted'
  );

  return {
    files: new Set(security.map((finding) => finding.file)),
    // A security finding with no file cannot say which findings share its
    // file, so every finding counts as security for publication.
    isEveryFile: security.some((finding) => finding.file.trim() === ''),
  };
};

/** Whether this run holds a security finding a later stage must not narrow around. */
export const holdsSecurity = (findings: readonly Finding[]): boolean =>
  runSecuritySet(findings).files.size > 0;

/**
 * Marks as security every finding of `findings` the set covers, in place, and
 * returns them. Applied as findings enter state and again before publishing.
 */
export const markRunSecurity = <Marked extends Finding>(
  findings: Marked[],
  set: RunSecuritySet
): Marked[] => {
  for (const finding of findings) {
    if (set.isEveryFile || set.files.has(finding.file)) {
      finding.isSecurity = true;
    }
  }

  return findings;
};
