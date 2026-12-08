/**
 * Everything the audit writes outside its own folder: the verdict record, the
 * summary comment, the build-cost block in the PR body, the GAIA-Audit
 * status, and the park.
 */
import path from 'node:path';
import type {StoppingFinding} from './accept.js';
import {numberStopping, writeStopping} from './accept.js';
import {GH_TIMEOUT_SECONDS, replaceBuildCost} from './build-cost.js';
import {totalCost} from './comment-format.js';
import type {AuditSummary} from './comment.js';
import {renderComment, scrubForGitHub} from './comment.js';
import type {Effects} from './effects.js';
import {runBounded} from './gate.js';
import {parkBlock, renderParkComment} from './park-comment.js';
import {checkedParkDetail} from './park.js';
import {parseJson} from './preflight.js';
import {auditStatusCommand, STATUS_DESCRIPTION_LIMIT} from './progress.js';
import {repositoryName, upsertSummaryComment} from './publish-comments.js';
import {writeSecurityRecord} from './security-record.js';
import type {
  AuditRecord,
  ModelCallRecord,
  RecordVerdict,
  TokenBuckets,
} from './state.js';
import {appendEvent, auditRecordSchema, recordDirectory} from './state.js';
import {succeeded} from './step-helpers.js';

export type PublishContext = {
  auditFolder: string;
  base: string;
  /** The running bundle's real path, recorded for the merge gate. */
  driver: string;
  effects: Effects;
  /** The trusted machinery copy (machinery.ts). */
  machineryRoot: string;
  mainRoot: string;
  pr: number;
  root: string;
  /** Told each head the verdict status landed on, so no pending one is cleared over it. */
  settleStatus?: (sha: string) => void;
};

// The park script pushes the branch, which runs the pre-push hook.
const PARK_TIMEOUT_SECONDS = 600;

// One jq pass over the run's calls; a stall would hang publish before any
// verdict is posted.
const PRICING_TIMEOUT_SECONDS = 60;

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
  const priced = runBounded({effects, root}, PRICING_TIMEOUT_SECONDS, {
    argv: [
      'bash',
      '-c',
      '. "$1" && gaia_rates_load "$2" && jq -c --argjson rates "$GAIA_RATES_JSON" "$GAIA_PRICING_JQ_DEFS [.[] | priced_row(.) | .dollars]"',
      'price-calls',
      path.join(machineryRoot, '.gaia/scripts/token-pricing-lib.sh'),
      mainRoot,
    ],
    input: JSON.stringify(rows),
  });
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
  target: {
    repository: string;
    statusHead: string;
    stopping: readonly StoppingFinding[];
  },
  summary: AuditSummary & {verdict: 'clean' | 'parked'}
): void => {
  const {repository, statusHead, stopping} = target;
  const {auditFolder, effects, machineryRoot, pr, root} = context;
  const gaiaVersion = (
    effects.readFile(path.join(root, '.gaia/VERSION')) ?? ''
  ).trim();
  const reason = scrubForGitHub(context, summary.reason);
  // Checked before the failure status posts: a detail the park script refuses
  // would leave that status with no park behind it.
  const detail =
    summary.verdict === 'parked' ? checkedParkDetail(context, reason) : '';
  succeeded(
    'posting GAIA-Audit',
    runBounded(
      context,
      GH_TIMEOUT_SECONDS,
      auditStatusCommand({
        description: statusDescription({
          gaiaVersion,
          head: summary.head,
          reason,
          verdict: summary.verdict,
        }),
        repository,
        sha: statusHead,
        state: summary.verdict === 'clean' ? 'success' : 'failure',
      })
    )
  );
  context.settleStatus?.(statusHead);

  if (summary.verdict === 'clean') {
    // A draft left after a clean status fails the run, so it is not missed.
    succeeded(
      'gh pr ready',
      runBounded(context, GH_TIMEOUT_SECONDS, ['gh', 'pr', 'ready', String(pr)])
    );

    return;
  }

  // The driver itself never carries GAIA_AUDIT_CHILD, so the park script
  // accepts this call; it pushes and marks the branch parked. Unattended, it
  // also posts the park comment the driver renders; interactive, none.
  let comment = ['--no-comment'];

  if (summary.isUnattended) {
    const bodyFile = path.join(auditFolder, 'park-comment.md');

    effects.writeFile(
      bodyFile,
      scrubForGitHub(
        context,
        renderParkComment(
          {pr, time: effects.now()},
          {findings: stopping, head: summary.head, reason}
        )
      )
    );
    comment = ['--body-file', bodyFile];
  }

  succeeded(
    'the park',
    runBounded(context, PARK_TIMEOUT_SECONDS, [
      'bash',
      path.join(machineryRoot, '.gaia/scripts/autonomy-park.sh'),
      '--reason',
      'audit',
      '--pr',
      String(pr),
      '--detail',
      detail,
      ...comment,
      '--root',
      root,
    ])
  );
};

/**
 * Publishes a verdict. Parked: the record, the comment, the build cost, the
 * status, then the park. Clean: the same steps then ready, with the clean
 * record written last over a parked one. When the PR's head is no longer the
 * audited head, the verdict is published as a park. Interrupted: the record
 * and the comment only.
 */
export const publishVerdict = (
  context: PublishContext,
  summary: AuditSummary
): AuditSummary => {
  const {auditFolder, base, driver, effects, mainRoot, pr} = context;
  const repository = repositoryName(context);
  let published = summary;
  // The sha the status lands on: the host refuses one it has never seen, so a
  // local head that is not the PR head parks on the PR head, and the park script
  // then pushes the branch.
  let statusHead = summary.head;

  if (summary.verdict !== 'interrupted') {
    const view = runBounded(context, GH_TIMEOUT_SECONDS, [
      'gh',
      'pr',
      'view',
      String(pr),
      '--json',
      'headRefOid',
      '--jq',
      '.headRefOid',
    ]);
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

  // A park on another head than the audited one stopped on nothing a
  // person could accept at the audited head.
  const stopping =
    published.verdict === 'parked' && published.head === statusHead ?
      numberStopping(published.stoppingFindings)
    : [];

  const record = (verdict: RecordVerdict, reason: string): void => {
    writeRecord(effects, mainRoot, {
      ...(published.accepted.length === 0 ?
        {}
      : {
          accepted: published.accepted.map(({finding, reason: why}) => ({
            id: finding.id,
            reason: why,
          })),
        }),
      audit_folder: auditFolder,
      base,
      cost_usd: Number(totalCost(published).toFixed(2)),
      driver,
      head: published.head,
      pr,
      reason,
      route: published.route,
      route_reason: published.routeReason,
      schema: 1,
      verdict,
      written_at: effects.now().toISOString(),
    });
  };

  // The merge gate reads only the record, so a clean one is written last,
  // once every GitHub step has landed. Until then the head's record says
  // parked, which also replaces a clean record an earlier run left for it.
  const isClean = published.verdict === 'clean';

  record(
    isClean ? 'parked' : published.verdict,
    isClean ?
      'publish did not finish: the comment, status or ready step failed'
    : published.reason
  );

  if (published.verdict !== 'interrupted') {
    writeStopping({effects, mainRoot, pr}, published.head, stopping);
    writeSecurityRecord(
      {effects, mainRoot, pr},
      published.head,
      published.findings
    );
  }

  upsertSummaryComment(
    context,
    repository,
    scrubForGitHub(
      context,
      renderComment(
        published,
        published.verdict === 'parked' && !published.isUnattended ?
          parkBlock(pr, stopping, published.reason)
        : []
      )
    )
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
    {repository, statusHead, stopping},
    {
      ...published,
      verdict: published.verdict,
    }
  );

  if (isClean) record('clean', published.reason);

  return published;
};
