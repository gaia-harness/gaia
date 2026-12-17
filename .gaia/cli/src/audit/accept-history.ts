/**
 * What an accept's own head and the commits after it say about the accept:
 * the failure scenario its record carries, and whether its cited file changed.
 */
import path from 'node:path';
import type {AcceptContext} from './accept.js';
import {auditRecordSchema, recordDirectory} from './record.js';
import {parseJson} from './step-helpers.js';

/**
 * The failure scenario of each finding in `head`'s record, by finding id: an
 * accept copies the stopping finding, which carries none. A clean record that
 * a person's accepts ended keeps it on its `accepted` entries instead.
 */
export const recordedImpacts = (
  context: AcceptContext,
  head: string
): Map<string, string> => {
  const parsed = auditRecordSchema.safeParse(
    parseJson(
      context.effects.readFile(
        path.join(recordDirectory(context.mainRoot), `record-${head}.json`)
      ) ?? ''
    )
  );

  return new Map(
    parsed.success && parsed.data.pr === context.pr ?
      [
        ...(parsed.data.findings ?? []),
        ...(parsed.data.accepted ?? []),
      ].flatMap(({failure_scenario, id}) =>
        id === undefined || !failure_scenario ? [] : [[id, failure_scenario]]
      )
    : []
  );
};

/**
 * Whether an accept's cited file changed between two heads. Only a diff that
 * reports a change counts: a diff git cannot read (a head since rewritten
 * away) leaves the accept listed, since dropping a kept finding still in the
 * code is the worse error.
 */
export const isFileChanged = (
  context: AcceptContext,
  file: string,
  {since, to}: {since: string; to: string}
): boolean =>
  file !== '' &&
  context.effects.run('git', [
    '-C',
    context.mainRoot,
    'diff',
    '--quiet',
    since,
    to,
    '--',
    `:(literal)${file}`,
  ]).exitCode === 1;
