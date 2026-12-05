/**
 * The audit's one PR comment, rendered from what the run recorded. Nothing in
 * it gates; the local record holds the verdict. Diverted security findings
 * appear only as a count.
 */
import path from 'node:path';
import {renderLeftovers} from '../residue/leftovers.js';
import type {BriefSources} from './brief.js';
import {NO_REQUIREMENTS_LINE, requirementLine} from './brief.js';
import type {Effects} from './effects.js';
import type {
  Finding,
  Leftover,
  ModelCallRecord,
  RecordRoute,
  RecordVerdict,
  Requirement,
} from './state.js';
import {appendEvent, severities} from './state.js';

/** The first line of the summary comment; the driver finds it by this. */
export const SUMMARY_MARKER = '<!-- gaia-audit-summary -->';

export const FINDINGS_START = '<!-- gaia-audit-findings:start -->';

export const FINDINGS_END = '<!-- gaia-audit-findings:end -->';

export type AuditSummary = {
  /** Ledger-priced dollars per call, in `calls` order. */
  callCostsUsd: readonly number[];
  calls: readonly ModelCallRecord[];
  ciPreexisting: readonly string[];
  findings: readonly Finding[];
  head: string;
  leftovers: readonly Leftover[];
  oracles: string;
  reason: string;
  requirementQuestions: readonly string[];
  requirements: readonly Requirement[];
  route: RecordRoute;
  routeReason: string;
  rulings: readonly string[];
  sources: BriefSources | undefined;
  tests: readonly string[];
  verdict: RecordVerdict;
  wallSeconds: number;
};

const money = (dollars: number): string => `$${dollars.toFixed(2)}`;

const duration = (seconds: number): string =>
  `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`;

const cell = (text: string): string =>
  text
    .replaceAll('|', String.raw`\|`)
    .replaceAll(/\s+/g, ' ')
    .trim();

const bullets = (items: readonly string[], empty: string): string[] =>
  items.length === 0 ? [`- ${empty}`] : items.map((item) => `- ${item}`);

const where = (finding: Finding): string =>
  finding.line === undefined ? finding.file : `${finding.file}:${finding.line}`;

const verdictLine = (summary: AuditSummary): string[] => {
  const reason = summary.reason === '' ? '' : `: ${summary.reason}`;

  return [
    `## GAIA audit: ${summary.verdict}${reason}`,
    '',
    `Head \`${summary.head}\`. Route: **${summary.route}** (${summary.routeReason}).`,
  ];
};

const sourcesLine = (sources: BriefSources | undefined): string => {
  if (sources === undefined) return 'Sources: none read.';

  const issueList = sources.issues.map((number) => `#${number}`).join(', ');
  const parts = [
    `${sources.captureRows} captured rows from ${sources.sessions} sessions`,
    sources.issues.length === 0 ? 'no closing issues' : `issues ${issueList}`,
    sources.usedPrDescription ? 'the PR description' : 'no PR description',
  ];
  const dropped =
    sources.droppedRows === 0 ?
      ''
    : ` The ${sources.droppedRows} oldest captured rows were left out to fit the input cap.`;

  return `Sources: ${parts.join(', ')}.${dropped}`;
};

const requirementSection = (summary: AuditSummary): string[] => [
  '### Requirements judged against',
  '',
  sourcesLine(summary.sources),
  '',
  ...(summary.requirements.length === 0 ?
    [NO_REQUIREMENTS_LINE]
  : summary.requirements.map((requirement) =>
      requirementLine({...requirement, text: cell(requirement.text)})
    )),
];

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

        return `| ${severity} | \`${cell(where(finding))}\` | ${cell(finding.summary)} | ${finding.source} | ${finding.outcome}${challenger} |`;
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

const costSection = (summary: AuditSummary): string[] => {
  const total = summary.callCostsUsd.reduce((sum, cost) => sum + cost, 0);
  const rows = summary.calls.map(
    (call, index) =>
      `| ${call.step} | ${call.model} | ${money(summary.callCostsUsd[index] ?? 0)} | ${duration(call.wallSeconds)} |`
  );

  return [
    '### Cost and time',
    '',
    `Audit model cost ${money(total)}, wall ${duration(summary.wallSeconds)}, ${summary.calls.length} model calls.`,
    '',
    '| Step | Model | Cost | Time |',
    '| --- | --- | --- | --- |',
    ...(rows.length === 0 ? ['| - | - | - | - |'] : rows),
  ];
};

// A field value carries no space, so the key's fields split on spaces.
const keyValue = (text: string): string =>
  text.trim().replaceAll(/\s+/g, '-') || 'none';

/** The keyed findings span: one machine-readable line per visible finding. */
export const renderFindingsBlock = (findings: readonly Finding[]): string => {
  const visible = findings.filter((finding) => !finding.isSecurity);
  const diverted = findings.length - visible.length;

  return [
    FINDINGS_START,
    ...visible.map(
      (finding) =>
        `<!-- gaia-audit-finding: v1 severity=${finding.severity} outcome=${finding.outcome} category=${keyValue(finding.category)} path=${keyValue(finding.file)} line=${finding.line ?? 0} -->`
    ),
    `<!-- gaia-audit-diverted: ${diverted} -->`,
    FINDINGS_END,
  ].join('\n');
};

/** The whole summary comment, marker first. */
export const renderComment = (summary: AuditSummary): string => {
  const polish = summary.findings.filter(
    (finding) => finding.outcome === 'polish' && !finding.isSecurity
  );
  const diverted = summary.findings.filter((finding) => finding.isSecurity);
  const lines = [
    SUMMARY_MARKER,
    ...verdictLine(summary),
    '',
    ...requirementSection(summary),
    '',
    ...findingSection(summary.findings),
    '',
    '### Polish recorded (not fixed)',
    '',
    ...bullets(
      polish.map((finding) => `\`${where(finding)}\` ${cell(finding.summary)}`),
      'none'
    ),
    '',
    '### Open requirement questions',
    '',
    ...bullets(summary.requirementQuestions, 'none'),
    '',
    '### Challenger and judge rulings',
    '',
    ...bullets(summary.rulings, 'none'),
    '',
    '### Tests',
    '',
    ...bullets(summary.tests, 'none'),
    '',
    '### CI',
    '',
    ...bullets(
      summary.ciPreexisting.map(
        (check) => `${check}: already red before the audit`
      ),
      'no check was red before the audit'
    ),
    '',
    '### Oracles (advisory)',
    '',
    summary.oracles === '' ? '- none ran' : summary.oracles,
    '',
    ...costSection(summary),
    '',
    `Diverted security findings: ${diverted.length}.`,
    '',
    renderLeftovers(summary.leftovers),
    '',
    renderFindingsBlock(summary.findings),
  ];

  return `${lines.join('\n')}\n`;
};

const LOCAL_REFERENCE_PLACEHOLDER = '[local path]';

/**
 * Text bound for GitHub, with every machine-local reference replaced: the
 * checkout paths, and each hit `machine-local-ref-lib.sh text` reports. A
 * scan that cannot run leaves the path replacements in force and is logged.
 */
export const scrubForGitHub = (
  context: {
    auditFolder: string;
    effects: Effects;
    mainRoot: string;
    root: string;
  },
  text: string
): string => {
  const {auditFolder, effects, mainRoot, root} = context;
  let scrubbed = text;

  // A worktree lives under the main checkout, so its longer path goes first.
  for (const prefix of [root, mainRoot]) {
    scrubbed = scrubbed.replaceAll(prefix, LOCAL_REFERENCE_PLACEHOLDER);
  }

  const scan = effects.run(
    'bash',
    [path.join(root, '.gaia/scripts/machine-local-ref-lib.sh'), 'text', '-'],
    {cwd: root, input: scrubbed}
  );

  if (scan.exitCode === 2) {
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
