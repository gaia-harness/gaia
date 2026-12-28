/**
 * The full loop's deferred findings in the summary comment: tracked work, so
 * they sit in their own span, outside the residuals span, where the
 * residue tally reads their keys as deferred.
 */
import {leftRowLines} from '../residue/left-row.js';
import type {RowLabel, RowLinks} from '../residue/left-row.js';
import {DEFERRED_END, DEFERRED_START} from '../residue/leftovers.js';
import {listText} from './comment-format.js';
import {carriedDeferral, carriedRequirement} from './re-report.js';
import {criterionTag, hasFailedFix, REASON_TAGS} from './reason-tags.js';
import type {ReasonTag} from './reason-tags.js';
import type {RecordFinding} from './record.js';
import type {Finding} from './state.js';

// A record written before records kept the deferral carries none, so one an
// earlier run deferred and this run re-reported has none; still deferred, so
// only another run settles it. Its row keeps the key either way, or it would
// show nowhere.
export const deferralTag = (finding: Finding): ReasonTag => {
  const {deferral, requirement} = finding;
  const tag =
    deferral === undefined ?
      REASON_TAGS.anotherRun
    : criterionTag[deferral.criterion];

  if (requirement === undefined) return tag;

  // Criterion 3 is a fix past its budget or in a file no fixer may edit.
  if (tag === REASON_TAGS.outOfScope) {
    return deferral?.unreachable ?
        REASON_TAGS.requirementOutOfReach
      : REASON_TAGS.requirementTooLarge;
  }

  if (tag === REASON_TAGS.anotherRun) return REASON_TAGS.requirementLate;

  // Criteria 1 and 2 are the judge's, which rules only on a finding the fixer gave back.
  return hasFailedFix(finding) ?
      REASON_TAGS.requirementFailed
    : REASON_TAGS.requirementDeclined;
};

// A narrow run can carry an earlier run's deferred findings in its record
// without re-reporting them; the row is rebuilt from the record so the comment,
// which the residue tally reads, keeps the debt key.
const carriedRow = (prior: RecordFinding): Finding => ({
  category: 'defect',
  ...carriedDeferral(prior),
  ...carriedRequirement(prior),
  failureScenario: prior.failure_scenario ?? '',
  file: prior.file,
  id: prior.id ?? '',
  isSecurity: false,
  ...(prior.line === undefined ? {} : {line: prior.line}),
  notes: prior.notes ?? [],
  outcome: 'deferred',
  ...(prior.raised_at === undefined ? {} : {raisedAt: prior.raised_at}),
  severity: prior.severity,
  source: 'carried',
  summary: prior.summary,
});

/**
 * The deferred findings the section lists: this run's and the ones in
 * `carried`, the earlier run's findings a narrow run kept without
 * re-reporting, less any `isKept` names, which the caller lists.
 */
export const deferredFindings = (
  findings: readonly Finding[],
  carried: readonly RecordFinding[] = [],
  isKept: (finding: Finding) => boolean = () => false
): Finding[] => {
  const reported = new Set(findings.map(({id}) => id));

  return [
    ...findings,
    ...carried
      .filter(
        (prior) =>
          prior.outcome === 'deferred' &&
          (prior.id === undefined || !reported.has(prior.id))
      )
      .map(carriedRow),
  ].filter(
    (finding) =>
      !finding.isSecurity && finding.outcome === 'deferred' && !isKept(finding)
  );
};

/**
 * The deferred section, with a debt key per row; empty when nothing was
 * deferred. `view` names the findings a person kept, which the caller lists,
 * and gives each row its link and its label on a rerun.
 */
export const deferredSection = (
  findings: readonly Finding[],
  carried: readonly RecordFinding[] = [],
  view: {
    isKept?: (finding: Finding) => boolean;
    labelOf?: (finding: Finding) => RowLabel | undefined;
    links?: RowLinks;
  } = {}
): string[] => {
  const deferred = deferredFindings(findings, carried, view.isKept);

  if (deferred.length === 0) return [];

  return [
    DEFERRED_START,
    ...deferred.flatMap((finding) => {
      const label = view.labelOf?.(finding);

      return leftRowLines(
        {
          file: finding.file,
          impact: finding.failureScenario,
          key: `class=audit-deferred path=${listText(finding.file) || '-'} line=${finding.line ?? 0}`,
          ...(label === undefined ? {} : {label}),
          lines: [finding.line ?? 0],
          ...(finding.raisedAt === undefined ?
            {}
          : {raisedAt: finding.raisedAt}),
          ...(finding.requirement === undefined ?
            {}
          : {requirement: finding.requirement.text}),
          severity: finding.severity,
          summary: finding.summary,
          tag: deferralTag(finding),
        },
        view.links
      );
    }),
    DEFERRED_END,
  ];
};

/** A deferred finding line's criterion field, in any flow; empty when none is known. */
export const deferralField = ({deferral, outcome}: Finding): string =>
  outcome === 'deferred' && deferral !== undefined ?
    ` deferred=${deferral.criterion}`
  : '';

/** The loop's extra field on a finding line: authorship. */
export const loopFindingFields = (finding: Finding): string =>
  ` authored=${finding.isAuthored === true ? 'yes' : 'no'}`;
