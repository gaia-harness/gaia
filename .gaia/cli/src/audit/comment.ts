/**
 * The audit's one PR comment, rendered from what the run recorded. Nothing in
 * it gates; the local record holds the verdict. Diverted security findings
 * appear only as a count.
 */
import path from 'node:path';
import {renderLeftovers, SUMMARY_MARKER} from '../residue/leftovers.js';
import type {BriefSources} from './brief.js';
import {NO_REQUIREMENTS_LINE, requirementLine} from './brief.js';
import type {Effects} from './effects.js';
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

const SECONDS_PER_HOUR = 3600;

const SECONDS_PER_MINUTE = 60;

// Enough named paths for a human to see what fired; the rest are counted.
const NAMED_SIGNAL_PATHS = 2;

const money = (dollars: number): string => `$${dollars.toFixed(2)}`;

const twoDigits = (value: number): string => String(value).padStart(2, '0');

/** `4m10s` under an hour, `1h22m` from an hour up. */
const duration = (seconds: number): string =>
  seconds >= SECONDS_PER_HOUR ?
    `${Math.floor(seconds / SECONDS_PER_HOUR)}h${twoDigits(Math.floor((seconds % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE))}m`
  : `${Math.floor(seconds / SECONDS_PER_MINUTE)}m${twoDigits(seconds % SECONDS_PER_MINUTE)}s`;

const cell = (text: string): string =>
  text
    .replaceAll('|', String.raw`\|`)
    .replaceAll(/\s+/g, ' ')
    .trim();

const where = (finding: Finding): string =>
  finding.line === undefined ? finding.file : `${finding.file}:${finding.line}`;

const plural = (count: number, word: string): string =>
  `${count} ${word}${count === 1 ? '' : 's'}`;

/** `a`, `a and b`, `a, b, and c`. */
const listAnd = (items: readonly string[]): string =>
  items.length <= 2 ?
    items.join(' and ')
  : `${items.slice(0, -1).join(', ')}, and ${items.at(-1) ?? ''}`;

/** `a`, `a or b`, `a, b or c`. */
const listOr = (items: readonly string[]): string =>
  items.length <= 1 ?
    items.join('')
  : `${items.slice(0, -1).join(', ')} or ${items.at(-1) ?? ''}`;

/**
 * A model id as a person reads it: `claude-sonnet-5-5` is `Sonnet 5.5`. An
 * id that does not parse prints as recorded.
 */
export const modelDisplayName = (id: string): string => {
  const match = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(id);

  if (match === null) return id;

  const [, family = '', major = '', minor] = match;
  const version = minor === undefined ? major : `${major}.${minor}`;

  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${version}`;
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

const isSpecialistRoute = (route: RecordRoute): boolean =>
  route === 'light' || route === 'specialist';

// A run that stopped before routing is still the audit that was asked for.
const isSpecialistAudit = (summary: AuditSummary): boolean =>
  isSpecialistRoute(summary.route) ||
  (summary.route === 'none' && summary.isSpecialistRequested);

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

const totalCost = (summary: AuditSummary): number =>
  summary.pricedCalls.reduce((sum, call) => sum + call.costUsd, 0);

const openingLines = (summary: AuditSummary): string[] => {
  const name = isSpecialistAudit(summary) ? 'Specialist audit' : 'Audit';
  const subject = `**${name}** of \`${summary.head.slice(0, 9)}\``;
  const figures = `${money(totalCost(summary))}, ${duration(summary.wallSeconds)}, ${plural(summary.calls.length, 'model call')}.`;
  const line =
    summary.verdict === 'clean' ?
      `${subject}: ${findingsOutcome(summary.findings.filter((finding) => !finding.isSecurity))}. ${figures}`
    : `${subject}: ${summary.verdict} because ${summary.reason || 'no reason was recorded'}.`;

  return [`## GAIA audit: ${summary.verdict}`, '', line];
};

const firedPathsClause = (paths: readonly string[]): string => {
  const named = paths.slice(0, NAMED_SIGNAL_PATHS).map((file) => `\`${file}\``);
  const more = paths.length - named.length;
  const list = (more > 0 ? [...named, `${more} more`] : named).join(', ');

  return paths.length === 1 ?
      `1 changed path is audit machinery or in the signal file (${list})`
    : `${paths.length} changed paths are audit machinery or in the signal file (${list})`;
};

const raisedClause = (signal: SpecialistAuditSignal): string | undefined => {
  const {critical, major, security} = signal.findingCounts;
  const parts = [
    critical > 0 ? `${critical} Critical` : '',
    major > 0 ? `${major} Major` : '',
    security > 0 ? `${security} security` : '',
  ].filter((part) => part !== '');
  const count = critical + major + security;

  return parts.length === 0 ?
      undefined
    : `the review raised ${listAnd(parts)} finding${count === 1 ? '' : 's'}`;
};

// The signal's reasons as clauses: the fired paths, worded by `pathsText`,
// then the findings the review raised.
const signalReasons = (
  signal: SpecialistAuditSignal,
  pathsText: (paths: readonly string[]) => string
): string[] => {
  const raised = raisedClause(signal);
  const {firedPaths} = signal;
  const paths =
    firedPaths === undefined ? ['the changed paths could not be read']
    : firedPaths.length > 0 ? [pathsText(firedPaths)]
    : [];

  return [...paths, ...(raised === undefined ? [] : [raised])];
};

const escalationLine = (signal: SpecialistAuditSignal): string => {
  const reasons = signalReasons(
    signal,
    (paths) => `${plural(paths.length, 'signal path')} changed`
  );

  return `Run after the audit, because no one was there to offer it to: ${listAnd(reasons)}.`;
};

const offerLine = (signal: SpecialistAuditSignal): string => {
  if (!signal.isFired) {
    return 'Specialist audit not offered: no signal path changed and the review raised no Critical, Major or security finding.';
  }

  const reasons = signalReasons(signal, firedPathsClause);
  const kinds =
    reasons.length === 1 ?
      '1 kind of reason'
    : `${reasons.length} kinds of reason`;

  return `**Specialist audit offered** for ${kinds}: ${reasons.join(', and ')}.`;
};

// Why the specialist audit ran or was offered: a light route, an unattended
// escalation (the default flow set the signal), the flag, or the offer.
const offerLines = (summary: AuditSummary): string[] => {
  const signal = summary.specialistAuditSignal;

  if (summary.route === 'light') {
    return [
      `Light route: ${summary.routeReason}; challengers, fix reviews and the PR review were skipped.`,
    ];
  }

  if (isSpecialistAudit(summary)) {
    return [
      signal === undefined ?
        'Asked for with `--specialist`.'
      : escalationLine(signal),
    ];
  }

  return signal === undefined ? [] : [offerLine(signal)];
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

const judgedAgainstLines = (summary: AuditSummary): string[] => {
  const read =
    summary.sources === undefined ?
      'nothing; the audit stopped before reading its sources.'
    : sourcesText(summary.sources);
  const count = summary.requirements.length;

  if (count === 0) {
    return [`**Judged against:** ${read} ${NO_REQUIREMENTS_LINE}`];
  }

  return [
    `**Judged against:** ${read} ${plural(count, 'requirement')}:`,
    ...summary.requirements.map((requirement) =>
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

        return `| ${severity} | \`${cell(where(finding))}\` | ${cell(finding.summary)} | ${sourceLabel(finding.source)} | ${finding.outcome}${challenger} |`;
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

const HELD_OUT_ONE = 'fails after one code fix and was held out of the commit';

const HELD_OUT_MANY = 'fail after one code fix and were held out of the commit';

const securityTestsOutcome = (tests: readonly SecurityTestRecord[]): string => {
  const heldOut = tests.filter((test) => test.status === 'held-out').length;
  const passing = tests.length - heldOut;

  if (tests.length === 1)
    return heldOut === 1 ? `it ${HELD_OUT_ONE}` : 'it passes';
  if (heldOut === 0) return 'all pass';
  if (passing === 0) return `all ${HELD_OUT_MANY}`;

  return `${passing} pass, ${heldOut} ${heldOut === 1 ? HELD_OUT_ONE : HELD_OUT_MANY}`;
};

const securityTestsLine = (tests: readonly SecurityTestRecord[]): string =>
  `The audit wrote ${plural(tests.length, 'security test')} for the fixes; ${securityTestsOutcome(tests)}.`;

const testValueLine = (testValue: TestValueRecord | undefined): string => {
  if (testValue === undefined) return 'Test value check: did not run.';

  if ('failure' in testValue) {
    return `Test value check: could not run; ${cell(testValue.failure)}.`;
  }

  const unjudgedCount = testValue.unjudged ?? 0;

  if (testValue.checked === 0 && unjudgedCount === 0) {
    return 'Test value check: no changed test needed one.';
  }

  const recorded =
    testValue.recorded === 0 ?
      'none recorded as a residual'
    : `${testValue.recorded} recorded as a residual (below)`;
  const unjudged =
    unjudgedCount === 0 ? '' : (
      `; ${plural(unjudgedCount, 'changed test')} not judged, because the evaluator gave no verdict`
    );

  return `Test value check: ${plural(testValue.checked, 'changed test')} checked; ${recorded}${unjudged}.`;
};

const testsSection = (summary: AuditSummary): string[] => {
  const written = summary.securityTests;
  const notes = summary.tests.map((note) => `- ${cell(note)}`);
  const noteLines = notes.length === 0 ? [] : ['', ...notes];

  if (written.length === 0) {
    return [
      '### Tests',
      '',
      `The audit wrote no tests. ${testValueLine(summary.testValue)}`,
      ...noteLines,
    ];
  }

  return [
    '### Tests',
    '',
    securityTestsLine(written),
    // A security test's title describes the finding it guards, which stays
    // local like the finding itself, so the comment names only the file.
    ...written.map(
      (test) =>
        `- \`${cell(test.file)}\`${test.status === 'held-out' ? ' (held out)' : ''}`
    ),
    '',
    testValueLine(summary.testValue),
    ...noteLines,
  ];
};

const oracleNames: Readonly<Record<string, string>> = {
  advisories: 'dependency advisories',
  knip: 'knip',
  'react-doctor': 'react-doctor',
};

// The oracle script's own pointer at its Output column, which the comment drops.
const SEE_OUTPUT = 'see output';

// The oracle script prints `| Oracle | Status | Result | Output |`, then any
// surfaced advisories as their own table after a blank line. The comment
// keeps one Result column: Output names a file on the auditing machine. A row
// the script gains, or an adopter adds, prints under its own name.
const oracleSection = (oracles: string): string[] => {
  const lines = oracles.split('\n');
  const blank = lines.findIndex((line) => line.trim() === '');
  const statusTable = blank === -1 ? lines : lines.slice(0, blank);
  const rows = statusTable.flatMap((line) => {
    if (!line.trim().startsWith('|')) return [];

    const fields = line.split('|').map((field) => field.trim());
    const [, oracle = '', status = '', result = ''] = fields;

    if (oracle === '' || oracle === 'Oracle' || /^:?-+:?$/.test(oracle)) {
      return [];
    }

    const shown = status.startsWith('ran') ? result : status;

    return [
      `| ${cell(oracleNames[oracle] ?? oracle)} | ${cell(shown === SEE_OUTPUT ? 'output kept on the auditing machine' : shown)} |`,
    ];
  });
  const advisories = blank === -1 ? [] : lines.slice(blank);

  return [
    '### Oracles (advisory)',
    '',
    ...(rows.length === 0 ?
      [oracles]
    : ['| Oracle | Result |', '| --- | --- |', ...rows, ...advisories]),
  ];
};

const bulletSection = (heading: string, items: readonly string[]): string[] =>
  items.length === 0 ?
    []
  : [heading, '', ...items.map((item) => `- ${item}`), ''];

const costSection = (summary: AuditSummary): string[] => {
  const rows = summary.calls.map((call, index) => {
    const priced = summary.pricedCalls[index];

    return `| ${cell(call.label)} | ${cell(modelDisplayName(priced?.model ?? call.model))} | ${money(priced?.costUsd ?? 0)} | ${duration(call.wallSeconds)} |`;
  });

  return [
    '<details><summary>Cost and time</summary>',
    '',
    '| Step | Model | Cost | Time |',
    '| --- | --- | --- | --- |',
    ...(rows.length === 0 ? ['| - | - | - | - |'] : rows),
    '',
    '</details>',
  ];
};

// A field value carries no space, so the key's fields split on spaces.
const keyValue = (text: string): string =>
  text.trim().replaceAll(/\s+/g, '-') || 'none';

const offeredFields = (summary: AuditSummary): string => {
  const signal = summary.specialistAuditSignal;

  if (signal === undefined) {
    return isSpecialistAudit(summary) ?
        'offered=asked reasons=flag'
      : 'offered=no reasons=none';
  }

  const {critical, major, security} = signal.findingCounts;
  const reasons = [
    ...(signal.firedPaths === undefined ? ['paths:unreadable'] : []),
    ...(signal.firedPaths !== undefined && signal.firedPaths.length > 0 ?
      [`paths:${signal.firedPaths.length}`]
    : []),
    ...(critical > 0 ? [`critical:${critical}`] : []),
    ...(major > 0 ? [`major:${major}`] : []),
    ...(security > 0 ? [`security:${security}`] : []),
  ];

  return `offered=${signal.isFired ? 'yes' : 'no'} reasons=${reasons.join(',') || 'none'}`;
};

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
// are named only when the specialist audit ran.
const emptySections = (
  summary: AuditSummary,
  polish: readonly string[]
): string[] => {
  const isSpecialist = isSpecialistAudit(summary);

  return [
    ...(isSpecialist && summary.rulings.length === 0 ?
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

/** The whole summary comment, marker first. */
export const renderComment = (summary: AuditSummary): string => {
  const isSpecialist = isSpecialistAudit(summary);
  const polish = summary.findings
    .filter((finding) => finding.outcome === 'polish' && !finding.isSecurity)
    .map((finding) => `\`${where(finding)}\` ${cell(finding.summary)}`);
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
        `Nothing to report for ${listOr(empty)}.${isSpecialist ? '' : ' Challenger rulings and oracles belong to the specialist audit, which did not run.'}`,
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

  const scan = effects.run(
    'bash',
    [
      path.join(machineryRoot, '.gaia/scripts/machine-local-ref-lib.sh'),
      'text',
      '-',
    ],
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
