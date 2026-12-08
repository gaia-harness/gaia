/** What the summary comment says the audit judged against. */
import type {BriefSources} from './brief.js';
import {NO_REQUIREMENTS_LINE, requirementLine} from './brief.js';
import {cell, listAnd, plural} from './comment-format.js';
import type {AuditSummary} from './comment.js';

const sourcesText = (sources: BriefSources): string => {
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
  const noIssues = sources.issues.length === 0 ? '; no closing issues' : '';
  const dropped =
    sources.droppedRows === 0 ?
      ''
    : ` The ${sources.droppedRows} oldest captured prompts were left out to fit the input cap.`;

  return `${listAnd(items)}${noIssues}.${dropped}`;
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

/** The summary's "Judged against" lines: the sources read and the requirements. */
export const judgedAgainstLines = (summary: AuditSummary): string[] => {
  const read =
    summary.sources === undefined ?
      'nothing; the audit stopped before reading its sources.'
    : sourcesText(summary.sources);
  const {requirements, sources} = summary;
  const count = requirements.length;
  const emptySources = sources === undefined ? '' : emptySourcesText(sources);

  // Sources the distiller provably read to the end, yet no requirement.
  if (count === 0 && emptySources !== '') {
    return [
      `No requirement found in ${emptySources}; the audit judged against the code alone.`,
    ];
  }

  if (count === 0) {
    return [`**Judged against:** ${read} ${NO_REQUIREMENTS_LINE}`];
  }

  return [
    `**Judged against:** ${read} ${plural(count, 'requirement')}:`,
    ...requirements.map((requirement) =>
      requirementLine({...requirement, text: cell(requirement.text)})
    ),
  ];
};
