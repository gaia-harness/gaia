/**
 * The park on a false sentence the pull request wrote. On a whole-branch
 * wording run no other reviewer reads those sentences, so one left unfixed
 * stops the run instead of being recorded.
 */
import {onOneLine} from '../residue/left-row.js';
import {settlingAccepts} from './accept-settle.js';
import {isAcceptedFinding} from './accept.js';
import {authoredLines} from './authored-lines.js';
import {publicName} from './challenge.js';
import {AuditStop} from './model.js';
import {readProseSummary} from './prose-summary.js';
import {LEFT_STANDING} from './review-scope.js';
import type {Finding, FlowContext} from './state.js';
import {PROSE_SOURCE} from './state.js';
import {showAt} from './step-helpers.js';

// The prompt's criteria (prose-check.md) that call a true sentence badly
// written. Any other criterion, one this list has never seen included, counts
// as calling it false.
const STYLE_CRITERIA = new Set(['brief', 'leading-words', 'no-op']);

/**
 * The lines the quoted text covers, from the one the finding names; undefined
 * when it does not start on that line.
 */
const quotedLines = (
  context: FlowContext,
  finding: Finding,
  quote: string
): number[] | undefined => {
  const {file, line = 0, raisedAt = 'HEAD', trackedFile = file} = finding;
  const lines = showAt(context, raisedAt, trackedFile)?.split('\n') ?? [];
  const first = lines[line - 1];
  const wanted = onOneLine(quote);

  if (first === undefined || wanted === '') return undefined;

  // The quote may start anywhere on its first line and run on past its end.
  const longest = onOneLine(first).length + 1 + wanted.length;
  let covered = '';

  for (let last = line; last <= lines.length; last += 1) {
    covered = onOneLine(`${covered} ${lines[last - 1] ?? ''}`);

    if (covered.includes(wanted)) {
      return Array.from({length: last - line + 1}, (_, index) => line + index);
    }

    if (covered.length > longest) return undefined;
  }

  return undefined;
};

/** Parks on each unfixed wording finding that a sentence the pull request wrote is false, less one a person accepted. */
export const parkOnFalseWording = (context: FlowContext): void => {
  const accepts = settlingAccepts(context.state);
  const isAuthored = authoredLines(context);

  const isFalseAndOwn = (finding: Finding): boolean => {
    const read = readProseSummary(finding.summary);

    if (read === undefined) return true;

    const {criterion, text} = read;

    if (STYLE_CRITERIA.has(criterion)) return false;
    // One side of a contradiction is always on a changed line: the prompt
    // reports an older line only when the changes made it false.
    if (criterion === 'consistent') return true;

    const lines = quotedLines(context, finding, text);

    return (
      lines === undefined ||
      lines.some((line) => isAuthored({...finding, line}))
    );
  };

  const standing = context.state.findings.filter(
    (finding) =>
      finding.source === PROSE_SOURCE &&
      (finding.outcome === 'open' || LEFT_STANDING.includes(finding.outcome)) &&
      !isAcceptedFinding(accepts, finding) &&
      isFalseAndOwn(finding)
  );
  const [first] = standing;

  if (first === undefined) return;

  // Nothing but the CI wait is left, and a rerun that an accept ends checks
  // every required check itself.
  context.state.isEveryStageRun = true;

  throw new AuditStop(
    'parked',
    `a false sentence the pull request wrote was left unfixed: ${publicName(first)}`,
    standing
  );
};
