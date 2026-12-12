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
import {renderComment, scrubForGitHub} from './comment.js';
import type {Effects} from './effects.js';
import {runBounded} from './gate.js';
import {parkCommentArguments} from './park-comment-arguments.js';
import {parkBlock} from './park-comment.js';
import {checkedParkDetail} from './park.js';
import {auditStatusCommand, STATUS_DESCRIPTION_LIMIT} from './progress.js';
import {
  editSummaryComment,
  removeParkComment,
  repositoryName,
  upsertSummaryComment,
} from './publish-comments.js';
import {tierFields} from './record-tier-fields.js';
import {auditRecordSchema, recordDirectory} from './record.js';
import type {AuditRecord} from './record.js';
import {markRunSecurity, runSecuritySet} from './run-security.js';
import {writeSecurityRecord} from './security-record.js';
import type {RecordVerdict} from './state.js';
import {appendEvent} from './state.js';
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

const postStatusAndHandOff = (
  context: PublishContext,
  target: {
    /** The reason as the park detail words it. */
    parkReason: string;
    /** Reposts the summary, with the "What you can do" block, or with Unfixed leaving out the stopping findings the park comment quotes. */
    postSummary: (isWithParkBlock: boolean, isQuoted?: boolean) => void;
    repository: string;
    statusHead: string;
    /** Replaces the reason in the status description only. */
    statusReason?: string;
    stopping: readonly StoppingFinding[];
  },
  summary: AuditSummary & {verdict: 'clean' | 'parked'}
): void => {
  const {
    parkReason,
    postSummary,
    repository,
    statusHead,
    statusReason,
    stopping,
  } = target;
  const {auditFolder, effects, machineryRoot, pr, root} = context;
  const gaiaVersion = (
    effects.readFile(path.join(root, '.gaia/VERSION')) ?? ''
  ).trim();
  const reason = scrubForGitHub(context, summary.reason);
  // Both checked before the failure status posts: a detail or a body the park
  // script refuses would leave that status with no park behind it.
  const detail =
    summary.verdict === 'parked' ?
      checkedParkDetail(context, scrubForGitHub(context, parkReason))
    : '';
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
          reason:
            statusReason === undefined ? reason : (
              scrubForGitHub(context, statusReason)
            ),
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
  // The park has landed by now, so a failed repost never fails the publish.
  if (summary.isUnattended && comment?.isParkCommentRendered === true) {
    try {
      postSummary(false, true);
    } catch (error) {
      // The event is the record that the summary comment may still list the
      // stopping findings the park comment quotes.
      appendEvent(effects, auditFolder, {
        error: error instanceof Error ? error.message : String(error),
        kind: 'summary-repost-failed',
      });
    }
  }
};

// A park keeps its own reason ahead of the mismatch: a fix commit the PR head
// does not show yet (its push failed, say) moves the audited head off the PR's.
// A park whose status lands off the audited head lists no stopping finding
// (below), which the reason has to say since its own part can count them. An
// unread PR head leaves the status on the audited head, so they stay listed.
// The park detail is cut at a byte cap, so it takes the mismatch and next step
// ahead of the run's own reason.
const movedHeadReason = (
  summary: AuditSummary,
  prHead: string,
  statusHead: string
): {parkReason: string; reason: string} => {
  const mismatch =
    prHead === '' ?
      'the PR head could not be read'
    : `the PR head ${prHead.slice(0, 9)} is not the audited head`;

  if (summary.verdict !== 'parked') {
    return {parkReason: mismatch, reason: mismatch};
  }

  const unlisted =
    statusHead === summary.head || summary.stoppingFindings.length === 0 ?
      ''
    : ', so no stopping finding is listed to accept: run the audit again once the PR head is the audited head';

  return {
    parkReason: [`${mismatch}${unlisted}`, summary.reason]
      .filter(Boolean)
      .join('; '),
    reason: `${[summary.reason, mismatch].filter(Boolean).join('; ')}${unlisted}`,
  };
};

// The status cuts a long reason, and it sits on the PR head, so the note that
// this is not the audited head goes first there.
const movedStatusReason = (summary: AuditSummary): string => {
  const unlisted =
    summary.stoppingFindings.length === 0 ?
      ''
    : ', no finding listed to accept';

  return [`not the audited head${unlisted}`, summary.reason]
    .filter(Boolean)
    .join('; ');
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

  // The backstop to the marking at entry: an outcome set since the last add
  // (a refuted security finding, say) changes the set, so every mark is
  // recomputed before anything publishes.
  markRunSecurity([...summary.findings], runSecuritySet(summary.findings));
  let published = summary;
  // The sha the status lands on: the host refuses one it has never seen, so a
  // local head that is not the PR head parks on the PR head, and the park script
  // then pushes the branch.
  let statusHead = summary.head;
  let parkReason = summary.reason;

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
      statusHead = prHead || summary.head;
      const moved = movedHeadReason(summary, prHead, statusHead);

      parkReason = moved.parkReason;
      published = {...summary, reason: moved.reason, verdict: 'parked'};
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
      ...tierFields(published),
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

  // A run on accepts adds to the park's record, which holds the accepted ones.
  if (published.verdict !== 'interrupted') {
    writeSecurityRecord(
      {effects, isAdded: published.accepted.length > 0, mainRoot, pr},
      published.head,
      published.findings
    );
  }

  const postSummary = (isWithParkBlock: boolean, isQuoted = false): void => {
    // The repost that drops the quoted findings only edits the comment already
    // there, so an account `gh` cannot name never adds a second one.
    const write = isQuoted ? editSummaryComment : upsertSummaryComment;

    write(
      context,
      repository,
      scrubForGitHub(
        context,
        renderComment(
          published,
          isWithParkBlock ?
            parkBlock(pr, stopping, {
              isAcceptUnavailable: published.isAcceptUnavailable,
              isDefused: true,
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
      parkReason,
      postSummary,
      repository,
      statusHead,
      // An unread PR head leaves the status on the audited head, and a run
      // that was not parked already has the mismatch as its whole reason.
      statusReason:
        statusHead !== summary.head && summary.verdict === 'parked' ?
          movedStatusReason(summary)
        : undefined,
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
