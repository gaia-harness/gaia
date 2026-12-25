/** One entry for two findings that reviews, or a review and the wording check, of the same head raised on the same line. */
import {dropFindings} from './re-raised-minors.js';
import {isCarried} from './re-report.js';
import {joinedSummary} from './same-defect.js';
import type {Finding, FlowContext} from './state.js';
import {
  isCriticalOrMajor,
  logEvent,
  PROSE_SOURCE,
  severities,
} from './state.js';

/** What the scenario of a joined entry opens with, for the fixer, the judge and the comment alike. */
export const JOINED_NOTICE =
  'This line was reported twice, and the two reports may mean two separate defects. This entry is fixed, refuted or settled only when that holds for both.';

/**
 * Whether `finding` may join another: open, on a line of a known commit, not
 * carried from an earlier run and no sibling of another finding. A requirement
 * conflict, or any other finding with a direction, keeps its own entry, since the
 * direction answers only it; the wording check gives every finding a direction,
 * which the joined entry keeps. A Critical or Major its reviewer flagged security
 * keeps its own too, since the check of the merge base proves one finding.
 */
const isJoinable = (context: FlowContext, finding: Finding): boolean =>
  finding.outcome === 'open' &&
  // A review can give 0 when it has no line.
  (finding.line ?? 0) > 0 &&
  finding.raisedAt !== undefined &&
  finding.isSibling !== true &&
  (finding.direction === undefined || finding.source === PROSE_SOURCE) &&
  finding.challenger !== 'requirement-conflict' &&
  !(finding.isFlaggedSecurity === true && isCriticalOrMajor(finding)) &&
  !isCarried(context, finding);

const isSamePlace = (one: Finding, other: Finding): boolean =>
  one.source !== other.source &&
  one.raisedAt === other.raisedAt &&
  one.line === other.line &&
  (one.trackedFile ?? one.file) === (other.trackedFile ?? other.file);

const quoted = (finding: Finding): string =>
  `${finding.summary}: ${finding.failureScenario}`;

// The wording check's direction limits its fix to that sentence, which must not
// hold for the other defect of the entry.
const joinedDirection = (direction: string): string =>
  `${direction}\nThat covers only the prose finding of the two. Repair the other as its own description asks, in code where it needs that.`;

// Joins `other` into `kept`. The entry takes the higher severity with the
// challenger's verdict on it, and any security mark.
const joinInto = (kept: Finding, other: Finding): void => {
  if (severities.indexOf(other.severity) < severities.indexOf(kept.severity)) {
    kept.severity = other.severity;
    kept.challenger = other.challenger;
    kept.challengerText = other.challengerText;
    kept.isChallenged = other.isChallenged;
  }

  kept.isJoined = true;
  kept.failureScenario = `${JOINED_NOTICE}\nFirst: ${quoted(kept)}\nSecond: ${quoted(other)}`;
  kept.summary = joinedSummary([kept.summary, other.summary]);
  kept.notes.push(...other.notes, `joined with ${other.id}`);

  const direction = kept.direction ?? other.direction;

  if (direction !== undefined) kept.direction = joinedDirection(direction);

  if (other.isFlaggedSecurity === true) kept.isFlaggedSecurity = true;

  if (other.isSecurity) {
    kept.isSecurityByWords =
      (!kept.isSecurity || kept.isSecurityByWords === true) &&
      other.isSecurityByWords === true;
    kept.isSecurity = true;
  }
};

/**
 * Joins the findings of `found` that two reviews, or a review and the wording
 * check, of one head raised on the same file and line, and drops the second of
 * each pair from the run. Called after the challengers, so each text has its own
 * verdict and a refuted one never takes the other with it. Returns whether a
 * finding is still held, for the caller's own lists.
 */
export const joinSameLine = (
  context: FlowContext,
  found: readonly Finding[]
): ((finding: Finding) => boolean) => {
  const dropped = new Set<Finding>();
  const joinable = found.filter((finding) => isJoinable(context, finding));

  for (const [index, kept] of joinable.entries()) {
    const other = joinable
      .slice(index + 1)
      .find((later) => !dropped.has(later) && isSamePlace(kept, later));

    if (!dropped.has(kept) && other !== undefined) {
      logEvent(context, {
        finding: kept.id,
        joined: other.id,
        kind: 'findings-joined',
      });
      joinInto(kept, other);
      dropped.add(other);
    }
  }

  return dropFindings(context, dropped);
};
