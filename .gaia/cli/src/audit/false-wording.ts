/**
 * The park on a sentence the pull request wrote that is false or contradicts
 * another. On a whole-branch wording run no other reviewer reads those
 * sentences, so one left unfixed stops the run instead of being recorded.
 */
import {onOneLine} from '../residue/left-row.js';
import {settlingAccepts} from './accept-settle.js';
import {isAcceptedFinding} from './accept.js';
import type {Acceptance} from './accept.js';
import {AuditStop} from './audit-stop.js';
import {authoredLines} from './authored-lines.js';
import {publicName} from './challenge.js';
import {quotedText} from './prose-repeats.js';
import {
  readProseSummary,
  WORDING_WEIGHT,
  wordingWeight,
} from './prose-summary.js';
import {isSameLine} from './re-raised-minors.js';
import {LEFT_STANDING} from './review-scope.js';
import type {Finding, FlowContext} from './state.js';
import {PROSE_SOURCE} from './state.js';
import {git, showAt} from './step-helpers.js';
import {STATE_FILE} from './tier-wiki.js';

// A `--unified=0` line that adds text: not blank, not the new side's file
// header, and not a page's `updated:` date, which states nothing another
// sentence can contradict.
const ADDED_TEXT =
  /^\+(?!\+\+ "?(?:b\/|\/dev\/null)|updated: *(['"]?)\d{4}-\d\d-\d\d\1)(?=.*\S)/m;

/**
 * Whether the branch adds or changes a line of text anywhere. Blank lines,
 * `updated:` dates and the wiki state file do not count; a diff that cannot be
 * read counts as one that does.
 */
const isLineAdded = (context: FlowContext): boolean => {
  const result = git(
    context,
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    '--unified=0',
    `${context.base}...HEAD`,
    '--',
    // Its values are bookkeeping, not sentences.
    `:(top,exclude)${STATE_FILE}`
  );

  return result.exitCode !== 0 || ADDED_TEXT.test(result.stdout);
};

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
  const first = onOneLine(lines[line - 1] ?? '');
  const wanted = onOneLine(quote);

  if (first === '' || wanted === '') return undefined;

  // The quote may start anywhere on its first line and run on past its end.
  const longest = first.length + 1 + wanted.length;
  let covered = '';

  for (let last = line; last <= lines.length; last += 1) {
    covered = onOneLine(`${covered} ${lines[last - 1] ?? ''}`);

    const start = covered.indexOf(wanted);

    if (start >= first.length) return undefined;

    if (start !== -1) {
      return Array.from({length: last - line + 1}, (_, index) => line + index);
    }

    if (covered.length > longest) return undefined;
  }

  return undefined;
};

/**
 * Whether `finding` is a dispute that a person's accept can have decided: the
 * brief the dispute reads lists each one that is not for security. A later
 * check may quote more or less of the accepted sentence, so either text may
 * hold the other. As in `isSameProseDefect`, an accept covers no weightier
 * criterion, and one that may name a contradiction only on its own head.
 */
const isRuledDispute = (
  accepts: readonly Acceptance[],
  finding: Finding
): boolean => {
  const read = readProseSummary(finding.summary);

  if (finding.outcome !== 'disputed' || read === undefined) return false;

  const raised = onOneLine(read.text);
  const weight = wordingWeight(finding.summary);

  return accepts.some(({finding: accepted, head}) => {
    const before = readProseSummary(accepted.summary);

    if (before === undefined || accepted.isSecurity) return false;

    const text = onOneLine(before.text);

    return (
      accepted.file === finding.file &&
      text !== '' &&
      raised !== '' &&
      (raised.includes(text) || text.includes(raised)) &&
      weight <= wordingWeight(accepted.summary) &&
      (weight < WORDING_WEIGHT.always ||
        (head !== undefined && head === finding.raisedAt))
    );
  });
};

/**
 * Whether a later finding of the run had the sentence `finding` disputed fixed.
 * One of a lighter criterion says nothing about what the dispute was over.
 */
const isFixedLater = (context: FlowContext, finding: Finding): boolean => {
  const {findings} = context.state;
  const text = quotedText(finding);

  return (
    finding.outcome === 'disputed' &&
    text !== undefined &&
    findings
      .slice(findings.indexOf(finding) + 1)
      .some(
        (later) =>
          later.source === PROSE_SOURCE &&
          later.outcome === 'fixed' &&
          later.file === finding.file &&
          quotedText(later) === text &&
          wordingWeight(later.summary) >= wordingWeight(finding.summary) &&
          isSameLine(context, finding, later)
      )
  );
};

/** Each unfixed wording finding that a sentence the pull request wrote is false, or that one it wrote contradicts another, less one a person accepted or a later fix repaired. */
const standingFalseWording = (context: FlowContext): Finding[] => {
  const accepts = settlingAccepts(context.state);
  const isAuthored = authoredLines(context);

  const isFalseAndOwn = (finding: Finding): boolean => {
    const read = readProseSummary(finding.summary);

    const weight = wordingWeight(finding.summary);

    if (read === undefined) return true;
    if (weight === WORDING_WEIGHT.never) return false;

    const lines = quotedLines(context, finding, read.text);

    return (
      lines === undefined ||
      lines.some((line) => isAuthored({...finding, line})) ||
      // The other side of a contradiction is not named, so any added line can
      // be it.
      (weight === WORDING_WEIGHT.always && isLineAdded(context))
    );
  };

  return context.state.findings.filter(
    (finding) =>
      finding.source === PROSE_SOURCE &&
      // A dispute rests on the requirements, which can repeat the false claim,
      // so a person rules on it.
      (finding.outcome === 'open' ||
        finding.outcome === 'disputed' ||
        LEFT_STANDING.includes(finding.outcome)) &&
      !isAcceptedFinding(accepts, finding) &&
      !isRuledDispute(accepts, finding) &&
      !isFixedLater(context, finding) &&
      isFalseAndOwn(finding)
  );
};

/** Parks on what `standingFalseWording` finds. */
export const parkOnFalseWording = (context: FlowContext): void => {
  const standing = standingFalseWording(context);
  const [first] = standing;

  if (first === undefined) return;

  // Nothing but the CI wait is left, and a rerun that an accept ends checks
  // every required check itself.
  context.state.isEveryStageRun = true;

  throw new AuditStop(
    'parked',
    `a sentence that is false, or contradicts another, was left unfixed: ${publicName(first)}`,
    standing
  );
};

/**
 * Runs `stage`. A park of its own on other findings also stops on the false
 * wording standing by then: once a person accepts a park, the rerun only
 * carries that wording, so it would end clean on what no person accepted.
 * A requirement-conflict park stays as it is: the next run after its accept is
 * the full audit, whose review reads the whole branch.
 */
export const stoppingOnFalseWording = async (
  context: FlowContext,
  stage: () => Promise<void>
): Promise<void> => {
  try {
    await stage();
  } catch (error) {
    if (
      !(error instanceof AuditStop) ||
      error.stopping.length === 0 ||
      context.state.isConflictPark === true
    ) {
      throw error;
    }

    const {isReasonShown, isUnfinishedOnly, message, stopping, verdict} = error;
    const added = standingFalseWording(context).filter(
      (finding) => !stopping.includes(finding)
    );

    throw Object.assign(
      new AuditStop(verdict, message, [...stopping, ...added]),
      {isReasonShown, isUnfinishedOnly}
    );
  }
};
