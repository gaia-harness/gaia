/**
 * The level below Minor: a true finding that is rare and harmless. It never
 * joins the audit's findings, so no step can fix, challenge, park on, carry or
 * tally it; only the summary lists it.
 */
import {citedLine} from './re-report.js';
import type {Finding, FlowContext} from './state.js';
import {isSecurityCategory, stringOrEmpty} from './step-helpers.js';

/** The word a review gives as the severity of a note. */
const NOTE_SEVERITY = 'note';

export type NoteFinding = {
  file: string;
  /** The tracked files could not be listed, so `file` may be another spelling of one. */
  isUnlisted?: boolean;
  line?: number;
  rareCase: string;
  source: string;
  summary: string;
  trackedFile?: string;
  worstOutcome: string;
};

/** Whether a review graded `entry` a note, whether or not it may be one. */
export const isGradedNote = ({severity}: Record<string, unknown>): boolean =>
  typeof severity === 'string' && severity.toLowerCase() === NOTE_SEVERITY;

// The review of an audit's own fix may keep the severity Minor on a break it
// calls rare and harmless.
const isHarmlessMinor = ({
  rare_and_harmless: rareAndHarmless,
  severity,
}: Record<string, unknown>): boolean =>
  rareAndHarmless === true &&
  typeof severity === 'string' &&
  severity.toLowerCase() === 'minor';

const caseOf = (
  entry: Record<string, unknown>
): Pick<NoteFinding, 'rareCase' | 'worstOutcome'> | undefined => {
  const rareCase = stringOrEmpty(entry.rare_case).trim();
  const worstOutcome = stringOrEmpty(entry.worst_outcome).trim();

  return rareCase === '' || worstOutcome === '' ?
      undefined
    : {rareCase, worstOutcome};
};

/**
 * The mark of a graded note that names its case. One that `readNote` refuses for
 * its requirement is still rare and harmless when the brief rejects the claim.
 */
export const harmlessNoteMark = (
  entry: Record<string, unknown>
): Pick<Finding, 'isRareAndHarmless'> =>
  isGradedNote(entry) && caseOf(entry) !== undefined ?
    {isRareAndHarmless: true}
  : {};

/** Gives a note whose category is security the security mark. */
export const withSecurityMark = (
  entry: Record<string, unknown>
): Record<string, unknown> =>
  (isGradedNote(entry) || isHarmlessMinor(entry)) && isSecurityCategory(entry) ?
    {...entry, security: true}
  : entry;

/**
 * The note `entry` is; undefined for any other finding, for a security one, for
 * one that does not name both its rare case and its worst outcome, and for one
 * that names a stated requirement, which a check of the brief has to read.
 */
export const readNote = (
  entry: Record<string, unknown>,
  place: Pick<NoteFinding, 'file' | 'isUnlisted' | 'source' | 'trackedFile'>
): NoteFinding | undefined => {
  const named = caseOf(entry);

  if (
    (!isGradedNote(entry) && !isHarmlessMinor(entry)) ||
    entry.security === true ||
    (typeof entry.requirement === 'object' && entry.requirement !== null) ||
    named === undefined
  ) {
    return undefined;
  }

  const line = citedLine(entry.line);

  return {
    ...place,
    ...(line === undefined ? {} : {line}),
    ...named,
    summary: stringOrEmpty(entry.summary).trim(),
  };
};

/** Keeps `note` for the summary. */
export const addNote = (
  {state}: Pick<FlowContext, 'state'>,
  note: NoteFinding
): void => {
  state.noteFindings = [...(state.noteFindings ?? []), note];
};
