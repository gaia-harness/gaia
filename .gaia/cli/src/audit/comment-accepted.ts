/**
 * How the summary comment treats a defect a person accepted: whether it may
 * still stand in the code, whether its own kept row is withheld as security, and
 * what only the kept line counts.
 */
import path from 'node:path';
import {acceptedDefects, findingsEnding, findingsOn} from './accept-defects.js';
import type {AcceptedDefect} from './accept-defects.js';
import {acceptKey} from './accept.js';
import {settlingOf, unfixedOutcomes} from './comment-attention.js';
import {narrowPlan} from './comment-labels.js';
import type {AuditSummary} from './comment.js';
import {asPriorFinding} from './parked-minors.js';
import {REASON_TAGS} from './reason-tags.js';
import {
  comparableFile,
  findingFile,
  hasSecurityWords,
  statedProblem,
} from './run-security.js';
import type {RunSecuritySet} from './run-security.js';
import {isStandingSecurity} from './security-record.js';
import type {Finding} from './state.js';

export const hasEnded = (
  summary: AuditSummary,
  defect: AcceptedDefect,
  ending: Finding['outcome']
): boolean =>
  findingsEnding(defect, summary.findings).some(
    ({outcome}) => outcome === ending
  );

// Whether an earlier run fixed the defect and this narrow one did not raise it
// again. A finding on it left standing beside the fix was raised after it, and
// an accept given after that run says the fix did not hold; one with no
// readable time may have been.
const wasFixedEarlier = (
  summary: AuditSummary,
  defect: AcceptedDefect
): boolean => {
  const plan = narrowPlan(summary);

  if (plan === undefined) return false;

  const recordedAt = Date.parse(plan.recordedAt ?? '');
  const priors = findingsEnding(defect, plan.priorFindings.map(asPriorFinding));

  return (
    defect.accepts.every(({at = ''}) => Date.parse(at) <= recordedAt) &&
    priors.length > 0 &&
    priors.every(({outcome}) => outcome === 'fixed') &&
    findingsOn(defect, summary.findings).length === 0
  );
};

// The accepted defects that may still stand in the code: all but those this
// run or an earlier one fixed.
export const standingDefects = (summary: AuditSummary): AcceptedDefect[] =>
  acceptedDefects(settlingOf(summary)).filter(
    (defect) =>
      !hasEnded(summary, defect, 'fixed') && !wasFixedEarlier(summary, defect)
  );

// A rerun that ends on a person's accepts reruns no stage, so its kept
// findings arrive only as accepts. A run that settles its leftovers lists an
// accepted finding it raised again as a kept leftover, maybe under a new
// summary, so the accept adds no row. A refuted one still gets its row on a
// clean run: the challenger reads the accept as a ruling, so a refutation may
// rest on the person's decision. A run that parks lists a refuted or unfixed
// one in its own section, so the accept adds no second row; one that parks
// before raising it keeps the accept's own row. One marked security is listed
// nowhere, so it shows nothing. A finding never counts as showing accepts at
// several lines on one head (`findingsEnding`).
export const isShown = (
  summary: AuditSummary,
  defect: AcceptedDefect
): boolean =>
  findingsEnding(defect, summary.findings).some(
    (finding) =>
      (summary.verdict !== 'clean' &&
        !finding.isSecurity &&
        (finding.outcome === 'refuted' ||
          unfixedOutcomes.has(finding.outcome))) ||
      summary.leftovers.some(
        (entry) =>
          entry.tag === REASON_TAGS.kept &&
          entry.path === (finding.file || '-') &&
          entry.line === (finding.line ?? 0) &&
          entry.summary === finding.summary
      )
  );

export const isKeyOf = (
  {accepts}: AcceptedDefect,
  id: string | undefined
): boolean => accepts.some((accept) => acceptKey(accept) === id);

// This run's security findings that state the accepted problem or carry its
// key, at any severity and in any file. One that states nothing needs the
// accepted finding's id.
const securityFindingsOn = (
  summary: AuditSummary,
  defect: AcceptedDefect
): Finding[] => {
  const problem = statedProblem(defect.accept.finding.summary);

  return summary.findings.filter(
    (finding) =>
      finding.isSecurity &&
      (isKeyOf(defect, finding.id) ||
        (statedProblem(finding.summary) === problem &&
          (problem !== '' ||
            defect.accepts.some((accept) => accept.finding.id === finding.id))))
  );
};

// This run's unfixed security findings on the accepted defect itself, which the
// comment already counts. One that only shares its words, on another file, is
// another problem.
const standingOnDefect = (
  summary: AuditSummary,
  defect: AcceptedDefect
): Finding[] =>
  securityFindingsOn(summary, defect).filter(
    (finding) =>
      isStandingSecurity(finding) &&
      (isKeyOf(defect, finding.id) ||
        findingFile(finding) === comparableFile(defect.accept.finding.file))
  );

// Whether the accept's own kept row is withheld: its words, or the new ones
// this run raised it under, are a security finding's, or its file is one of
// `set`'s. An accept keeps its file as
// cited, with no tracked file, and `comparableFile` cuts some real paths short,
// so a citation that contains a security file also counts: one too many
// withheld is the safe direction.
export const isWithheld = (
  summary: AuditSummary,
  defect: AcceptedDefect,
  set: RunSecuritySet
): boolean => {
  const {file, summary: words} = defect.accept.finding;

  return (
    set.isEveryFile ||
    set.files.has(comparableFile(file)) ||
    [...set.files].some((securityFile) =>
      path.posix.normalize(file).includes(securityFile)
    ) ||
    securityFindingsOn(summary, defect).length > 0 ||
    [
      words,
      ...findingsOn(defect, summary.findings).map((finding) => finding.summary),
    ].some((text) => hasSecurityWords(set, text))
  );
};

// How many findings of `defect` only the kept line counts: those of a security
// accept, or the ones the kept rows withhold that this run does not list itself;
// of either, less this run's own standing security findings on the defect.
export const keptUncounted = (
  summary: AuditSummary,
  defect: AcceptedDefect,
  set: RunSecuritySet
): number => {
  const isSecurityAccept = defect.accepts.some(
    ({finding}) => finding.isSecurity
  );

  return (
      !isSecurityAccept &&
        (!isWithheld(summary, defect, set) ||
          hasEnded(summary, defect, 'disputed') ||
          isShown(summary, defect))
    ) ?
      0
    : Math.max(0, defect.count - standingOnDefect(summary, defect).length);
};
