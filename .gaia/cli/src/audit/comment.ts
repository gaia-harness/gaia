/**
 * The audit's summary, rendered from what the run recorded. Nothing in
 * it gates; the local record holds the verdict. Diverted security findings
 * appear without their details.
 */
import path from 'node:path';
import type {RowLinks} from '../residue/left-row.js';
import {SUMMARY_MARKER} from '../residue/leftovers.js';
import type {ProcessResult} from '../util/run-process.js';
import type {Acceptance} from './accept.js';
import type {BriefSources} from './brief.js';
import {
  blockingQuestionsSection,
  descriptionSection,
  echoedAcceptSection,
  hasSecurityQuestion,
  SECURITY_QUESTION_NOTE,
  unfixedSections,
} from './comment-attention.js';
import {fixedSection, refutedSection} from './comment-closed.js';
import {deferralField, loopFindingFields} from './comment-deferred.js';
import {cutLines} from './comment-fit.js';
import {
  auditLabel,
  defuseMarkup,
  listText,
  totalCost,
} from './comment-format.js';
import {publicPath, sourceLabel} from './comment-labels.js';
import {
  keptSecurityLines,
  leftSection,
  withheldRowCount,
} from './comment-left.js';
import {notesSection} from './comment-notes.js';
import {offeredFields} from './comment-offer.js';
import {
  costLines,
  exceptionLine,
  openingSentence,
  verdictHeading,
} from './comment-opening.js';
import {emptyBriefLine} from './comment-sources.js';
import {testsLines} from './comment-tables.js';
import {publicCarried} from './comment-withheld.js';
import type {Effects} from './effects.js';
import {exemptedSection} from './exempted-files.js';
import {runBounded} from './gate.js';
import type {NoteFinding} from './note-finding.js';
import {oracleLine} from './oracle-notice.js';
import type {PricedCall} from './price-calls.js';
import {isStandingSecurity} from './security-record.js';
import type {SpecialistAuditSignal} from './signal.js';
import type {
  Finding,
  Leftover,
  ModelCallRecord,
  RecordRoute,
  RecordVerdict,
  Requirement,
  SecurityTestRecord,
  TestValueRecord,
} from './state.js';
import {appendEvent} from './state.js';
import {suiteFailureReasons} from './suite.js';
import type {TierPlan} from './tier.js';

export {SUMMARY_MARKER};

export const FINDINGS_START = '<!-- gaia-audit-findings:start -->';

export const FINDINGS_END = '<!-- gaia-audit-findings:end -->';

export type AuditSummary = {
  /** A person's accepts that settled this head's park. */
  accepted: readonly Acceptance[];
  calls: readonly ModelCallRecord[];
  ciNotOurs: readonly string[];
  /** Every head's accepts a rerun read as rulings; see `AuditState`. */
  everyAccept?: readonly Acceptance[];
  /** The files the branch newly exempts from a length limit; see `exemptedFiles`. */
  exemptedFiles?: readonly string[];
  findings: readonly Finding[];
  /** This run's PR review finished; see `AuditState`. */
  hasPrReviewRun?: boolean;
  head: string;
  /** The audited head's accepts a rerun read as rulings; see `AuditState`. */
  headAccepts?: readonly Acceptance[];
  /** No accept counts for this branch; see `AuditState`. */
  isAcceptUnavailable?: boolean;
  /** Whether a finding is on the pull request's own lines, for one no stage marked. */
  isAuthored?: (finding: Finding) => boolean;
  /** A requirement conflict parked the run; see `AuditState`. */
  isConflictPark?: boolean;
  /**
   * The run cut short no stage an accept still owes, also set by the parks that
   * can come before the CI wait; see `AuditState`.
   */
  isEveryStageRun: boolean;
  /** The pull request's head is not the audited one, so no finding can be accepted. */
  isHeadMoved?: boolean;
  /** `--loop` was given; names the audit when it stopped before routing. */
  isLoopRequested?: boolean;
  /** The park's reason says what the rows of its findings cannot; see `AuditStop`. */
  isReasonShown?: boolean;
  /** `--specialist` was given; names the audit when it stopped before routing. */
  isSpecialistRequested: boolean;
  isUnattended: boolean;
  /** The park's reason does not itself block the merge; see `AuditStop`. */
  isUnfinishedOnly?: boolean;
  /** `--wording` was given, so a rerun takes it too. */
  isWordingAsked?: boolean;
  leftovers: readonly Leftover[];
  /** Where the rows' titles link; absent, they are plain text. */
  links?: RowLinks;
  /** That HEAD is not where the run left it (`movedHeadReason`), or that the pull request's head is not the audited one or could not be read (`movedHead`). */
  movedHeadNote?: string;
  /** The rare and harmless findings it lists; see `AuditState`. */
  noteFindings?: readonly NoteFinding[];
  /** The advisory oracles' outcome; see `AuditState`. */
  oracles?: {advisories: number; unfinished: readonly string[]};
  /** What each call cost and its costliest model, in `calls` order; see `priceCalls`. */
  pricedCalls: readonly PricedCall[];
  /** The head this run's PR review read; see `AuditState`. */
  prReviewedHead?: string;
  reason: string;
  requirements: readonly Requirement[];
  /** The head the first review read, once it finished; see `AuditState`. */
  reviewedHead?: string;
  route: RecordRoute;
  routeReason: string;
  securityTests: readonly SecurityTestRecord[];
  /** The test-value rows the run started with; see `AuditState`. */
  seededTestRows?: readonly Leftover[];
  sources: BriefSources | undefined;
  specialistAuditSignal: SpecialistAuditSignal | undefined;
  /** The findings a park stopped on; empty for any other stop. */
  stoppingFindings: readonly Finding[];
  tests: readonly string[];
  testValue: TestValueRecord | undefined;
  /** The planned tier; absent runs in full. */
  tier?: TierPlan;
  /** The audited branch, set when HEAD is not where the run left it: the park then pushes nothing. */
  unpushedBranch?: string;
  verdict: RecordVerdict;
  wallSeconds: number;
  /** The accepts that only withhold text; see `AuditState`. */
  withheldAccepts?: readonly Acceptance[];
  /** Security findings an accepted park withheld; see `AuditState`. */
  withheldDeferred?: number;
  /** What `withheldDeferred` counts; see `AuditState`. */
  withheldProblems?: readonly string[];
};

// A suite failure can park with no finding listed, so nothing else says it
// holds up the merge.
const suiteBlocks = ({reason}: AuditSummary): string[] =>
  Object.values(suiteFailureReasons).some((start) => reason.startsWith(start)) ?
    ['The failing test suite blocks the merge.']
  : [];

const bulletSection = (heading: string, items: readonly string[]): string[] =>
  items.length === 0 ?
    []
  : [heading, '', ...items.map((item) => `- ${item}`), ''];

/** Opens each finding line of the findings span; `/gaia-codify` keys on it. */
export const FINDING_LINE_PREFIX = '<!-- gaia-audit-finding:';

/** What a finding-line field holds when its text is empty. */
export const EMPTY_FIELD_VALUE = 'none';

// A field value carries no space, so the key's fields split on spaces. The
// markup is defused after the collapse, and the spaces defusing adds become `_`:
// collapsing them to `-` would rebuild the comment delimiter it just broke.
const keyValue = (text: string): string =>
  defuseMarkup(text.trim().replaceAll(/\s+/g, '-')).replaceAll(' ', '_') ||
  EMPTY_FIELD_VALUE;

const runLine = (summary: AuditSummary): string =>
  `<!-- gaia-audit-run: v1 audit=${auditLabel(summary)} verdict=${summary.verdict} head=${summary.head} ${offeredFields(summary)} cost_usd=${totalCost(summary).toFixed(2)} wall_seconds=${summary.wallSeconds} calls=${summary.calls.length} findings=${summary.findings.length} -->`;

// The problems the summary only counts: this run's security findings and the
// rows it withholds that no finding of this run counts.
const divertedCount = (summary: AuditSummary): number =>
  summary.findings.filter((finding) => finding.isSecurity).length +
  withheldRowCount(summary);

/** The keyed findings span: the run's totals, one line per visible finding, then the diverted count. */
export const renderFindingsBlock = (summary: AuditSummary): string => {
  const visible = summary.findings.filter((finding) => !finding.isSecurity);

  return [
    FINDINGS_START,
    runLine(summary),
    ...visible.map(
      (finding) =>
        `${FINDING_LINE_PREFIX} v1 severity=${finding.severity} outcome=${finding.outcome} category=${keyValue(finding.category)} source=${keyValue(sourceLabel(finding.source).toLowerCase())} path=${keyValue(publicPath(finding))} line=${finding.line ?? 0}${auditLabel(summary) === 'loop' ? loopFindingFields(finding) : ''}${deferralField(finding)} -->`
    ),
    `<!-- gaia-audit-diverted: ${divertedCount(summary)} -->`,
    FINDINGS_END,
  ].join('\n');
};

const block = (lines: readonly string[]): string[] => {
  if (lines.length === 0) return [];

  return lines.at(-1) === '' ? [...lines] : [...lines, ''];
};

const lineBlock = (line: string | undefined): string[] =>
  line === undefined ? [] : [line, ''];

/**
 * The whole summary, marker first: the verdict heading, the sentence
 * built from counts, what a person must read, the residuals list, `steps`
 * (what a person can do about an unattended park whose park comment was
 * withheld), then the cost line and the hidden findings span. How the audit
 * ran stays in its folder and record.
 */
export const renderComment = (
  summary: AuditSummary,
  steps: readonly string[] = []
): string => {
  const isClean = summary.verdict === 'clean';
  const carried = publicCarried(summary);
  const diverted = divertedCount(summary);
  const unfixedCount =
    summary.findings.filter(isStandingSecurity).length +
    withheldRowCount(summary);
  const unfixed = unfixedCount === 0 ? '' : `, ${unfixedCount} not fixed`;
  const left = leftSection(summary, carried);
  const lines = [
    SUMMARY_MARKER,
    verdictHeading(summary),
    '',
    [openingSentence(summary, left.counts), ...suiteBlocks(summary)].join(' '),
    '',
    ...lineBlock(exceptionLine(summary)),
    ...lineBlock(emptyBriefLine(summary)),
    ...lineBlock(oracleLine(summary)),
    ...(isClean ?
      descriptionSection(summary, carried)
    : [
        ...blockingQuestionsSection(summary),
        ...unfixedSections(summary, {isWithSteps: steps.length > 0}),
      ]),
    ...refutedSection(summary),
    ...echoedAcceptSection(summary),
    ...bulletSection(
      '### Required checks that fail for a reason the pull request did not cause',
      summary.ciNotOurs.map(listText)
    ),
    ...exemptedSection(summary),
    ...block(testsLines(summary)),
    ...block(keptSecurityLines(summary)),
    ...(diverted === 0 ?
      []
    : [
        `Diverted security findings: ${diverted}${unfixed} (recorded locally, not shown).`,
        '',
      ]),
    // A park lists it under the open requirement questions.
    ...(isClean && hasSecurityQuestion(summary) ?
      [SECURITY_QUESTION_NOTE, '']
    : []),
    // Before the deferred and leftovers spans: these lines are model-written.
    ...fixedSection(summary),
    ...notesSection(summary),
    ...block(left.lines),
    // After the leftovers span, which a reader takes from its last marker, so
    // the steps must hold no model-written text.
    ...block(steps),
    ...cutLines(summary.links?.cut),
    ...costLines(summary),
    '',
    renderFindingsBlock(summary),
  ];

  return `${lines.join('\n')}\n`;
};

const LOCAL_REFERENCE_PLACEHOLDER = '[local path]';

// A row title's link into the repository at a commit. It names a tracked file,
// so an id in it is part of that file's public name, and the placeholder's
// space would break the link.
const REPOSITORY_LINK =
  /(\]\(https:\/\/[^\s()]+\/blob\/[\da-f]{40}\/[^\s()]*#L\d+\))/;

// Replaces `match` in `text`: a path everywhere, an id outside those links.
const withoutReference = (text: string, match: string): string =>
  match.includes('/') ?
    text.replaceAll(match, LOCAL_REFERENCE_PLACEHOLDER)
  : text
      .split(REPOSITORY_LINK)
      .map((part, index) =>
        index % 2 === 1 ?
          part
        : part.replaceAll(match, LOCAL_REFERENCE_PLACEHOLDER)
      )
      .join('');

// A reference as the text holds it, and as a row's title does: with its
// brackets, backslashes and backticks escaped.
const spellingsOf = (reference: string): ReadonlySet<string> =>
  new Set([reference, reference.replaceAll(/[[\\\]`]/g, String.raw`\$&`)]);

const WITHHELD_REASON =
  'withheld: the machine-local reference scan could not run.';

/** What GitHub gets in place of a text the scan could not check. */
export const UNCHECKED_TEXT_PLACEHOLDER = `[${WITHHELD_REASON}]`;

// No session says an unattended run's next step, so its text does.
const UNATTENDED_UNCHECKED_TEXT_PLACEHOLDER = `[${WITHHELD_REASON} Run the audit again.]`;

// One grep pass over a comment-sized text; a stall would hang publish.
const SCRUB_SCAN_TIMEOUT_SECONDS = 60;

/** `machine-local-ref-lib.sh text` over `text`: exit 0 clean, 1 with hits. */
export const scanMachineLocal = (
  context: {effects: Effects; machineryRoot: string; root: string},
  text: string
): ProcessResult =>
  runBounded(context, SCRUB_SCAN_TIMEOUT_SECONDS, {
    argv: [
      'bash',
      path.join(
        context.machineryRoot,
        '.gaia/scripts/machine-local-ref-lib.sh'
      ),
      'text',
      '-',
    ],
    input: text,
  });

type ScrubContext = {
  auditFolder: string;
  effects: Effects;
  /** See `AuditState`: withheld text then says what to do next. */
  isUnattended?: boolean;
  machineryRoot: string;
  mainRoot: string;
  root: string;
};

/**
 * Text bound for GitHub, with every machine-local reference replaced: the
 * checkout paths, and each hit `machine-local-ref-lib.sh text` reports. A
 * scan that does not answer is logged and fails closed: the text is withheld,
 * keeping only a leading summary marker, by which a later run collapses the
 * withheld summary. Only exit 0, or exit 1 with a hit it can parse, is an answer:
 * `effects.run` also reports a child that never ran, or was killed, as exit 1.
 * That child is the bounded-run wrapper, and the runner returns the scan's
 * output so far, so a wrapper killed after a hit line reads as an answer.
 */
export const scrubForGitHubChecked = (
  context: ScrubContext,
  text: string
): {isWithheld: boolean; text: string} => {
  const {auditFolder, effects, isUnattended, machineryRoot, mainRoot, root} =
    context;
  let scrubbed = text;

  // A worktree lives under the main checkout, so its longer path goes first.
  for (const prefix of [root, mainRoot].flatMap((each) => [
    ...spellingsOf(each),
  ])) {
    scrubbed = scrubbed.replaceAll(prefix, LOCAL_REFERENCE_PLACEHOLDER);
  }

  // The scan reads a path to the next space, quote or parenthesis, and takes one
  // whose identifying folder holds a bracket or a backslash for a placeholder,
  // so for the scan alone a title's escapes go and the markup a row puts right
  // after it is set apart.
  const scan = scanMachineLocal(
    {effects, machineryRoot, root},
    scrubbed.replaceAll(/\\([[\\\]`])/g, '$1').replaceAll(/\]\(|<br>/g, ' $&')
  );
  const matches = scan.stdout
    .split('\n')
    .map((line) => /^line \d+: (.+)$/.exec(line)?.[1])
    .filter((match): match is string => match !== undefined && match !== '');
  const isAnswered =
    scan.exitCode === 0 || (scan.exitCode === 1 && matches.length > 0);

  if (!isAnswered) {
    appendEvent(effects, auditFolder, {
      exitCode: scan.exitCode,
      kind: 'scrub-scan-failed',
      stderr: scan.stderr.slice(-500),
    });

    const placeholder =
      isUnattended === true ?
        UNATTENDED_UNCHECKED_TEXT_PLACEHOLDER
      : UNCHECKED_TEXT_PLACEHOLDER;

    return {
      isWithheld: true,
      text:
        text.startsWith(`${SUMMARY_MARKER}\n`) ?
          `${SUMMARY_MARKER}\n${placeholder}\n`
        : placeholder,
    };
  }

  for (const match of new Set(
    matches.flatMap((each) => [...spellingsOf(each)])
  )) {
    scrubbed = withoutReference(scrubbed, match);
  }

  return {isWithheld: false, text: scrubbed};
};

/** `scrubForGitHubChecked`'s text alone. */
export const scrubForGitHub = (context: ScrubContext, text: string): string =>
  scrubForGitHubChecked(context, text).text;
