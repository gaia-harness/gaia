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
import type {Finding, ModelCallRecord, Ruling} from './state.js';

/** The files of this run's security findings, or every file when one names none. */
export type RunSecuritySet = {files: ReadonlySet<string>; isEveryFile: boolean};

// Whatever can stand before a path: quotes and brackets of any kind.
const BEFORE_PATH = /^[^\p{L}\p{N}._/$~@]+/u;
// An allowlist, since the punctuation that can follow a path has no end. `@`
// stays for scoped folders unless a line number follows it.
const PATH_TOKEN = /^(?:[\p{L}\p{M}\p{N}._/$~+-]|@(?!L?\d))*/u;

/**
 * A finding's file as the security rule compares it: reviewers spell one path
 * as `./a.ts`, `src//a.ts`, a diff's `b/a.ts`, in quotes or with location text
 * after it, and a missed match publishes it. Location text has no fixed form,
 * so only the leading path token is kept. A path that holds another character
 * (a space, or the `(` of a route file) is cut short too, so two paths can
 * collide on their shared prefix; for the security rule that only marks more
 * findings, the fail-closed direction. A real top-level `a/` or `b/` folder is
 * stripped for the same reason.
 */
export const comparableFile = (file: string): string => {
  const unwrapped = file.trim().replace(BEFORE_PATH, '');
  const named = PATH_TOKEN.exec(unwrapped)?.[0] ?? '';

  return named === '' ? '' : (
      path.posix
        .normalize(named)
        .replace(/^[ab]\//, '')
        .replace(/\/$/, '')
    );
};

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
    files: new Set(security.map((finding) => comparableFile(finding.file))),
    // A security finding with no file cannot say which findings share its
    // file, so every finding counts as security for publication.
    isEveryFile: security.some(
      (finding) => comparableFile(finding.file) === ''
    ),
  };
};

const isCoveredBy = (set: RunSecuritySet, finding: Finding): boolean =>
  set.isEveryFile || set.files.has(comparableFile(finding.file));

/** Whether this run holds a security finding a later stage must not narrow around. */
export const holdsSecurity = (findings: readonly Finding[]): boolean =>
  runSecuritySet(findings).files.size > 0;

/**
 * Sets each finding's mark, in place, to its own flag or the set's cover, and
 * returns them: a mark the set gave is taken back once the set no longer
 * covers the file. Applied as findings enter state and again before publishing.
 */
export const markRunSecurity = <Marked extends Finding>(
  findings: Marked[],
  set: RunSecuritySet
): Marked[] => {
  for (const finding of findings) {
    finding.isSecurity = isFlagged(finding) || isCoveredBy(set, finding);
  }

  return findings;
};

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
