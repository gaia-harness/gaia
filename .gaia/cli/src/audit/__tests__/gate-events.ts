type EventRow = {
  call?: string;
  kind: string;
  name?: string;
  passed?: string;
  skipped?: string;
};

/** The rows of the event log a run wrote to the scripted files. */
export const readEvents = (
  files: ReadonlyMap<string, string>,
  auditFolder: string
): EventRow[] =>
  (files.get(`${auditFolder}/events.jsonl`) ?? '')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as EventRow);
