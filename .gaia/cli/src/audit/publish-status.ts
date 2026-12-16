/**
 * The verdict's GAIA-Audit status and what follows it: the draft marked ready
 * on a clean verdict, the park on a parked one.
 */
import path from 'node:path';
import type {StoppingFinding} from './accept.js';
import type {AuditSummary} from './comment.js';
import {scrubForGitHub} from './comment.js';
import {runBounded} from './gate.js';
import {movedHeadFields} from './moved-head.js';
import type {MovedHead} from './moved-head.js';
import {parkCommentArguments} from './park-comment-arguments.js';
import {rerunFlag} from './park-comment.js';
import {checkedParkDetail} from './park.js';
import {auditStatusCommand, STATUS_DESCRIPTION_LIMIT} from './progress.js';
import {removeParkComment} from './publish-comments.js';
import type {PublishContext} from './publish.js';
import {appendEvent} from './state.js';
import {GH_TIMEOUT_SECONDS, succeeded} from './step-helpers.js';

// The park script pushes the branch, which runs the pre-push hook.
const PARK_TIMEOUT_SECONDS = 600;
const PARKED_PREFIX = 'parked: ';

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
  : `${PARKED_PREFIX}${reason}`
  ).slice(0, STATUS_DESCRIPTION_LIMIT);

/** Posts the verdict's GAIA-Audit status, then marks a clean pull request ready or parks a parked one. */
export const postStatusAndHandOff = (
  context: PublishContext,
  target: {
    /** Set when the PR head is not the audited head. */
    moved?: MovedHead;
    /** Reposts the summary, with the "What you can do" block, or with Unfixed leaving out the stopping findings the park comment quotes. */
    postSummary: (isWithParkBlock: boolean, isQuoted?: boolean) => void;
    repository: string;
    statusHead: string;
    stopping: readonly StoppingFinding[];
  },
  summary: AuditSummary & {verdict: 'clean' | 'parked'}
): void => {
  const {moved, postSummary, repository, statusHead, stopping} = target;
  const {auditFolder, effects, machineryRoot, pr, root} = context;
  const gaiaVersion = (
    effects.readFile(path.join(root, '.gaia/VERSION')) ?? ''
  ).trim();
  const reason = scrubForGitHub(context, summary.reason);
  const fields =
    moved &&
    movedHeadFields(
      {...moved, runReason: scrubForGitHub(context, moved.runReason)},
      STATUS_DESCRIPTION_LIMIT - PARKED_PREFIX.length
    );
  // Both checked before the failure status posts: a detail or a body the park
  // script refuses would leave that status with no park behind it.
  const detail =
    summary.verdict === 'parked' ?
      checkedParkDetail(context, fields?.parkReason ?? reason)
    : '';
  const parkScript = path.join(machineryRoot, '.gaia/scripts/autonomy-park.sh');
  const comment =
    summary.verdict === 'parked' ?
      parkCommentArguments(context, parkScript, {
        head: summary.head,
        isAcceptUnavailable: summary.isAcceptUnavailable,
        isUnattended: summary.isUnattended,
        reason,
        rerunFlag: rerunFlag(summary),
        stopping,
      })
    : undefined;

  // Without the rendered park comment the person would have no way on: the
  // summary comment, which left the block to it, takes it back, and an earlier
  // run's park comment, with its old reason and accept lines, is stale, so it
  // goes first, before a summary post that can fail.
  if (summary.isUnattended && comment?.isParkCommentRendered === false) {
    removeParkComment(context, repository);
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
          reason: fields?.statusReason ?? reason,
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
