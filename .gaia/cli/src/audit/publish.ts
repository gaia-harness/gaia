/**
 * Everything the audit writes outside its own folder: the verdict record, the
 * summary comment, the build-cost block in the PR body, the GAIA-Audit
 * status, and the park.
 */
import path from 'node:path';
import type {StoppingFinding} from './accept.js';
import {numberStopping, writeStopping} from './accept.js';
import {replaceBuildCost} from './build-cost.js';
import {totalCost} from './comment-format.js';
import type {AuditSummary} from './comment.js';
import {renderComment, scanMachineLocal, scrubForGitHub} from './comment.js';
import type {Effects} from './effects.js';
import {runBounded} from './gate.js';
import {parkBlock, renderParkComment} from './park-comment.js';
import {checkedParkDetail} from './park.js';
import {auditStatusCommand, STATUS_DESCRIPTION_LIMIT} from './progress.js';
import {
  removeParkComment,
  repositoryName,
  upsertSummaryComment,
} from './publish-comments.js';
import {isUnfixedSecurity, writeSecurityRecord} from './security-record.js';
import type {AuditRecord, RecordVerdict} from './state.js';
import {appendEvent, auditRecordSchema, recordDirectory} from './state.js';
import {GH_TIMEOUT_SECONDS, succeeded} from './step-helpers.js';

export type PublishContext = {
  auditFolder: string;
  base: string;
  /** The bundle that ran, named as the merge gate names it. */
  driver: string;
  effects: Effects;
  /** The trusted machinery copy (machinery.ts). */
  machineryRoot: string;
  mainRoot: string;
  pr: number;
  root: string;
  /** Told each head the verdict status landed on, so its progress status closes as finished. */
  settleStatus?: (sha: string) => void;
};

// The park script pushes the branch, which runs the pre-push hook.
const PARK_TIMEOUT_SECONDS = 600;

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

/**
 * The park script's comment flags, and whether it will post the park comment
 * the driver renders: unattended it does, interactive none is posted. It
 * refuses a body its machine-local reference scan flags, so a body that scan
 * flags, or could not check, is not handed over.
 */
const parkCommentArguments = (
  context: PublishContext,
  parkScript: string,
  park: {
    head: string;
    isAcceptUnavailable?: boolean;
    isUnattended: boolean;
    reason: string;
    stopping: readonly StoppingFinding[];
  }
): {flags: string[]; isParkCommentRendered: boolean} => {
  const {auditFolder, effects, pr} = context;
  const unrendered = {flags: ['--no-comment'], isParkCommentRendered: false};

  // The script comes from the merge base, and one that predates these flags
  // refuses them: it takes the detail alone and writes its own comment, which
  // carries no accept line.
  if (effects.readFile(parkScript)?.includes('--no-comment') === false) {
    return {flags: [], isParkCommentRendered: false};
  }

  if (!park.isUnattended) return unrendered;

  const bodyFile = path.join(auditFolder, 'park-comment.md');
  const body = scrubForGitHub(
    context,
    renderParkComment(
      {pr, time: effects.now()},
      {
        findings: park.stopping,
        head: park.head,
        isAcceptUnavailable: park.isAcceptUnavailable,
        reason: park.reason,
      }
    )
  );
  const scan = scanMachineLocal(context, body);

  if (scan.exitCode !== 0) {
    appendEvent(effects, auditFolder, {
      exitCode: scan.exitCode,
      kind: 'park-comment-dropped',
    });

    return unrendered;
  }

  effects.writeFile(bodyFile, body);

  return {flags: ['--body-file', bodyFile], isParkCommentRendered: true};
};

const postStatusAndHandOff = (
  context: PublishContext,
  target: {
    /** Reposts the summary, with the "What you can do" block, or with Unfixed leaving out the stopping findings the park comment quotes. */
    postSummary: (isWithParkBlock: boolean, isQuoted?: boolean) => void;
    repository: string;
    statusHead: string;
    stopping: readonly StoppingFinding[];
  },
  summary: AuditSummary & {verdict: 'clean' | 'parked'}
): void => {
  const {postSummary, repository, statusHead, stopping} = target;
  const {effects, machineryRoot, pr, root} = context;
  const gaiaVersion = (
    effects.readFile(path.join(root, '.gaia/VERSION')) ?? ''
  ).trim();
  const reason = scrubForGitHub(context, summary.reason);
  // Both checked before the failure status posts: a detail or a body the park
  // script refuses would leave that status with no park behind it.
  const detail =
    summary.verdict === 'parked' ? checkedParkDetail(context, reason) : '';
  const parkScript = path.join(machineryRoot, '.gaia/scripts/autonomy-park.sh');
  const comment =
    summary.verdict === 'parked' ?
      parkCommentArguments(context, parkScript, {
        head: summary.head,
        isAcceptUnavailable: summary.isAcceptUnavailable,
        isUnattended: summary.isUnattended,
        reason,
        stopping,
      })
    : undefined;

  // Without the rendered park comment the person would have no way on: the
  // summary comment, which left the block to it, takes it back.
  if (summary.isUnattended && comment?.isParkCommentRendered === false) {
    postSummary(true);
  }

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
  // accepts this call; it pushes and marks the branch parked.
  succeeded(
    'the park',
    runBounded(context, PARK_TIMEOUT_SECONDS, [
      'bash',
      parkScript,
      '--reason',
      'audit',
      '--pr',
      String(pr),
      '--detail',
      detail,
      ...(comment?.flags ?? []),
      '--root',
      root,
    ])
  );

  // Unfixed omits the findings the park comment quotes, but only once that
  // comment has landed: a failed park step leaves them shown.
  if (summary.isUnattended && comment?.isParkCommentRendered === true) {
    postSummary(false, true);
  }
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

  const stoppingTarget = {
    base,
    head: published.head,
    isEveryStageRun: published.isEveryStageRun,
  };

  // A clean run empties the stopping file only once publish has landed, so a
  // rerun after a failed one still clears the head on the accepts.
  if (published.verdict === 'parked') {
    writeStopping({effects, mainRoot, pr}, stoppingTarget, stopping);
  }

  // A run on accepts that raised no unfixed security finding of its own would
  // otherwise erase the park's record of the accepted ones.
  if (
    published.verdict !== 'interrupted' &&
    (published.accepted.length === 0 ||
      published.findings.some(isUnfixedSecurity))
  ) {
    writeSecurityRecord(
      {effects, mainRoot, pr},
      published.head,
      published.findings
    );
  }

  const postSummary = (isWithParkBlock: boolean, isQuoted = false): void => {
    upsertSummaryComment(
      context,
      repository,
      scrubForGitHub(
        context,
        renderComment(
          published,
          isWithParkBlock ?
            parkBlock(pr, stopping, {
              isAcceptUnavailable: published.isAcceptUnavailable,
              reason: published.reason,
            })
          : [],
          isWithParkBlock || isQuoted ? stopping : []
        )
      )
    );
  };

  postSummary(published.verdict === 'parked' && !published.isUnattended);
  appendEvent(effects, auditFolder, {
    kind: 'published',
    reason: published.reason,
    verdict: published.verdict,
  });

  if (published.verdict === 'interrupted') return published;

  // Only an unattended park writes the park comment anew; after any other
  // verdict an earlier one is stale.
  if (isClean || !published.isUnattended) {
    removeParkComment(context, repository);
  }

  replaceBuildCost(context, published.calls);
  postStatusAndHandOff(
    context,
    {
      postSummary,
      repository,
      statusHead,
      stopping,
    },
    {
      ...published,
      verdict: published.verdict,
    }
  );

  if (isClean) {
    record('clean', published.reason);
    writeStopping({effects, mainRoot, pr}, stoppingTarget, stopping);
  }

  return published;
};
