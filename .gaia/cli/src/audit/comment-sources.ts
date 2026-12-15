/** What the summary comment says the audit judged against. */
import type {BriefSources} from './brief.js';
import {NO_REQUIREMENTS_LINE} from './brief.js';
import {listAnd, plural} from './comment-format.js';
import type {AuditSummary} from './comment.js';
import type {QuoteDrop} from './requirement-quotes.js';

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

// The distiller writes the id; one outside its `Q<n>` form is not echoed into
// the comment.
const requirementId = (id: string): string =>
  /^Q\d{1,4}$/.test(id) ? id : 'a requirement';

const quoteDropLabel = ({id, reason}: QuoteDrop): string =>
  `${requirementId(id)} (${reason})`;

// Names the closing issues treated as context only, so a reader sees which set
// no requirement, including any whose author's permission could not be read,
// then the closing references left unread, then how many distilled
// requirements the context-only filter dropped, then each one the quote check
// dropped with its reason. Empty when none applies.
const contextOnlyNote = ({
  contextOnlyDropped = 0,
  contextOnlyIssues = [],
  leftOutIssues = [],
  quoteDropped = [],
}: BriefSources): string => {
  const references = listAnd(contextOnlyIssues.map((number) => `#${number}`));
  const issuesNote =
    contextOnlyIssues.length === 0 ?
      ''
    : ` ${contextOnlyIssues.length === 1 ? 'Issue' : 'Issues'} ${references} ${contextOnlyIssues.length === 1 ? 'was' : 'were'} treated as context only: an issue whose author cannot write to the repository, or whose author's permission could not be read, sets no requirement.`;
  const leftOutNote =
    leftOutIssues.length === 0 ?
      ''
    : ` ${leftOutIssues.length === 1 ? 'Closing reference' : 'Closing references'} ${listAnd(leftOutIssues)} ${leftOutIssues.length === 1 ? 'was' : 'were'} left out: one outside this repository, or one the audit could not read, sets no requirement and gives no context.`;
  const droppedNote =
    contextOnlyDropped === 0 ? '' : (
      ` ${plural(contextOnlyDropped, 'requirement')} with a source or text the audit cannot trust ${contextOnlyDropped === 1 ? 'was' : 'were'} dropped.`
    );

  const quoteNote =
    quoteDropped.length === 0 ?
      ''
    : ` Dropped by the quote check, which keeps a requirement only when it quotes its trusted source word for word and the quote passes the secret check: ${listAnd(quoteDropped.map(quoteDropLabel))}.`;

  return `${issuesNote}${leftOutNote}${droppedNote}${quoteNote}`;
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
 * The warning for sources the distiller provably read to the end that left no
 * requirement, whether it found none or the context-only filter and the quote
 * check dropped every one; undefined otherwise.
 */
export const emptyBriefLine = (summary: AuditSummary): string | undefined => {
  const {requirements, sources} = summary;

  if (sources === undefined || requirements.length > 0) return undefined;

  const emptySources = emptySourcesText(sources);
  const isAnyDropped =
    (sources.contextOnlyDropped ?? 0) + (sources.quoteDropped?.length ?? 0) > 0;
  const outcome = isAnyDropped ? 'kept from' : 'found in';

  return emptySources === '' ? undefined : (
      `No requirement ${outcome} ${emptySources}; the audit judged against the code alone.${contextOnlyNote(sources)}`
    );
};

/** The summary's one "Judged against" line: the sources read and the requirement count. */
export const judgedAgainstLines = (summary: AuditSummary): string[] => {
  // A run the accepts alone cleared builds no brief, so there are no sources
  // to name. A run that tried to build a brief and failed is not that run.
  if (
    summary.accepted.length > 0 &&
    summary.sources === undefined &&
    summary.isDistillationFailed !== true
  ) {
    return [
      'Judged against nothing new; a person accepted every finding the last audit of this commit stopped on.',
    ];
  }

  const emptyBrief = emptyBriefLine(summary);

  if (emptyBrief !== undefined) return [emptyBrief];

  if (summary.sources === undefined) {
    // A failed distillation parks out of `buildBrief` before `state.sources`
    // is set; the flow records the park, since a publish that moved the head
    // rewrites the reason. The reason is not repeated here: the opening line
    // already gives it, and after a moved head it no longer names the distiller.
    if (summary.isDistillationFailed === true) {
      return [
        'No requirements: distillation failed; the audit stopped before judging anything.',
      ];
    }

    return [
      'Judged against nothing; the audit stopped before reading its sources.',
    ];
  }

  const {dropped, read} = sourcesText(summary.sources);
  const note = `${dropped}${contextOnlyNote(summary.sources)}`;
  const count = summary.requirements.length;

  return count === 0 ?
      [`${NO_REQUIREMENTS_LINE}${note}`]
    : [`Judged against ${read}: ${plural(count, 'requirement')}.${note}`];
};
