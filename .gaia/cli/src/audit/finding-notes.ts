/** A finding's notes across runs, and the unsettled question they leave. */
import type {RecordFinding} from './record.js';
import type {Finding} from './state.js';

const CARRIED_NOTE = 'carried from ';

/** A carried finding's notes: the fixer notes its record kept, then where it was carried from, which closes them off from this run's. */
export const carriedNotes = (
  prior: Pick<RecordFinding, 'notes'>,
  from: string
): string[] => [...(prior.notes ?? []), `${CARRIED_NOTE}${from}`];

/** The notes this run added to a finding, after any it carried from an earlier run. */
export const thisRunNotes = ({notes}: Pick<Finding, 'notes'>): string[] =>
  notes.slice(notes.findLastIndex((note) => note.startsWith(CARRIED_NOTE)) + 1);

// A leftover finding says why it was left when anything recorded why: the
// question itself, or the driver's line when a requirement conflict or a
// dispute the requirements were silent on gave none. A dispute the brief
// answered (`BRIEF-REQUIRES` or `BRIEF-CONTRADICTS`) is not unsettled: the
// requirements settled it. An earlier run's dispute is not read: its record
// kept the line if it was still unsettled then.
export const unsettledQuestion = (
  finding: Pick<Finding, 'challenger' | 'notes' | 'question' | 'unsettled'>
): string | undefined => {
  if (finding.question !== undefined) return finding.question;

  if (finding.challenger === 'requirement-conflict') {
    return 'the challenger found a requirement conflict and stated no question';
  }

  return (
      thisRunNotes(finding).some(
        (note) =>
          note.startsWith('dispute:') && note.includes('; brief: BRIEF-SILENT')
      )
    ) ?
      'the fixer disputed it and no requirement question was recorded'
    : finding.unsettled;
};
