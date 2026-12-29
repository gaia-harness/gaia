/**
 * The park on a sentence the pull request wrote that is false or contradicts
 * another. On a whole-branch wording run no other reviewer reads those
 * sentences, so one left unfixed stops the run instead of being recorded.
 */
import {onOneLine} from '../residue/left-row.js';
import {settlingAccepts} from './accept-settle.js';
import {isAcceptedFinding} from './accept.js';
import {AuditStop} from './audit-stop.js';
import {authoredLines} from './authored-lines.js';
import {publicName} from './challenge.js';
import {findingsPark, isFindingsPark} from './discarded-test.js';
import {OWN_TEXT_DIFF} from './line-shift.js';
import {
  readProseSummary,
  WORDING_WEIGHT,
  wordingWeight,
} from './prose-summary.js';
import {LEFT_STANDING} from './review-scope.js';
import type {Finding, FlowContext} from './state.js';
import {PROSE_SOURCE} from './state.js';
import {git, showAt} from './step-helpers.js';

// A `--unified=0` line that adds text: not blank, not the new side's file
// header, and not a page's `updated:` date, which states nothing another
// sentence can contradict.
const ADDED_TEXT =
  /^\+(?!\+\+ "?(?:b\/|\/dev\/null)|updated: *(['"]?)\d{4}-\d\d-\d\d\1)(?=.*\S)/m;

/**
 * Whether the branch adds or changes a line of text in any Markdown file,
 * whatever git attributes the file has. Blank lines and `updated:` dates do not
 * count; a diff that cannot be read counts as one that does.
 */
const isLineAdded = (context: FlowContext): boolean => {
  const result = git(
    context,
    'diff',
    ...OWN_TEXT_DIFF,
    '--src-prefix=a/',
    '--dst-prefix=b/',
    `${context.base}...HEAD`,
    '--',
    // Every page this check covers is Markdown. The wiki state file, an image
    // and a generated bundle hold no sentences, and git would show the last two
    // as text here.
    ':(top)*.md'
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

/** Each unfixed wording finding that a sentence the pull request wrote is false, or that one it wrote contradicts another, less one a person accepted. */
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
      // A dispute is ruled from the requirements, which can repeat the false
      // claim, so a person decides.
      (finding.outcome === 'open' ||
        finding.outcome === 'disputed' ||
        LEFT_STANDING.includes(finding.outcome)) &&
      !isAcceptedFinding(accepts, finding) &&
      isFalseAndOwn(finding)
  );
};

/** Parks on what `standingFalseWording` finds. */
const parkOnFalseWording = (context: FlowContext): void => {
  const standing = standingFalseWording(context);
  const [first] = standing;

  if (first === undefined) return;

  // Nothing that reads a wiki page is left, and a rerun that an accept ends
  // checks every required check itself.
  context.state.isEveryStageRun = true;

  throw new AuditStop(
    'parked',
    `a sentence that is false, or contradicts another, was left unfixed: ${publicName(first)}`,
    standing
  );
};

/**
 * Runs `stage`. A park of its own on other findings also stops on the false
 * wording standing by then: once a person accepts a park that came after the
 * wording check, the rerun only carries that wording, so it would end clean on
 * what no person accepted.
 * A requirement-conflict park stays as it is: the next run after its accept is
 * the full audit, whose review reads the whole branch.
 */
const stoppingOnFalseWording = async (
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

    const widened = Object.assign(
      new AuditStop(verdict, message, [...stopping, ...added]),
      {isReasonShown, isUnfinishedOnly}
    );

    throw isFindingsPark(error) ? findingsPark(widened) : widened;
  }
};

/** Runs `stage`, and in a wording check of the whole branch parks on the false wording standing after it. */
export const checkingWording = async (
  context: FlowContext,
  stage: () => Promise<void>
): Promise<void> => {
  const plan = context.state.tier;

  if (plan?.tier !== 'prose' || plan.isWholeBranch !== true) {
    await stage();

    return;
  }

  await stoppingOnFalseWording(context, stage);
  parkOnFalseWording(context);
};
