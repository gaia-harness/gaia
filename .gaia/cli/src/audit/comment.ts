/**
 * The audit's one PR comment, rendered from what the run recorded. Nothing in
 * it gates; the local record holds the verdict. Diverted security findings
 * appear only as a count.
 */
import path from 'node:path';
import {renderLeftovers, SUMMARY_MARKER} from '../residue/leftovers.js';
import type {ProcessResult} from '../util/run-process.js';
import type {BriefSources} from './brief.js';
import {NO_REQUIREMENTS_LINE, requirementLine} from './brief.js';
import {
  asSentenceEnd,
  cell,
  codeSpan,
  duration,
  isSpecialistAudit,
  listAnd,
  listOr,
  money,
  plural,
  totalCost,
} from './comment-format.js';
import {offeredFields, offerLines} from './comment-offer.js';
import {costSection, oracleSection, testsSection} from './comment-tables.js';
import type {Effects} from './effects.js';
import {runBounded} from './gate.js';
import type {PricedCall} from './publish.js';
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
import {appendEvent, findingOutcomes, severities} from './state.js';

export {SUMMARY_MARKER};

export const FINDINGS_START = '<!-- gaia-audit-findings:start -->';

export const FINDINGS_END = '<!-- gaia-audit-findings:end -->';

export type AuditSummary = {
  calls: readonly ModelCallRecord[];
  ciPreexisting: readonly string[];
  findings: readonly Finding[];
  head: string;
  /** `--specialist` was given; names the audit when it stopped before routing. */
  isSpecialistRequested: boolean;
  leftovers: readonly Leftover[];
  oracles: string;
  /** Ledger-priced dollars and costliest model per call, in `calls` order. */
  pricedCalls: readonly PricedCall[];
  reason: string;
  requirementQuestions: readonly string[];
  requirements: readonly Requirement[];
  route: RecordRoute;
  routeReason: string;
  rulings: readonly string[];
  securityTests: readonly SecurityTestRecord[];
  sources: BriefSources | undefined;
  specialistAuditSignal: SpecialistAuditSignal | undefined;
  tests: readonly string[];
  testValue: TestValueRecord | undefined;
  verdict: RecordVerdict;
  wallSeconds: number;
};

const where = (finding: Finding): string =>
  finding.line === undefined ? finding.file : `${finding.file}:${finding.line}`;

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
  const name = isSpecialistAudit(summary) ? 'Specialist audit' : 'Audit';
  const subject = `**${name}** of \`${summary.head.slice(0, 9)}\``;
  const figures = `${money(totalCost(summary))}, ${duration(summary.wallSeconds)}, ${plural(summary.calls.length, 'model call')}.`;
  const line =
    summary.verdict === 'clean' ?
      `${subject}: ${openingOutcome(summary.findings)}. ${figures}`
    : `${subject}: ${summary.verdict} because ${asSentenceEnd(summary.reason)}`;

  return [`## GAIA audit: ${summary.verdict}`, '', line];
};

const sourcesText = (sources: BriefSources): string => {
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
  const noIssues = sources.issues.length === 0 ? '; no closing issues' : '';
  const dropped =
    sources.droppedRows === 0 ?
      ''
    : ` The ${sources.droppedRows} oldest captured prompts were left out to fit the input cap.`;

  return `${listAnd(items)}${noIssues}.${dropped}`;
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

const judgedAgainstLines = (summary: AuditSummary): string[] => {
  const read =
    summary.sources === undefined ?
      'nothing; the audit stopped before reading its sources.'
    : sourcesText(summary.sources);
  const {requirements, sources} = summary;
  const count = requirements.length;
  const emptySources = sources === undefined ? '' : emptySourcesText(sources);

  // Sources the distiller provably read to the end, yet no requirement.
  if (count === 0 && emptySources !== '') {
    return [
      `No requirement found in ${emptySources}; the audit judged against the code alone.`,
    ];
  }

  if (count === 0) {
    return [`**Judged against:** ${read} ${NO_REQUIREMENTS_LINE}`];
  }

  return [
    `**Judged against:** ${read} ${plural(count, 'requirement')}:`,
    ...requirements.map((requirement) =>
      requirementLine({...requirement, text: cell(requirement.text)})
    ),
  ];
};

const findingSection = (findings: readonly Finding[]): string[] => {
  const visible = findings.filter((finding) => !finding.isSecurity);
  const rows = severities.flatMap((severity) =>
    visible
      .filter((finding) => finding.severity === severity)
      .map((finding) => {
        const challenger =
          finding.challenger === undefined ?
            ''
          : `; challenger ${finding.challenger}`;

        return `| ${severity} | ${codeSpan(cell(where(finding)))} | ${cell(finding.summary)} | ${sourceLabel(finding.source)} | ${finding.outcome}${challenger} |`;
      })
  );

  return [
    '### Findings',
    '',
    '| Severity | Where | Finding | Source | Outcome |',
    '| --- | --- | --- | --- | --- |',
    ...(rows.length === 0 ? ['| - | - | none | - | - |'] : rows),
  ];
};

const bulletSection = (heading: string, items: readonly string[]): string[] =>
  items.length === 0 ?
    []
  : [heading, '', ...items.map((item) => `- ${item}`), ''];

// A field value carries no space, so the key's fields split on spaces.
const keyValue = (text: string): string =>
  text.trim().replaceAll(/\s+/g, '-') || 'none';

const runLine = (summary: AuditSummary): string => {
  const audit = isSpecialistAudit(summary) ? 'specialist' : 'default';

  return `<!-- gaia-audit-run: v1 audit=${audit} verdict=${summary.verdict} ${offeredFields(summary)} cost_usd=${totalCost(summary).toFixed(2)} wall_seconds=${summary.wallSeconds} calls=${summary.calls.length} findings=${summary.findings.length} -->`;
};

/** The keyed findings span: the run's totals, then one line per visible finding. */
export const renderFindingsBlock = (summary: AuditSummary): string => {
  const visible = summary.findings.filter((finding) => !finding.isSecurity);
  const diverted = summary.findings.length - visible.length;

  return [
    FINDINGS_START,
    runLine(summary),
    ...visible.map(
      (finding) =>
        `<!-- gaia-audit-finding: v1 severity=${finding.severity} outcome=${finding.outcome} category=${keyValue(finding.category)} source=${keyValue(sourceLabel(finding.source).toLowerCase())} path=${keyValue(finding.file)} line=${finding.line ?? 0} -->`
    ),
    `<!-- gaia-audit-diverted: ${diverted} -->`,
    FINDINGS_END,
  ].join('\n');
};

// The sections a run left empty fold into one line; the specialist-only ones
// are named only when the specialist audit ran. Challengers run only on the
// specialist route: the light route skips them.
const emptySections = (
  summary: AuditSummary,
  polish: readonly string[]
): string[] => {
  const isSpecialist = isSpecialistAudit(summary);

  return [
    ...(summary.route === 'specialist' && summary.rulings.length === 0 ?
      ['challenger or judge rulings']
    : []),
    ...(polish.length === 0 ? ['polish'] : []),
    ...(summary.requirementQuestions.length === 0 ?
      ['open requirement questions']
    : []),
    ...(isSpecialist && summary.oracles === '' ? ['oracles'] : []),
    ...(summary.ciPreexisting.length === 0 ?
      ['checks already red before the audit']
    : []),
  ];
};

// A run that stopped early may never have reached the review or CI, so it
// claims only that nothing was recorded, not that all was clear.
const emptyLead = (verdict: AuditSummary['verdict']): string =>
  verdict === 'clean' ?
    'Nothing to report for'
  : 'Nothing recorded before the audit stopped for';

/** The whole summary comment, marker first. */
export const renderComment = (summary: AuditSummary): string => {
  const isSpecialist = isSpecialistAudit(summary);
  const polish = summary.findings
    .filter((finding) => finding.outcome === 'polish' && !finding.isSecurity)
    .map((finding) => `${codeSpan(where(finding))} ${cell(finding.summary)}`);
  const diverted = summary.findings.filter(
    (finding) => finding.isSecurity
  ).length;
  const empty = emptySections(summary, polish);
  const offer = offerLines(summary);
  const lines = [
    SUMMARY_MARKER,
    ...openingLines(summary),
    '',
    ...(offer.length === 0 ? [] : [...offer, '']),
    ...judgedAgainstLines(summary),
    '',
    ...findingSection(summary.findings),
    '',
    ...(isSpecialist ?
      bulletSection('### Challenger and judge rulings', summary.rulings)
    : []),
    ...bulletSection(
      '### Open requirement questions',
      summary.requirementQuestions
    ),
    ...bulletSection('### Polish recorded (not fixed)', polish),
    ...testsSection(summary),
    '',
    ...(isSpecialist && summary.oracles !== '' ?
      [...oracleSection(summary.oracles), '']
    : []),
    ...bulletSection(
      '### Checks already red before the audit',
      summary.ciPreexisting.map(cell)
    ),
    ...(empty.length === 0 ?
      []
    : [
        `${emptyLead(summary.verdict)} ${listOr(empty)}.${isSpecialist ? '' : ' Challenger rulings and oracles belong to the specialist audit, which did not run.'}`,
        '',
      ]),
    ...(diverted === 0 ?
      []
    : [
        `Diverted security findings: ${diverted} (recorded locally, not shown).`,
        '',
      ]),
    ...costSection(summary),
    '',
    renderLeftovers(summary.leftovers),
    '',
    renderFindingsBlock(summary),
  ];

  return `${lines.join('\n')}\n`;
};

const LOCAL_REFERENCE_PLACEHOLDER = '[local path]';

// One grep pass over a comment-sized text; a stall would hang publish.
const SCRUB_SCAN_TIMEOUT_SECONDS = 60;

// `machine-local-ref-lib.sh text` exits 2 when it cannot scan; `runBounded`
// exits 124 at its deadline. Either leaves the scan's hits unknown.
const SCAN_FAILED_EXITS = new Set([2, 124]);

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

/**
 * Text bound for GitHub, with every machine-local reference replaced: the
 * checkout paths, and each hit `machine-local-ref-lib.sh text` reports. A
 * scan that cannot run leaves the path replacements in force and is logged.
 */
export const scrubForGitHub = (
  context: {
    auditFolder: string;
    effects: Effects;
    machineryRoot: string;
    mainRoot: string;
    root: string;
  },
  text: string
): string => {
  const {auditFolder, effects, machineryRoot, mainRoot, root} = context;
  let scrubbed = text;

  // A worktree lives under the main checkout, so its longer path goes first.
  for (const prefix of [root, mainRoot]) {
    scrubbed = scrubbed.replaceAll(prefix, LOCAL_REFERENCE_PLACEHOLDER);
  }

  const scan = scanMachineLocal({effects, machineryRoot, root}, scrubbed);

  if (SCAN_FAILED_EXITS.has(scan.exitCode)) {
    appendEvent(effects, auditFolder, {
      kind: 'scrub-scan-failed',
      stderr: scan.stderr.slice(-500),
    });
  }

  const matches = scan.stdout
    .split('\n')
    .map((line) => /^line \d+: (.+)$/.exec(line)?.[1])
    .filter((match): match is string => match !== undefined && match !== '');

  for (const match of new Set(matches)) {
    scrubbed = scrubbed.replaceAll(match, LOCAL_REFERENCE_PLACEHOLDER);
  }

  return scrubbed;
};
