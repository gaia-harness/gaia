/**
 * What an audit's own fix broke and an earlier run left unrepaired. A run
 * parks on a serious one (`blockingBreaks`) and lists any other, and its record
 * names both, so the next run reads them from the records again.
 */
import {z} from 'zod';
import path from 'node:path';
import {settlingAccepts} from './accept-settle.js';
import {isAcceptedFinding} from './accept.js';
import {unfinishedPark} from './audit-stop.js';
import {isSettled} from './finding-threads-store.js';
import {asPriorFinding} from './parked-minors.js';
import {
  isAbsent,
  isChecked,
  listRecords,
  mayHoldBreak,
  newestFirst,
  readLoopRecord,
  recordDirectory,
} from './record.js';
import type {AuditRecord, RecordFinding} from './record.js';
import {withCarriedRequirement} from './requirement-claim.js';
import type {Finding, FlowContext} from './state.js';
import {parseJson} from './step-helpers.js';
import {readRecords} from './tier.js';

// The newest record whose run finished a review of the code, which checked
// every earlier break, and each newer one, whose run did not get that far.
const uncheckedRecords = (records: readonly AuditRecord[]): AuditRecord[] => {
  const sorted = newestFirst(records);
  const checked = sorted.findIndex(isChecked);

  return checked === -1 ? sorted : sorted.slice(0, checked + 1);
};

// A record that is not `isChecked` may hold the breaks of the one it replaced at
// its head only in `replaced_findings`.
const heldFindings = (record: AuditRecord): RecordFinding[] => {
  const {findings = [], park, replaced_findings: replaced = []} = record;

  return [
    ...findings,
    ...(park?.findings ?? []),
    ...(isChecked(record) ? [] : replaced),
  ];
};

// Read alone from a record that does not parse, to place it among the others.
const writtenAtSchema = z.object({written_at: z.iso.datetime()});

// What keeps the records from showing every break an earlier run left, when
// something does. A record that names no break loses none by being unreadable,
// and neither does one older than a run that reviewed the code, which checked it.
const unreadBreaks = (
  context: FlowContext,
  {
    isListed,
    records,
    unreadable,
  }: {
    isListed: boolean;
    records: readonly AuditRecord[];
    unreadable: readonly string[];
  }
): string | undefined => {
  const directory = recordDirectory(context.mainRoot);

  if (!isListed && !isAbsent(context.effects, directory)) {
    return 'the audit records could not be listed';
  }

  const checkedAt = newestFirst(records).find(isChecked)?.written_at;
  const holding = unreadable.filter((name) => {
    const text = context.effects.readFile(path.join(directory, name));

    if (!mayHoldBreak(text)) return false;

    const writtenAt = writtenAtSchema.safeParse(parseJson(text ?? '')).data
      ?.written_at;

    return (
      writtenAt === undefined ||
      checkedAt === undefined ||
      writtenAt.localeCompare(checkedAt) >= 0
    );
  });
  // A record written over one of those holds none of its breaks.
  const replaced = uncheckedRecords(records)
    .filter(
      (record) => record.replaced_break_unread === true && !isChecked(record)
    )
    .map(({head}) => `record-${head}.json`);
  const names = [...holding, ...replaced];

  return names.length === 0 ?
      undefined
    : `an earlier record could not be read: ${names.join(', ')} in the protected audit folder, which a person has to move or delete`;
};

// The records, a `--loop` one among them, so its breaks are carried rather than
// counted as unreadable.
const readBreakRecords = (
  context: FlowContext,
  names: readonly string[]
): {records: AuditRecord[]; unreadable: string[]} => {
  const {records, unreadable} = readRecords(context, names);
  const directory = recordDirectory(context.mainRoot);
  const stillUnreadable: string[] = [];

  for (const name of unreadable) {
    const record = readLoopRecord(
      parseJson(context.effects.readFile(path.join(directory, name)) ?? '')
    );

    if (record === undefined) stillUnreadable.push(name);
    else records.push(record);
  }

  return {records, unreadable: stillUnreadable};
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
  const {records, unreadable} = readBreakRecords(context, names ?? []);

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
    records,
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
