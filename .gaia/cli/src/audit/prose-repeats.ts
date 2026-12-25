/** A prose finding a later check raises again after a fix of this run left it: the recorded entry is kept. */
import {DRIVER_PROSE_QUOTE} from '../residue/left-row.js';
import {isSameLine} from './re-raised-minors.js';
import {isCarried} from './re-report.js';
import {LEFT_STANDING} from './review-scope.js';
import type {Finding, FlowContext} from './state.js';
import {PROSE_SOURCE} from './state.js';

// The criterion and the suggested fix are worded anew by each check; the text
// it quotes is the defect.
const quotedText = ({summary}: Finding): string | undefined =>
  DRIVER_PROSE_QUOTE.exec(summary)?.[0];

/**
 * `raised` less each finding that quotes the same text, on the same line of the
 * same file, as one a fix of this run already left standing. The one dropped
 * leaves the run too, so the comment lists the defect once.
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

  for (const finding of raised) {
    const text = quotedText(finding);
    const prior = left.find(
      (entry) =>
        text !== undefined &&
        quotedText(entry) === text &&
        entry.file === finding.file &&
        isSameLine(context, entry, finding)
    );

    if (prior !== undefined) {
      prior.notes.push(`raised again as ${finding.id}`);
      repeats.add(finding);
    }
  }

  context.state.findings = context.state.findings.filter(
    (finding) => !repeats.has(finding)
  );

  return raised.filter((finding) => !repeats.has(finding));
};
