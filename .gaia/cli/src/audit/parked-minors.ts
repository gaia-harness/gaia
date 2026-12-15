/** The Minors a parked run's record left at the head an accepted park reruns. */
import path from 'node:path';
import {isAcceptedFinding} from './accept.js';
import {carriedDeferral} from './re-report.js';
import {auditRecordSchema, recordDirectory} from './record.js';
import type {RecordFinding} from './record.js';
import {LEFT_STANDING} from './review-scope.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, PR_BODY_FILE} from './state.js';
import {parseJson} from './step-helpers.js';

// A Minor the parked run's record left standing or deferred, never a PR-body one.
const isCarriedMinor = (
  finding: RecordFinding
): finding is RecordFinding & {id: string} =>
  finding.id !== undefined &&
  !isCriticalOrMajor(finding) &&
  finding.file !== PR_BODY_FILE &&
  (finding.outcome === 'open' ||
    finding.outcome === 'deferred' ||
    (finding.outcome !== undefined && LEFT_STANDING.includes(finding.outcome)));

// A Minor the fixer left or disputed takes the rerun's fix round again; one
// past its scope budget or on a protected path (`scope-exceeded`,
// `protected`), or deferred, keeps its outcome.
// subset of .gaia/cli/src/audit/state.ts#findingOutcomes
const REFIXED: readonly Finding['outcome'][] = ['open', 'polish', 'recorded'];

/**
 * The Minors the parked run left at this head, from its record, as this run's:
 * the rerun starts at the PR review, so nothing else raises them again.
 */
export const parkedMinors = (context: FlowContext): Finding[] => {
  const parsed = auditRecordSchema.safeParse(
    parseJson(
      context.effects.readFile(
        path.join(
          recordDirectory(context.mainRoot),
          `record-${context.preAuditHead}.json`
        )
      ) ?? ''
    )
  );

  if (
    !parsed.success ||
    parsed.data.pr !== context.pr ||
    parsed.data.head !== context.preAuditHead
  ) {
    return [];
  }

  return (parsed.data.findings ?? []).filter(isCarriedMinor).map((prior) => ({
    category: 'defect',
    ...carriedDeferral(prior),
    failureScenario: '',
    file: prior.file,
    id: prior.id,
    isSecurity: false,
    ...(prior.sibling === true ? {isSibling: true} : {}),
    ...(prior.line === undefined ? {} : {line: prior.line}),
    notes: ['carried from the parked run at this head'],
    outcome:
      prior.outcome === undefined || REFIXED.includes(prior.outcome) ?
        'open'
      : prior.outcome,
    ...(prior.raised_at === undefined ? {} : {raisedAt: prior.raised_at}),
    severity: prior.severity,
    source: prior.id.slice(0, prior.id.lastIndexOf('#')),
    summary: prior.summary,
  }));
};

/** A carried deferred finding: tracked work any rerun keeps, unless a person accepted it. */
export const isKeptDeferred =
  (context: Pick<FlowContext, 'state'>) =>
  (finding: Finding): boolean =>
    finding.outcome === 'deferred' &&
    !isAcceptedFinding(context.state.everyAccept ?? [], finding);
