/**
 * The parts a finding's row in the audit summary is built from: the row
 * itself, its accept number and notes, and the section the rows sit in.
 */
import {leftRowLines} from '../residue/left-row.js';
import type {LeftRow} from '../residue/left-row.js';
import {numberStopping} from './accept.js';
import {asSentenceEnd, firstSentence, listText} from './comment-format.js';
import {findingLabel} from './comment-labels.js';
import type {AuditSummary} from './comment.js';
import {NOT_DOUBLE_CHECKED} from './park-comment.js';
import type {Finding} from './state.js';

/** One finding's row in the summary's lists, with its link and its label on a rerun. */
export const findingRow = (
  summary: Pick<AuditSummary, 'links' | 'tier'>,
  finding: Pick<
    Finding,
    | 'failureScenario'
    | 'file'
    | 'id'
    | 'isRequirementUnchecked'
    | 'line'
    | 'raisedAt'
    | 'requirement'
    | 'severity'
    | 'summary'
  >,
  extra: Pick<LeftRow, 'isBare' | 'note' | 'number' | 'question' | 'tag'> = {}
): string[] => {
  const label = findingLabel(summary, finding);

  return leftRowLines(
    {
      file: finding.file || '-',
      ...(finding.failureScenario === '' ?
        {}
      : {impact: finding.failureScenario}),
      ...(label === undefined ? {} : {label}),
      lines: [finding.line ?? 0],
      ...(finding.raisedAt === undefined ? {} : {raisedAt: finding.raisedAt}),
      // A claim no check answered on is for the record only.
      ...((
        finding.requirement === undefined ||
        finding.isRequirementUnchecked === true
      ) ?
        {}
      : {requirement: finding.requirement.text}),
      severity: finding.severity,
      summary: finding.summary,
      ...extra,
    },
    summary.links
  );
};

/** A row with no fold ends in a blank line; one blank line closes the section either way. */
export const rowSection = (
  heading: string,
  rows: readonly string[]
): string[] =>
  rows.length === 0 ?
    []
  : [heading, '', ...(rows.at(-1) === '' ? rows.slice(0, -1) : rows), ''];

/**
 * The number each finding's `audit-accept` line takes, the stopping file's,
 * security findings included. Shown only when a person reads the lines on the
 * pull request and there are several; a moved head lists none to accept.
 */
export const acceptNumbers = (
  summary: AuditSummary
): ReadonlyMap<string, number> =>
  (
    summary.isUnattended &&
    summary.isHeadMoved !== true &&
    summary.stoppingFindings.length > 1
  ) ?
    new Map(
      numberStopping(summary.stoppingFindings).map(({id, number}) => [
        id,
        number,
      ])
    )
  : new Map();

/** The row's `number` field, absent when the finding shows none. */
export const numberField = (
  numbers: ReadonlyMap<string, number>,
  {id}: Finding
): Pick<LeftRow, 'number'> => {
  const number = numbers.get(id);

  return number === undefined ? {} : {number};
};

/**
 * The row's `note` field on a blocking finding whose challenger call failed
 * twice.
 */
export const uncheckedField = ({challenger}: Finding): Pick<LeftRow, 'note'> =>
  challenger === 'not-challenged' ? {note: NOT_DOUBLE_CHECKED} : {};

/** Who or what refuted a finding, and why. */
export const refutationNote = ({outcome, refutation}: Finding): string =>
  `${refutation?.by ?? (outcome === 'disputed' ? 'Requirements' : 'Challenger')}: ${asSentenceEnd(firstSentence(listText(refutation?.reason ?? '')) || 'no reason recorded')}`;
