/**
 * What an audit's own fix broke and an earlier run left unrepaired. No run ends
 * clean while one stands, so the next run reads them from the records again.
 */
import path from 'node:path';
import {settlingAccepts} from './accept-settle.js';
import {isAcceptedFinding} from './accept.js';
import {unfinishedPark} from './audit-stop.js';
import {isSettled} from './finding-threads-store.js';
import {asPriorFinding} from './parked-minors.js';
import {
  isAbsent,
  isCodeReviewed,
  listRecords,
  newestFirst,
  recordDirectory,
} from './record.js';
import type {AuditRecord, RecordFinding} from './record.js';
import {withCarriedRequirement} from './requirement-claim.js';
import type {Finding, FlowContext} from './state.js';
import {readRecords} from './tier.js';

const isChecked = (record: AuditRecord): boolean =>
  record.verdict !== 'interrupted' && isCodeReviewed(record);

// The newest record whose run finished a review of the code, which checked
// every earlier break, and each newer one, whose run did not get that far.
const uncheckedRecords = (records: readonly AuditRecord[]): AuditRecord[] => {
  const sorted = newestFirst(records);
  const checked = sorted.findIndex(isChecked);

  return checked === -1 ? sorted : sorted.slice(0, checked + 1);
};

// A run that reviewed no code replaced the record at its head with one that
// holds that record's breaks only in `replaced_findings`.
const heldFindings = (record: AuditRecord): RecordFinding[] => {
  const {findings = [], park, replaced_findings: replaced = []} = record;

  return [
    ...findings,
    ...(park?.findings ?? []),
    ...(isChecked(record) ? [] : replaced),
  ];
};

// What keeps the records from showing every break an earlier run left, when
// something does. A record that names no break loses none by being unreadable.
const unreadBreaks = (
  context: FlowContext,
  {isListed, unreadable}: {isListed: boolean; unreadable: readonly string[]}
): string | undefined => {
  const directory = recordDirectory(context.mainRoot);

  if (!isListed && !isAbsent(context.effects, directory)) {
    return 'the audit records could not be listed';
  }

  const holding = unreadable.filter((name) =>
    context.effects
      .readFile(path.join(directory, name))
      ?.includes('"fix_break"')
  );

  return holding.length === 0 ?
      undefined
    : `an earlier record could not be read: ${holding.join(', ')} in the protected audit folder`;
};

type CarriedBreak = {finding: Finding; head: string; prior: RecordFinding};

/**
 * Takes the breaks an earlier run left into this one, less any a person
 * accepted. One left at this very head still stands, so the run holds it open
 * from its start. After newer commits the first review checks each again
 * (`firstReviewRange`), since a person may have repaired it. Parks when a
 * record that may hold a break cannot be read.
 */
export const carryFixBreaks = (context: FlowContext): void => {
  const accepts = settlingAccepts(context.state);
  const carried = new Map<string, CarriedBreak>();
  const names = listRecords(context);
  const {records, unreadable} = readRecords(context, names ?? []);

  for (const record of uncheckedRecords(records)) {
    const {head} = record;

    for (const prior of heldFindings(record)) {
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

  const unread = unreadBreaks(context, {
    isListed: names !== undefined,
    unreadable,
  });

  if (unread !== undefined) {
    throw unfinishedPark(
      `a break the audit's own fix left may be missing, since ${unread}`
    );
  }
};

/** The breaks of an audit's own fix the run holds open, which its first fix takes. */
export const openFixBreaks = ({state}: Pick<FlowContext, 'state'>): Finding[] =>
  state.findings.filter(
    ({admittedAs, outcome}) => admittedAs === 'fix-break' && outcome === 'open'
  );
