/**
 * Everything the audit writes outside its own folder: the verdict record, the
 * summary comment, the build-cost block in the PR body, the GAIA-Audit
 * status, and the park.
 */
import path from 'node:path';
import type {ProcessResult} from '../util/run-process.js';
import type {AuditSummary} from './comment.js';
import {renderComment, scrubForGitHub, SUMMARY_MARKER} from './comment.js';
import type {Effects} from './effects.js';
import {parseJson} from './preflight.js';
import type {AuditRecord, ModelCallRecord, TokenBuckets} from './state.js';
import {appendEvent, auditRecordSchema} from './state.js';

export type PublishContext = {
  auditFolder: string;
  base: string;
  effects: Effects;
  /** The trusted machinery copy (machinery.ts). */
  machineryRoot: string;
  mainRoot: string;
  pr: number;
  root: string;
};

export const BUILD_COST_START = '<!-- gaia-build-cost:start -->';

export const BUILD_COST_END = '<!-- gaia-build-cost:end -->';

// GitHub refuses a status description over 140 characters.
const STATUS_DESCRIPTION_LIMIT = 139;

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

/** One call's ledger-priced dollars and the model that carried most of them. */
export type PricedCall = {costUsd: number; model: string};

const tokenTotal = (buckets: TokenBuckets): number =>
  Object.values(buckets).reduce((sum, count) => sum + count, 0);

// Priced dollars per model, or token totals when pricing failed: either way
// the largest names the call's model.
const largestModel = (
  call: ModelCallRecord,
  weights: readonly (readonly [string, number])[]
): string =>
  weights.reduce<readonly [string, number] | undefined>(
    (best, entry) => (best === undefined || entry[1] > best[1] ? entry : best),
    undefined
  )?.[0] ?? call.model;

/**
 * Ledger-priced dollars per call (`token-pricing-lib.sh`), in call order,
 * each with its costliest model. Each model of a call is priced on its own
 * row so the costliest is known; when pricing fails, the CLI's own figure
 * stands and the model with the most tokens is named.
 */
export const priceCalls = (
  context: Pick<
    PublishContext,
    'effects' | 'machineryRoot' | 'mainRoot' | 'root'
  >,
  calls: readonly ModelCallRecord[],
  date: string
): PricedCall[] => {
  const {effects, machineryRoot, mainRoot, root} = context;
  const perModel = calls.map((call) => Object.entries(call.usageByModel));
  const rows = perModel.flatMap((entries) =>
    entries.map(([model, buckets]) => ({
      by_model: {[model]: buckets},
      ts: date,
    }))
  );
  const priced = effects.run(
    'bash',
    [
      '-c',
      '. "$1" && gaia_rates_load "$2" && jq -c --argjson rates "$GAIA_RATES_JSON" "$GAIA_PRICING_JQ_DEFS [.[] | priced_row(.) | .dollars]"',
      'price-calls',
      path.join(machineryRoot, '.gaia/scripts/token-pricing-lib.sh'),
      mainRoot,
    ],
    {cwd: root, input: JSON.stringify(rows)}
  );
  const dollars = parseJson(priced.stdout);

  if (!Array.isArray(dollars) || dollars.length !== rows.length) {
    return calls.map((call, index) => ({
      costUsd: call.cliCostUsd,
      model: largestModel(
        call,
        (perModel[index] ?? []).map(([model, buckets]) => [
          model,
          tokenTotal(buckets),
        ])
      ),
    }));
  }

  let next = 0;

  return calls.map((call, index) => {
    const weights = (perModel[index] ?? []).map(([model]) => {
      const cost = Number(dollars[next]);

      next += 1;

      return [model, Number.isFinite(cost) ? cost : 0] as const;
    });

    return {
      costUsd: weights.reduce((sum, [, cost]) => sum + cost, 0),
      model: largestModel(call, weights),
    };
  });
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

  const found = succeeded(
    'looking up the summary comment',
    effects.run(
      'gh',
      [
        'api',
        `repos/${repository}/issues/${pr}/comments`,
        '--paginate',
        '--jq',
        `.[] | select((.body // "") | startswith("${SUMMARY_MARKER}")) | .id`,
      ],
      {cwd: root}
    )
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

// The pattern `.claude/hooks/lib/pr-body-stamp.sh` owns, as `pr_body_stamp_pattern`,
// applied to one line at a time: `\s` is its `[[:space:]]`, and also takes the
// `\r` that lib drops before matching.
const HEAD_STAMP_LINE = /^\s*<!--\s*gaia-pr-body-head:/;

/**
 * The PR body without its head stamp. The stamp says the body's prose was
 * re-read at a head; only the hand-posted status of a PR the merge hook
 * bypasses checks it, and the audit's own fix commits would leave it naming
 * a head before them.
 */
export const withoutHeadStamp = (body: string): string =>
  body
    .split('\n')
    .filter((line) => !HEAD_STAMP_LINE.test(line))
    .join('\n')
    .trimEnd();

/** The PR body with the build-cost block replaced, or appended once. */
export const withBuildCost = (body: string, block: string): string => {
  const start = body.indexOf(BUILD_COST_START);
  const end = body.indexOf(BUILD_COST_END, start);

  if (start === -1 || end === -1) return `${body.trimEnd()}\n\n${block}\n`;

  return `${body.slice(0, start)}${block}${body.slice(end + BUILD_COST_END.length)}`;
};

// `usage.sh` prints a refused flag or argument as `usage <subcommand>: ...` on
// stderr and still exits 0; a merge-base copy older than `--line` does that.
const USAGE_ERROR_LINE = /^usage(?: [a-z-]+)?: /m;

const USAGE_INACTIVE_PREFIX = 'usage tracking inactive';

const buildCostFigure = (usage: {
  exitCode: number;
  stderr: string;
  stdout: string;
}): string => {
  const stdout = usage.stdout.trim();

  if (stdout.startsWith(USAGE_INACTIVE_PREFIX)) {
    return 'Unavailable: usage tracking is inactive on the auditing machine.';
  }

  if (stdout !== '') return stdout;

  if (usage.exitCode !== 0 || USAGE_ERROR_LINE.test(usage.stderr)) {
    return "Unavailable: the usage readout failed; its error is in the audit's run log.";
  }

  return 'Unavailable: the usage ledger holds no record for this pull request.';
};

/**
 * Writes the build's own cost into the PR body: `usage.sh pr --line`, with the
 * audit's child sessions excluded, so the figure is the work, not the audit.
 */
export const replaceBuildCost = (
  context: PublishContext,
  calls: readonly ModelCallRecord[]
): void => {
  const {auditFolder, effects, machineryRoot, pr, root} = context;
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
      path.join(machineryRoot, '.gaia/scripts/usage.sh'),
      'pr',
      String(pr),
      '--exclude-sessions',
      excluded,
      '--line',
    ],
    // The driver inherits the session id of the session that started it, which
    // may still be writing its transcript. With the id set, `--line` flushes
    // that session as finished and records a partial trailing message group.
    {cwd: root, env: {...process.env, CLAUDE_CODE_SESSION_ID: undefined}}
  );

  // Why a figure is low stays in the run log; the body carries the figure.
  if (usage.stderr.trim() !== '') {
    appendEvent(effects, auditFolder, {
      kind: 'build-cost-markers',
      markers: usage.stderr.trim().slice(-1000),
    });
  }

  const figure = buildCostFigure(usage);
  const block = `${BUILD_COST_START}\n## Build cost\n\n${scrubForGitHub(context, figure)} The audit's own cost is in its comment.\n${BUILD_COST_END}`;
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
    withBuildCost(withoutHeadStamp(view.stdout.replace(/\n$/, '')), block)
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

// `autonomy-park.sh` refuses an empty detail or one over 2000 characters with
// exit 2. Counted in UTF-8 bytes, the most a character count under any locale
// can be, so the cut holds whatever locale the script runs in.
const PARK_DETAIL_MAX_BYTES = 2000;

/** A park detail the park script accepts: never empty, never over its cap. */
const parkDetail = (reason: string): string => {
  const trimmed = reason.trim();

  if (trimmed === '') return 'the audit parked without a reason';

  let detail = '';
  let bytes = 0;

  for (const character of trimmed) {
    bytes += Buffer.byteLength(character);
    if (bytes > PARK_DETAIL_MAX_BYTES) break;
    detail += character;
  }

  return detail;
};

const postStatusAndHandOff = (
  context: PublishContext,
  target: {repository: string; statusHead: string},
  summary: AuditSummary & {verdict: 'clean' | 'parked'}
): void => {
  const {repository, statusHead} = target;
  const {effects, machineryRoot, pr, root} = context;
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
        `repos/${repository}/statuses/${statusHead}`,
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
        path.join(machineryRoot, '.gaia/scripts/autonomy-park.sh'),
        '--reason',
        'audit',
        '--pr',
        String(pr),
        '--detail',
        parkDetail(scrubForGitHub(context, summary.reason)),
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
 * and the comment only.
 */
export const publishVerdict = (
  context: PublishContext,
  summary: AuditSummary
): AuditSummary => {
  const {auditFolder, base, effects, mainRoot, pr, root} = context;
  const repository = repositoryName(effects, root);
  let published = summary;
  // The sha the status lands on: the host refuses one it has never seen, so a
  // local head that is not the PR head parks on the PR head, and the park script
  // then pushes the branch.
  let statusHead = summary.head;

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
      statusHead = prHead || summary.head;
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
  postStatusAndHandOff(
    context,
    {repository, statusHead},
    {
      ...published,
      verdict: published.verdict,
    }
  );

  return published;
};
