/**
 * The audit's one PR comment, rendered from what the run recorded. Nothing in
 * it gates; the local record holds the verdict. Diverted security findings
 * appear only as a count.
 */
import path from 'node:path';
import {renderLeftovers, SUMMARY_MARKER} from '../residue/leftovers.js';
import type {ProcessResult} from '../util/run-process.js';
import type {Acceptance} from './accept.js';
import type {BriefSources} from './brief.js';
import {
  blockingQuestionsSection,
  echoedAcceptSection,
  hasSecurityQuestion,
  refutedSection,
  SECURITY_QUESTION_NOTE,
  unfixedSection,
} from './comment-attention.js';
import {
  deferralField,
  deferredSection,
  loopFindingFields,
} from './comment-deferred.js';
import {
  asSentenceEnd,
  auditLabel,
  capitalized,
  defuseMarkup,
  duration,
  isSpecialistAudit,
  listText,
  money,
  plural,
  totalCost,
} from './comment-format.js';
import {offeredFields, offerLines, tierLines} from './comment-offer.js';
import {judgedAgainstLines} from './comment-sources.js';
import {costSection, oracleSection, testsLines} from './comment-tables.js';
import type {Effects} from './effects.js';
import {runBounded} from './gate.js';
import {acceptedLines} from './park-comment.js';
import type {PricedCall} from './price-calls.js';
import {carriedFindings} from './record-tier-fields.js';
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
  StageTiming,
  TestValueRecord,
} from './state.js';
import {appendEvent, findingOutcomes} from './state.js';
import type {TierPlan} from './tier.js';

export {SUMMARY_MARKER};

export const FINDINGS_START = '<!-- gaia-audit-findings:start -->';

export const FINDINGS_END = '<!-- gaia-audit-findings:end -->';

export type AuditSummary = {
  /** A person's accepts that settled this head's park. */
  accepted: readonly Acceptance[];
  calls: readonly ModelCallRecord[];
  ciPreexisting: readonly string[];
  findings: readonly Finding[];
  /** This run's PR review finished; see `AuditState`. */
  hasPrReviewRun?: boolean;
  head: string;
  /** No accept counts for this branch; see `AuditState`. */
  isAcceptUnavailable?: boolean;
  /** A requirement conflict parked the run; see `AuditState`. */
  isConflictPark?: boolean;
  /** The distiller failed; see `AuditState`. */
  isDistillationFailed?: boolean;
  /** The flow reached its end; see `AuditState`. */
  isEveryStageRun: boolean;
  /** `--loop` was given; names the audit when it stopped before routing. */
  isLoopRequested?: boolean;
  /** `--specialist` was given; names the audit when it stopped before routing. */
  isSpecialistRequested: boolean;
  isUnattended: boolean;
  leftovers: readonly Leftover[];
  oracles: string;
  /** Ledger-priced dollars and costliest model per call, in `calls` order. */
  pricedCalls: readonly PricedCall[];
  /** The head this run's PR review read; see `AuditState`. */
  prReviewedHead?: string;
  reason: string;
  requirements: readonly Requirement[];
  /** The head the first review read, once it finished; see `AuditState`. */
  reviewedHead?: string;
  route: RecordRoute;
  routeReason: string;
  rulings: readonly string[];
  securityTests: readonly SecurityTestRecord[];
  sources: BriefSources | undefined;
  specialistAuditSignal: SpecialistAuditSignal | undefined;
  /** Stages that make no model call, timed; see `AuditState`. */
  stageTimings?: readonly StageTiming[];
  /** The findings a park stopped on; empty for any other stop. */
  stoppingFindings: readonly Finding[];
  tests: readonly string[];
  testValue: TestValueRecord | undefined;
  /** The planned tier; absent runs in full. */
  tier?: TierPlan;
  verdict: RecordVerdict;
  wallSeconds: number;
};

/** The step a finding came from, named as the cost table names it. */
const sourceLabel = (source: string): string => {
  if (source.includes('fix-review')) return 'Fix review';
  if (source === 'pr-review') return 'PR review';
  if (source === 'ci') return 'CI';
  if (source === 'final-gate') return 'Final gate';
  if (source.startsWith('security-test')) return 'Security test';
  if (source.endsWith('review')) return 'Review';

  return source;
};

const findingsOutcome = (findings: readonly Finding[]): string => {
  if (findings.length === 0) return 'no findings';

  const tiers = new Set(findings.map((finding) => finding.severity));
  const [only] = tiers;
  const noun =
    tiers.size === 1 && only !== undefined ?
      plural(findings.length, `${only} finding`)
    : plural(findings.length, 'finding');
  const counts = findingOutcomes
    .map(
      (outcome) =>
        [
          outcome,
          findings.filter((finding) => finding.outcome === outcome).length,
        ] as const
    )
    .filter(([, count]) => count > 0);
  const [first] = counts;

  if (counts.length === 1 && first !== undefined) {
    return findings.length === 1 ?
        `${noun}, ${first[0]}`
      : `${noun}, all ${first[0]}`;
  }

  const tally = counts
    .map(([outcome, count]) => `${count} ${outcome}`)
    .join(', ');

  return `${noun}; ${tally}`;
};

// The visible findings' outcome. A run whose every finding was diverted says
// so rather than `no findings`, which the diverted count below contradicts.
const openingOutcome = (findings: readonly Finding[]): string => {
  const visible = findings.filter((finding) => !finding.isSecurity);
  const diverted = findings.length - visible.length;

  if (visible.length === 0 && diverted > 0) {
    return `no findings shown; ${plural(diverted, 'security finding')} diverted`;
  }

  return findingsOutcome(visible);
};

const openingLines = (summary: AuditSummary): string[] => {
  const line =
    summary.verdict === 'clean' ?
      `${capitalized(openingOutcome(summary.findings))}. ${money(totalCost(summary))}, ${duration(summary.wallSeconds)}.`
    : `${capitalized(summary.verdict)} because ${asSentenceEnd(defuseMarkup(summary.reason.replaceAll(/\s+/g, ' ').trim()))}`;

  return [`## GAIA audit: ${summary.verdict}`, '', line];
};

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

/** The keyed findings span: the run's totals, then one line per visible finding. */
export const renderFindingsBlock = (summary: AuditSummary): string => {
  const visible = summary.findings.filter((finding) => !finding.isSecurity);
  const diverted = summary.findings.length - visible.length;

  return [
    FINDINGS_START,
    runLine(summary),
    ...visible.map(
      (finding) =>
        `${FINDING_LINE_PREFIX} v1 severity=${finding.severity} outcome=${finding.outcome} category=${keyValue(finding.category)} source=${keyValue(sourceLabel(finding.source).toLowerCase())} path=${keyValue(finding.file)} line=${finding.line ?? 0}${auditLabel(summary) === 'loop' ? loopFindingFields(finding) : ''}${deferralField(finding)} -->`
    ),
    `<!-- gaia-audit-diverted: ${diverted} -->`,
    FINDINGS_END,
  ].join('\n');
};

/** The specialist audit's rulings and oracle results, folded. */
const specialistDetails = (summary: AuditSummary): string[] => {
  const body = [
    ...bulletSection(
      '### Challenger and judge rulings',
      summary.rulings.map(listText)
    ),
    ...(summary.oracles === '' ? [] : [...oracleSection(summary.oracles), '']),
  ];

  return body.length === 0 ?
      []
    : [
        '<details><summary>Challenger rulings and oracles</summary>',
        '',
        ...body,
        '</details>',
        '',
      ];
};

const block = (lines: readonly string[]): string[] =>
  lines.length === 0 ? [] : [...lines, ''];

/**
 * The whole summary comment, marker first: the verdict, cost and time, then
 * only what still needs a person. `underHeading` is what a person can do
 * about a park, and `quoted` the findings it quotes.
 */
export const renderComment = (
  summary: AuditSummary,
  underHeading: readonly string[] = [],
  quoted: readonly Pick<Finding, 'id'>[] = []
): string => {
  const isClean = summary.verdict === 'clean';
  const diverted = summary.findings.filter(
    (finding) => finding.isSecurity
  ).length;
  const unfixedCount = summary.findings.filter(isStandingSecurity).length;
  const unfixed = unfixedCount === 0 ? '' : `, ${unfixedCount} not fixed`;
  const lines = [
    SUMMARY_MARKER,
    ...openingLines(summary),
    '',
    ...costSection(summary),
    '',
    ...block(underHeading),
    // A park lists what a person must do first; the rulings fold follows.
    ...(isClean && isSpecialistAudit(summary) ?
      specialistDetails(summary)
    : []),
    ...(isClean ?
      []
    : [
        ...blockingQuestionsSection(summary),
        ...unfixedSection(summary, quoted),
        ...(isSpecialistAudit(summary) ? specialistDetails(summary) : []),
      ]),
    ...block(tierLines(summary)),
    ...block(offerLines(summary)),
    ...block(judgedAgainstLines(summary)),
    ...block(acceptedLines(summary.accepted)),
    ...echoedAcceptSection(summary.findings),
    ...refutedSection(summary.findings),
    ...bulletSection(
      '### Checks already red before the audit',
      summary.ciPreexisting.map(listText)
    ),
    ...block(testsLines(summary)),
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
    ...deferredSection(summary.findings, carriedFindings(summary)),
    renderLeftovers(summary.leftovers),
    '',
    renderFindingsBlock(summary),
  ];

  return `${lines.join('\n')}\n`;
};

const LOCAL_REFERENCE_PLACEHOLDER = '[local path]';

/** What GitHub gets in place of a text the scan could not check. */
export const UNCHECKED_TEXT_PLACEHOLDER =
  '[withheld: the machine-local reference scan could not run. Run the audit again.]';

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
  machineryRoot: string;
  mainRoot: string;
  root: string;
};

/**
 * Text bound for GitHub, with every machine-local reference replaced: the
 * checkout paths, and each hit `machine-local-ref-lib.sh text` reports. A
 * scan that does not answer is logged and fails closed: the text is withheld,
 * keeping only a leading summary marker, which the next publish finds its
 * comment by. Only exit 0, or exit 1 with a hit it can parse, is an answer:
 * `effects.run` also reports a child that never ran, or was killed, as exit 1.
 * That child is the bounded-run wrapper, and the runner returns the scan's
 * output so far, so a wrapper killed after a hit line reads as an answer.
 */
export const scrubForGitHubChecked = (
  context: ScrubContext,
  text: string
): {isWithheld: boolean; text: string} => {
  const {auditFolder, effects, machineryRoot, mainRoot, root} = context;
  let scrubbed = text;

  // A worktree lives under the main checkout, so its longer path goes first.
  for (const prefix of [root, mainRoot]) {
    scrubbed = scrubbed.replaceAll(prefix, LOCAL_REFERENCE_PLACEHOLDER);
  }

  const scan = scanMachineLocal({effects, machineryRoot, root}, scrubbed);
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

    return {
      isWithheld: true,
      text:
        text.startsWith(`${SUMMARY_MARKER}\n`) ?
          `${SUMMARY_MARKER}\n${UNCHECKED_TEXT_PLACEHOLDER}\n`
        : UNCHECKED_TEXT_PLACEHOLDER,
    };
  }

  for (const match of new Set(matches)) {
    scrubbed = scrubbed.replaceAll(match, LOCAL_REFERENCE_PLACEHOLDER);
  }

  return {isWithheld: false, text: scrubbed};
};

/** `scrubForGitHubChecked`'s text alone. */
export const scrubForGitHub = (context: ScrubContext, text: string): string =>
  scrubForGitHubChecked(context, text).text;
