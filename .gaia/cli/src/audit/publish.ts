/**
 * Everything the audit writes outside its own folder: the verdict record, the
 * summary comment, the build-cost block in the PR body, the
 * GAIA-Audit status, and the park.
 */
import path from 'node:path';
import type {ProcessResult} from '../util/run-process.js';
import type {AuditSummary} from './comment.js';
import {renderComment, SUMMARY_MARKER} from './comment.js';
import type {Effects} from './effects.js';
import {parseJson} from './preflight.js';
import type {AuditRecord, ModelCallRecord} from './state.js';
import {appendEvent, auditRecordSchema} from './state.js';

export type PublishContext = {
  auditFolder: string;
  base: string;
  effects: Effects;
  mainRoot: string;
  pr: number;
  root: string;
};

export const BUILD_COST_START = '<!-- gaia-build-cost:start -->';

export const BUILD_COST_END = '<!-- gaia-build-cost:end -->';

// GitHub refuses a status description over 140 characters.
const STATUS_DESCRIPTION_LIMIT = 139;

const LOCAL_REFERENCE_PLACEHOLDER = '[local path]';

/** The result, or a throw of `<label> failed: <stderr>` on a non-zero exit. */
const succeeded = (label: string, result: ProcessResult): ProcessResult => {
  if (result.exitCode !== 0) {
    throw new Error(`${label} failed: ${result.stderr.trim()}`);
  }

  return result;
};

/** The directory of records, which Claude's tools cannot write. */
export const recordDirectory = (mainRoot: string): string =>
  path.join(mainRoot, '.gaia/local/protected/audit');

/** Writes `record-<head>.json`, validated against the record schema. */
export const writeRecord = (
  effects: Effects,
  mainRoot: string,
  record: AuditRecord
): string => {
  const valid = auditRecordSchema.parse(record);
  const directory = recordDirectory(mainRoot);
  const file = path.join(directory, `record-${valid.head}.json`);

  effects.mkdir(directory);
  effects.writeFile(file, `${JSON.stringify(valid, null, 2)}\n`);

  return file;
};

/**
 * Text bound for GitHub, with every machine-local reference replaced: the
 * checkout paths, and each hit `machine-local-ref-lib.sh text` reports. A
 * scan that cannot run leaves the path replacements in force and is logged.
 */
export const scrubForGitHub = (
  context: Pick<
    PublishContext,
    'auditFolder' | 'effects' | 'mainRoot' | 'root'
  >,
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

/** Ledger-priced dollars per call (`token-pricing-lib.sh`), in call order. */
export const priceCalls = (
  context: Pick<PublishContext, 'effects' | 'mainRoot' | 'root'>,
  calls: readonly ModelCallRecord[],
  date: string
): number[] => {
  const {effects, mainRoot, root} = context;
  const rows = calls.map((call) => ({by_model: call.usageByModel, ts: date}));
  const priced = effects.run(
    'bash',
    [
      '-c',
      '. "$1" && gaia_rates_load "$2" && jq -c --argjson rates "$GAIA_RATES_JSON" "$GAIA_PRICING_JQ_DEFS [.[] | priced_row(.) | .dollars]"',
      'price-calls',
      path.join(root, '.gaia/scripts/token-pricing-lib.sh'),
      mainRoot,
    ],
    {cwd: root, input: JSON.stringify(rows)}
  );

  const dollars = parseJson(priced.stdout);

  return Array.isArray(dollars) && dollars.length === calls.length ?
      dollars.map(Number)
    : calls.map((call) => call.cliCostUsd);
};

const repositoryName = (effects: Effects, root: string): string => {
  const view = succeeded(
    'gh repo view',
    effects.run(
      'gh',
      ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'],
      {cwd: root}
    )
  );
  const name = view.stdout.trim();

  if (name === '') throw new Error('gh repo view failed: no repository name');

  return name;
};

/** Edits the summary comment in place, or creates it on the first run. */
export const upsertSummaryComment = (
  context: PublishContext,
  repository: string,
  body: string
): void => {
  const {auditFolder, effects, pr, root} = context;
  const bodyFile = path.join(auditFolder, 'pr-comment.md');

  effects.writeFile(bodyFile, body);

  const found = effects.run(
    'gh',
    [
      'api',
      `repos/${repository}/issues/${pr}/comments`,
      '--paginate',
      '--jq',
      `.[] | select((.body // "") | startswith("${SUMMARY_MARKER}")) | .id`,
    ],
    {cwd: root}
  );
  const existing = found.stdout.trim().split('\n', 1)[0] ?? '';
  // -F reads the body from the file behind @; -f would post the path itself.
  const write =
    existing === '' ?
      ['api', '--method', 'POST', `repos/${repository}/issues/${pr}/comments`]
    : [
        'api',
        '--method',
        'PATCH',
        `repos/${repository}/issues/comments/${existing}`,
      ];
  succeeded(
    'posting the summary comment',
    effects.run('gh', [...write, '-F', `body=@${bodyFile}`], {cwd: root})
  );
};

/** The PR body with the build-cost block replaced, or appended once. */
export const withBuildCost = (body: string, block: string): string => {
  const start = body.indexOf(BUILD_COST_START);
  const end = body.indexOf(BUILD_COST_END, start);

  if (start === -1 || end === -1) return `${body.trimEnd()}\n\n${block}\n`;

  return `${body.slice(0, start)}${block}${body.slice(end + BUILD_COST_END.length)}`;
};

/**
 * Writes the build's own cost into the PR body: `usage.sh pr` with the
 * audit's child sessions excluded, so the figure is the work, not the audit.
 */
export const replaceBuildCost = (
  context: PublishContext,
  calls: readonly ModelCallRecord[]
): void => {
  const {auditFolder, effects, pr, root} = context;
  const excluded = path.join(auditFolder, 'child-sessions.txt');

  effects.writeFile(
    excluded,
    calls
      .map((call) => call.sessionId)
      .filter((id) => id !== '')
      .map((id) => `${id}\n`)
      .join('')
  );

  const usage = effects.run(
    'bash',
    [
      path.join(root, '.gaia/scripts/usage.sh'),
      'pr',
      String(pr),
      '--exclude-sessions',
      excluded,
    ],
    {cwd: root}
  );
  const figure =
    usage.stdout.trim() ||
    'unavailable: the usage ledger holds no record for this pull request';
  const block = `${BUILD_COST_START}\n## Build cost\n\n${scrubForGitHub(context, figure)}\n${BUILD_COST_END}`;
  const view = succeeded(
    'gh pr view',
    effects.run(
      'gh',
      ['pr', 'view', String(pr), '--json', 'body', '--jq', '.body'],
      {cwd: root}
    )
  );

  const bodyFile = path.join(auditFolder, 'pr-body.md');

  effects.writeFile(
    bodyFile,
    withBuildCost(view.stdout.replace(/\n$/, ''), block)
  );

  succeeded(
    'gh pr edit',
    effects.run('gh', ['pr', 'edit', String(pr), '--body-file', bodyFile], {
      cwd: root,
    })
  );
};

/** The GAIA-Audit status description for a verdict. */
export const statusDescription = ({
  gaiaVersion,
  head,
  reason,
  verdict,
}: {
  gaiaVersion: string;
  head: string;
  reason: string;
  verdict: 'clean' | 'parked';
}): string =>
  (verdict === 'clean' ?
    `${gaiaVersion} audit clean ${head.slice(0, 9)}`
  : `parked: ${reason}`
  ).slice(0, STATUS_DESCRIPTION_LIMIT);

const postStatusAndHandOff = (
  context: PublishContext,
  repository: string,
  summary: AuditSummary & {verdict: 'clean' | 'parked'}
): void => {
  const {effects, pr, root} = context;
  const gaiaVersion = (
    effects.readFile(path.join(root, '.gaia/VERSION')) ?? ''
  ).trim();
  succeeded(
    'posting GAIA-Audit',
    effects.run(
      'gh',
      [
        'api',
        '--method',
        'POST',
        `repos/${repository}/statuses/${summary.head}`,
        '-f',
        `state=${summary.verdict === 'clean' ? 'success' : 'failure'}`,
        '-f',
        'context=GAIA-Audit',
        '-f',
        `description=${statusDescription({gaiaVersion, head: summary.head, reason: scrubForGitHub(context, summary.reason), verdict: summary.verdict})}`,
      ],
      {cwd: root}
    )
  );

  if (summary.verdict === 'clean') {
    effects.run('gh', ['pr', 'ready', String(pr)], {cwd: root});

    return;
  }

  // The driver itself never carries GAIA_AUDIT_CHILD, so the park script
  // accepts this call; it pushes, comments and marks the branch parked.
  succeeded(
    'the park',
    effects.run(
      'bash',
      [
        path.join(root, '.gaia/scripts/autonomy-park.sh'),
        '--reason',
        'audit',
        '--pr',
        String(pr),
        '--detail',
        scrubForGitHub(context, summary.reason),
        '--root',
        root,
      ],
      {cwd: root}
    )
  );
};

/**
 * Publishes a verdict. Clean and parked: the record, the comment, the build
 * cost, the status, then ready or park; when the PR's head is no longer the
 * audited head, the verdict is published as a park. Interrupted: the record
 * and the comment only, so no status is posted and nothing parks.
 */
export const publishVerdict = (
  context: PublishContext,
  summary: AuditSummary
): AuditSummary => {
  const {auditFolder, base, effects, mainRoot, pr, root} = context;
  const repository = repositoryName(effects, root);
  let published = summary;

  if (summary.verdict !== 'interrupted') {
    const view = effects.run(
      'gh',
      ['pr', 'view', String(pr), '--json', 'headRefOid', '--jq', '.headRefOid'],
      {cwd: root}
    );
    const prHead = view.stdout.trim();

    if (prHead !== summary.head) {
      published = {
        ...summary,
        reason: `the PR head ${prHead.slice(0, 9) || 'unknown'} is not the audited head`,
        verdict: 'parked',
      };
    }
  }

  writeRecord(effects, mainRoot, {
    audit_folder: auditFolder,
    base,
    head: published.head,
    pr,
    reason: published.reason,
    route: published.route,
    route_reason: published.routeReason,
    schema: 1,
    verdict: published.verdict,
    written_at: effects.now().toISOString(),
  });
  upsertSummaryComment(
    context,
    repository,
    scrubForGitHub(context, renderComment(published))
  );
  appendEvent(effects, auditFolder, {
    kind: 'published',
    reason: published.reason,
    verdict: published.verdict,
  });

  if (published.verdict === 'interrupted') return published;

  replaceBuildCost(context, published.calls);
  postStatusAndHandOff(context, repository, {
    ...published,
    verdict: published.verdict,
  });

  return published;
};
