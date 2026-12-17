import path from 'node:path';
import type {AcceptContext, StoppingFinding} from './accept.js';
import {auditRecordSchema, recordDirectory} from './record.js';
import {parseJson} from './step-helpers.js';

/**
 * The failure scenario `head`'s record gives a finding, for an accept that
 * holds none of its own. A clean record that a person's accepts ended keeps it
 * on its `accepted` entries. Ids repeat across runs at one head, so an entry
 * must also match the file and summary.
 */
export const recordedImpacts = (
  context: AcceptContext,
  head: string
): ((
  finding: Pick<StoppingFinding, 'file' | 'id' | 'summary'>
) => string | undefined) => {
  const parsed = auditRecordSchema.safeParse(
    parseJson(
      context.effects.readFile(
        path.join(recordDirectory(context.mainRoot), `record-${head}.json`)
      ) ?? ''
    )
  );
  const record =
    parsed.success && parsed.data.pr === context.pr ? parsed.data : undefined;

  return ({file, id, summary}) => {
    const isSame = (entry: {
      file?: string;
      id?: string;
      summary?: string;
    }): boolean =>
      entry.id === id && entry.file === file && entry.summary === summary;
    const scenario = (
      record?.findings?.find(isSame) ??
      record?.park?.findings?.find(isSame) ??
      record?.accepted?.find(isSame)
    )?.failure_scenario;

    return scenario === '' ? undefined : scenario;
  };
};
