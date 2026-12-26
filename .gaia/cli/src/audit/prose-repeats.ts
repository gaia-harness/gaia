/** A prose finding a later check raises again after this run recorded it: one entry is kept, unless that would lose a park. */
import {onOneLine, PROSE_CHECK_QUOTE} from '../residue/left-row.js';
import {wordingWeight} from './prose-summary.js';
import {dropFindings, isSameLine} from './re-raised-minors.js';
import {isCarried} from './re-report.js';
import {LEFT_STANDING} from './review-scope.js';
import type {Finding, FlowContext} from './state.js';
import {PROSE_SOURCE} from './state.js';

// The criterion and the suggested fix are worded anew by each check; the text
// it quotes is the defect. A quoted comment can wrap over lines, which the
// pattern does not cross.
export const quotedText = ({summary}: Finding): string | undefined =>
  PROSE_CHECK_QUOTE.exec(onOneLine(summary))?.[0];

/** Why a wording finding is recorded when no fix of it was committed. */
export const NO_FIX_LANDED = 'no fix of it landed';

/** The same, when its own fix ended with no commit. */
export const FIX_COMMITTED_NOTHING = 'its fix committed nothing';

const isUntried = ({notes}: Finding): boolean =>
  notes.some(
    (note) =>
      note.endsWith(NO_FIX_LANDED) || note.endsWith(FIX_COMMITTED_NOTHING)
  );

// Whether dropping one of the two keeps the criterion that parks more readily:
// the raised one stays when no fix landed on the entry, else the entry does.
const isParkKept = (entry: Finding, raised: Finding): boolean => {
  const entryWeight = wordingWeight(entry.summary);
  const raisedWeight = wordingWeight(raised.summary);

  return isUntried(entry) ?
      raisedWeight >= entryWeight
    : raisedWeight <= entryWeight;
};

/**
 * `raised` less each finding that quotes the same text, on the same line of the
 * same file, as one a fix of this run already left standing. The one dropped
 * leaves the run too, so the comment lists the defect once. A match no fix ever
 * landed on is dropped instead, so the one raised still gets its fix. Both stay
 * when the one to drop has the criterion that parks more readily: dropping it
 * would lose the park.
 */
export const foldRepeats = (
  context: FlowContext,
  raised: readonly Finding[]
): Finding[] => {
  const left = context.state.findings.filter(
    (finding) =>
      finding.source === PROSE_SOURCE &&
      LEFT_STANDING.includes(finding.outcome) &&
      !raised.includes(finding) &&
      !isCarried(context, finding)
  );
  const repeats = new Set<Finding>();
  const superseded = new Set<Finding>();

  for (const finding of raised) {
    const text = quotedText(finding);
    const prior = left.find(
      (entry) =>
        text !== undefined &&
        quotedText(entry) === text &&
        isParkKept(entry, finding) &&
        entry.file === finding.file &&
        isSameLine(context, entry, finding)
    );

    if (prior !== undefined && isUntried(prior)) {
      finding.notes.push(`raised before as ${prior.id}`);
      superseded.add(prior);
    } else if (prior !== undefined) {
      prior.notes.push(`raised again as ${finding.id}`);
      repeats.add(finding);
    }
  }

  return raised.filter(
    dropFindings(context, new Set([...repeats, ...superseded]))
  );
};
