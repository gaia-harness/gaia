/** What the summary comment says the audit judged against. */
import type {BriefSources} from './brief.js';
import {NO_REQUIREMENTS_LINE} from './brief.js';
import {cell, listAnd, plural} from './comment-format.js';
import type {AuditSummary} from './comment.js';

// The sources read, with no closing period, then the note on capture rows
// left out to fit the input cap.
const sourcesText = (
  sources: BriefSources
): {dropped: string; read: string} => {
  const issueReferences = sources.issues.map((number) => `#${number}`);
  const issues =
    sources.issues.length === 0 ?
      []
    : [
        `${sources.issues.length === 1 ? 'issue' : 'issues'} ${listAnd(issueReferences)}`,
      ];
  const captured =
    sources.captureRows === 0 ?
      'no captured prompts'
    : `${plural(sources.captureRows, 'captured prompt')} from ${plural(sources.sessions, 'session')}`;
  const items = [
    ...(sources.usedPrDescription ? ['the PR description'] : []),
    ...issues,
    captured,
  ];
  const dropped =
    sources.droppedRows === 0 ?
      ''
    : ` The ${sources.droppedRows} oldest captured prompts were left out to fit the input cap.`;

  return {dropped, read: listAnd(items)};
};

// The approved wording joins with no serial comma, unlike `listAnd`. Empty
// when there was no source at all.
const emptySourcesText = (sources: BriefSources): string => {
  const items = [
    ...(sources.captureRows > 0 ?
      [plural(sources.captureRows, 'captured prompt')]
    : []),
    ...(sources.usedPrDescription ? ['the PR description'] : []),
    ...(sources.issues.length > 0 ?
      [plural(sources.issues.length, 'closing issue')]
    : []),
  ];
  const last = items.pop() ?? '';

  return items.length === 0 ? last : `${items.join(', ')} and ${last}`;
};

/**
 * The warning for sources the distiller provably read to the end that held no
 * requirement; undefined otherwise.
 */
export const emptyBriefLine = (summary: AuditSummary): string | undefined => {
  const {requirements, sources} = summary;
  const emptySources = sources === undefined ? '' : emptySourcesText(sources);

  return requirements.length === 0 && emptySources !== '' ?
      `No requirement found in ${emptySources}; the audit judged against the code alone.`
    : undefined;
};

/** The summary's one "Judged against" line: the sources read and the requirement count. */
export const judgedAgainstLines = (summary: AuditSummary): string[] => {
  // A run the accepts alone cleared builds no brief, so there are no sources
  // to name.
  if (summary.accepted.length > 0 && summary.sources === undefined) {
    return [
      'Judged against nothing new; a person accepted every finding the last audit of this commit stopped on.',
    ];
  }

  if (summary.sources === undefined) {
    // A distiller stop throws out of `buildBrief` before `state.sources` is
    // set; the flow records it, since a publish that moved the head rewrites
    // the reason.
    if (summary.isDistillationFailed === true) {
      return [
        `No requirements: distillation failed (${cell(summary.reason).replace(/\.$/, '')}); the audit stopped before judging anything.`,
      ];
    }

    return [
      'Judged against nothing; the audit stopped before reading its sources.',
    ];
  }

  const {dropped, read} = sourcesText(summary.sources);
  const count = summary.requirements.length;

  const emptyBrief = emptyBriefLine(summary);

  if (count === 0) {
    return emptyBrief === undefined ?
        [`Judged against ${read}. ${NO_REQUIREMENTS_LINE}${dropped}`]
      : [`Judged against ${read}: 0 requirements.${dropped}`, emptyBrief];
  }

  return [`Judged against ${read}: ${plural(count, 'requirement')}.${dropped}`];
};
