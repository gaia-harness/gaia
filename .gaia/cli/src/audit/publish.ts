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
import {
  renderComment,
  scrubForGitHub,
  scrubForGitHubChecked,
} from './comment.js';
import type {Effects} from './effects.js';
import {runBounded} from './gate.js';
import {movedHead, movedHeadFields} from './moved-head.js';
import type {MovedHead} from './moved-head.js';
import {parkCommentArguments} from './park-comment-arguments.js';
import {parkBlock, rerunFlag} from './park-comment.js';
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
const PARKED_PREFIX = 'parked: ';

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
  : `${PARKED_PREFIX}${reason}`
  ).slice(0, STATUS_DESCRIPTION_LIMIT);

const postStatusAndHandOff = (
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
  let moved: MovedHead | undefined;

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
      const result = movedHead(summary, prHead, statusHead);

      ({moved} = result);
      published = {...summary, reason: result.reason, verdict: 'parked'};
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
      wall_seconds: published.wallSeconds,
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
    isConflictPark: published.isConflictPark === true,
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

    const {isWithheld, text} = scrubForGitHubChecked(
      context,
      renderComment(
        published,
        isWithParkBlock ?
          parkBlock(pr, stopping, {
            isAcceptUnavailable: published.isAcceptUnavailable,
            isDefused: true,
            reason: published.reason,
            rerunFlag: rerunFlag(published),
          })
        : [],
        isWithParkBlock || isQuoted ? stopping : []
      )
    );

    write(context, repository, text);

    // A withheld summary has lost its recorded findings, so a clean verdict
    // stops here as a failed publish: the head's record stays parked, and no
    // status or ready step runs.
    if (isWithheld && isClean) {
      throw new Error(
        'the summary comment could not be checked for machine-local references, so it was withheld and the clean verdict was not recorded; run the audit again'
      );
    }
  };

  // Only an unattended park writes the park comment anew; after a clean
  // verdict or an attended park an earlier one is stale. A clean run removes
  // it before the summary, whose publish fails on a withheld clean summary.
  if (isClean) removeParkComment(context, repository);

  postSummary(published.verdict === 'parked' && !published.isUnattended);
  appendEvent(effects, auditFolder, {
    kind: 'published',
    reason: published.reason,
    verdict: published.verdict,
  });

  if (published.verdict === 'interrupted') return published;

  // An attended park removes it only once its own summary, which carries the
  // park block, has posted.
  if (!isClean && !published.isUnattended) {
    removeParkComment(context, repository);
  }

  replaceBuildCost(context, published.calls);
  postStatusAndHandOff(
    context,
    {
      moved,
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
