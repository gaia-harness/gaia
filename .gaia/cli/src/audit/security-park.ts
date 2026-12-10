/** Whether a recorded security park forces a rerun to audit in full. */
import {z} from 'zod';
import path from 'node:path';
import {auditParkSchema, recordDirectory} from './record.js';
import type {FlowContext} from './state.js';
import {git, parseJson} from './step-helpers.js';

export type RecordLocation = Pick<FlowContext, 'effects' | 'mainRoot' | 'pr'>;

export const isAncestor = (context: FlowContext, head: string): boolean =>
  git(context, 'merge-base', '--is-ancestor', head, 'HEAD').exitCode === 0;

/** The heads that have a record file, whichever pull request wrote it. */
export const recordedHeads = (context: FlowContext): string[] => {
  const listed = context.effects.run('ls', [
    '-1',
    recordDirectory(context.mainRoot),
  ]);

  if (listed.exitCode !== 0) return [];

  return listed.stdout
    .split('\n')
    .flatMap((name) => /^record-([0-9a-f]{40})\.json$/.exec(name)?.[1] ?? []);
};

type ParkReading = {
  /** Unreadable, and names no pull request, so it may be another branch's. */
  isUnowned?: boolean;
  isUnreadable: boolean;
  record?: ParkRecord;
};

type ParkRecord = z.infer<typeof auditParkSchema>;

/**
 * What the record file for `head` says to park detection. It is unreadable when
 * it is this pull request's, or names no pull request, and its park fields do
 * not parse.
 */
const readPark = (context: RecordLocation, head: string): ParkReading => {
  const text = context.effects.readFile(
    path.join(recordDirectory(context.mainRoot), `record-${head}.json`)
  );

  if (text === undefined) return {isUnreadable: false};

  const json = parseJson(text);
  const parsed = auditParkSchema.safeParse(json);

  if (parsed.success) {
    return {
      isUnreadable: false,
      ...(parsed.data.pr === context.pr ? {record: parsed.data} : {}),
    };
  }

  const owner = z.object({pr: z.number()}).safeParse(json);

  return {
    isUnowned: !owner.success,
    isUnreadable: !owner.success || owner.data.pr === context.pr,
  };
};

/** Whether the record for `head` holds a security park, or cannot say. */
export const mayHoldSecurityPark = (
  context: RecordLocation,
  head: string
): boolean => {
  const {isUnreadable, record} = readPark(context, head);

  return isUnreadable || record?.security_park === true;
};

/**
 * Why a recorded security park forces a full audit: HEAD's record, the pull
 * request's newest reviewed one, or a newer one that holds a park holds one, or
 * a record cannot be read. A park
 * need not be an ancestor or this driver's: no security finding is carried to a
 * later run, so an older seed would not re-check it, and an amend or rebase
 * drops the parked head from the history. An unreadable record that names no
 * pull request counts only on HEAD or its ancestors: the directory is shared,
 * and another branch's broken file must not block this one.
 */
export const whySecurityParked = (context: FlowContext): string | undefined => {
  const records: ParkRecord[] = [];

  for (const recorded of recordedHeads(context)) {
    const {isUnowned, isUnreadable, record} = readPark(context, recorded);

    if (isUnreadable && (isUnowned !== true || isAncestor(context, recorded))) {
      return `the record for ${recorded.slice(0, 9)} could not be read`;
    }

    if (record !== undefined) records.push(record);
  }

  records.sort((first, second) =>
    second.written_at.localeCompare(first.written_at)
  );

  const head = git(context, 'rev-parse', 'HEAD').stdout.trim();
  const parked = [
    records.find((record) => record.head === head),
    records.find(
      (record) =>
        (record.verdict !== 'interrupted' && record.reviewed === true) ||
        record.security_park === true
    ),
  ].find((record) => record?.security_park === true);

  return parked === undefined ? undefined : (
      `the run on ${parked.head.slice(0, 9)} parked on a security finding`
    );
};
