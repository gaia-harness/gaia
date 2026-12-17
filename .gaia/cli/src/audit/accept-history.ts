import path from 'node:path';
import type {AcceptContext, StoppingFinding} from './accept.js';
import {auditRecordSchema, recordDirectory} from './record.js';
import {parseJson} from './step-helpers.js';

/**
 * The failure scenario `head`'s record gives a finding: an accept copies the
 * stopping finding, which carries none. A clean record that a person's accepts
 * ended keeps it on its `accepted` entries. Ids repeat across runs at one head,
 * so an entry must also match the file and summary; an `accepted` entry that
 * records neither matches by id when no other entry shares it.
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
    const accepted = record?.accepted ?? [];
    const sharingId = accepted.filter((entry) => entry.id === id);
    const unnamed =
      sharingId.length === 1 && sharingId[0]?.summary === undefined ?
        sharingId[0]
      : undefined;
    const scenario = (
      record?.findings?.find(isSame) ??
      accepted.find(isSame) ??
      unnamed
    )?.failure_scenario;

    return scenario === '' ? undefined : scenario;
  };
};
