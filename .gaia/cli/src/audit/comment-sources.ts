/** The summary comment's warning when the audit's sources left no requirement. */
import type {BriefSources} from './brief.js';
import {listAnd, plural} from './comment-format.js';
import type {AuditSummary} from './comment.js';
import type {QuoteDrop} from './requirement-quotes.js';

// The distiller writes the id; one outside its `Q<n>` form is not echoed into
// the comment.
const requirementId = (id: string): string =>
  /^Q\d{1,4}$/.test(id) ? id : 'a requirement';

const quoteDropLabel = ({id, reason}: QuoteDrop): string =>
  `${requirementId(id)} (${reason})`;

// How many distilled requirements the context-only filter dropped, then each
// one the quote check dropped with its reason; the exception line names the
// closing issues not used. Empty when none applies.
const droppedRequirementsNote = ({
  contextOnlyDropped = 0,
  quoteDropped = [],
}: BriefSources): string => {
  const droppedNote =
    contextOnlyDropped === 0 ? '' : (
      ` ${plural(contextOnlyDropped, 'requirement')} with a source or text the audit cannot trust ${contextOnlyDropped === 1 ? 'was' : 'were'} dropped.`
    );

  const quoteNote =
    quoteDropped.length === 0 ?
      ''
    : ` Dropped by the quote check, which keeps a requirement only when it quotes its trusted source word for word and the quote passes the secret check: ${listAnd(quoteDropped.map(quoteDropLabel))}.`;

  return `${droppedNote}${quoteNote}`;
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
      `No requirement ${outcome} ${emptySources}; the audit judged against the code alone.${droppedRequirementsNote(sources)}`
    );
};
