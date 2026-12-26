/**
 * The verdict's GAIA-Audit status and what follows it: the draft marked ready
 * on a clean verdict, the park on a parked one.
 */
import path from 'node:path';
import type {StoppingFinding} from './accept.js';
import {reasonBesideRows} from './comment-opening.js';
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
import {GH_TIMEOUT_SECONDS, git, succeeded} from './step-helpers.js';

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
    /** Reposts the summary with the steps a withheld park comment would have carried. */
    postSummary: (isWithSteps: boolean) => void;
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
  // Not called when it would push the branch, since the merge base's script can
  // predate the option, or would fail, since the branch was renamed or deleted.
  const isParkable =
    summary.unpushedBranch === undefined ||
    (effects.readFile(parkScript)?.includes('--unpushed-branch') === true &&
      git(
        context,
        'rev-parse',
        '--verify',
        '--quiet',
        `refs/heads/${summary.unpushedBranch}`
      ).exitCode === 0);
  const comment =
    isParkable ?
      summary.verdict === 'parked' ?
        parkCommentArguments(context, parkScript, {
          head: summary.head,
          isAcceptUnavailable: summary.isAcceptUnavailable,
          isUnattended: summary.isUnattended,
          reason,
          reasonBeside: reasonBesideRows(summary),
          rerunFlag: rerunFlag(summary),
          stopping,
        })
      : undefined
    : {flags: [], isParkCommentRendered: false};

  // Without the rendered park comment the person would have no way on, so the
  // summary comment is posted again with the steps. An earlier run's park
  // comment, with its old reason and accept lines, is stale, so it goes first,
  // before a summary post that can fail.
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

  if (!isParkable) {
    appendEvent(effects, auditFolder, {
      kind: 'park-skipped',
      why: 'HEAD moved, and the park script of the merge base would push the branch, or the branch is gone',
    });

    return;
  }

  // The driver itself never carries GAIA_AUDIT_CHILD, so the park script
  // accepts this call; it pushes, except past a moved HEAD, and marks the branch parked.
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
      ...(summary.unpushedBranch === undefined ?
        []
      : ['--unpushed-branch', summary.unpushedBranch]),
      '--root',
      root,
    ])
  );
};
