/**
 * What an audit's own fix broke and an earlier run left unrepaired. No run ends
 * clean while one stands, so the next run reads them from the records again.
 */
import {settlingAccepts} from './accept-settle.js';
import {isAcceptedFinding} from './accept.js';
import {isSettled} from './finding-threads-store.js';
import {asPriorFinding} from './parked-minors.js';
import {isCodeReviewed, listRecords, newestFirst} from './record.js';
import type {AuditRecord, RecordFinding} from './record.js';
import {withCarriedRequirement} from './requirement-claim.js';
import type {Finding, FlowContext} from './state.js';
import {readRecords} from './tier.js';

// The newest record whose run finished a review of the code, which checked
// every earlier break, and each newer one, whose run did not get that far.
const uncheckedRecords = (context: FlowContext): AuditRecord[] => {
  const records = newestFirst(
    readRecords(context, listRecords(context) ?? []).records
  );
  const reviewed = records.findIndex(
    (record) => record.verdict !== 'interrupted' && isCodeReviewed(record)
  );

  return reviewed === -1 ? records : records.slice(0, reviewed + 1);
};

type CarriedBreak = {finding: Finding; head: string; prior: RecordFinding};

/**
 * Takes the breaks an earlier run left into this one, less any a person
 * accepted. One left at this very head still stands, so the run holds it open
 * from its start. After newer commits the first review checks each again
 * (`firstReviewRange`), since a person may have repaired it.
 */
export const carryFixBreaks = (context: FlowContext): void => {
  const accepts = settlingAccepts(context.state);
  const carried = new Map<string, CarriedBreak>();

  for (const {findings = [], head, park} of uncheckedRecords(context)) {
    for (const prior of [...findings, ...(park?.findings ?? [])]) {
      const finding = withCarriedRequirement(context, asPriorFinding(prior));

      if (
        prior.fix_break === true &&
        !isSettled(finding) &&
        !isAcceptedFinding(accepts, finding) &&
        !carried.has(finding.id)
      ) {
        carried.set(finding.id, {finding, head, prior});
      }
    }
  }

  const breaks = [...carried.values()];

  context.state.carriedBreaks = breaks.map(({prior}) => prior);
  context.state.findings.push(
    ...breaks
      .filter(({head}) => head === context.preAuditHead)
      .map(({finding}): Finding => ({...finding, outcome: 'open'}))
  );
};

/** The breaks of an audit's own fix the run holds open, which its first fix takes. */
export const openFixBreaks = ({state}: Pick<FlowContext, 'state'>): Finding[] =>
  state.findings.filter(
    ({admittedAs, outcome}) => admittedAs === 'fix-break' && outcome === 'open'
  );
