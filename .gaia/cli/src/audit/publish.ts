/**
 * Everything the audit writes outside its own folder: the verdict record, the
 * summary comment, the build-cost block in the PR body, the GAIA-Audit
 * status, and the park.
 */
import path from 'node:path';
import {numberStopping, writeStopping} from './accept.js';
import {replaceBuildCost} from './build-cost.js';
import {totalCost} from './comment-format.js';
import type {AuditSummary} from './comment.js';
import {renderComment, scrubForGitHubChecked} from './comment.js';
import type {Effects} from './effects.js';
import {runBounded} from './gate.js';
import {movedHead} from './moved-head.js';
import type {MovedHead} from './moved-head.js';
import {parkBlock, rerunFlag} from './park-comment.js';
import {parkedRecord} from './parked-minors.js';
import {
  editSummaryComment,
  removeParkComment,
  repositoryName,
  upsertSummaryComment,
} from './publish-comments.js';
import {postStatusAndHandOff} from './publish-status.js';
import {tierFields} from './record-tier-fields.js';
import {
  auditRecordSchema,
  recordDirectory,
  recordedLeftovers,
} from './record.js';
import type {AuditRecord} from './record.js';
import {markRunSecurity, runSecuritySet} from './run-security.js';
import {writeSecurityRecord} from './security-record.js';
import type {RecordVerdict} from './state.js';
import {appendEvent} from './state.js';
import {GH_TIMEOUT_SECONDS} from './step-helpers.js';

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

// The stopping file of a park at this head outlives an interrupted run, so a
// person's accepts still end that park, and their rerun reads what it left
// standing from its record. An interrupted run may hold none of it yet.
const isParkStanding = (
  {effects, mainRoot, pr}: PublishContext,
  {head, verdict}: AuditSummary
): boolean =>
  verdict === 'interrupted' &&
  parkedRecord({effects, mainRoot, pr, preAuditHead: head})?.verdict ===
    'parked';

// The merge gate reads only the record, so a clean one is written last, once
// every GitHub step has landed. Until then the head's record says parked, which
// also replaces a clean record an earlier run left for it.
const firstRecord = ({
  reason,
  verdict,
}: AuditSummary): [verdict: RecordVerdict, reason: string] =>
  verdict === 'clean' ?
    [
      'parked',
      'publish did not finish: the comment, status or ready step failed',
    ]
  : [verdict, reason];

/**
 * Publishes a verdict. Parked: the record, the comment, the build cost, the
 * status, then the park. Clean: the same steps then ready, with the clean
 * record written last over a parked one. When the PR's head is no longer the
 * audited head, the verdict is published as a park. Interrupted: the comment,
 * and the record unless a park's stands at this head.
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
          accepted: published.accepted.map(
            ({finding, impact, reason: why}) => ({
              ...(impact === undefined ? {} : {failure_scenario: impact}),
              file: finding.file,
              id: finding.id,
              reason: why,
              summary: finding.summary,
            })
          ),
        }),
      audit_folder: auditFolder,
      base,
      cost_usd: Number(totalCost(published).toFixed(2)),
      driver,
      head: published.head,
      ...recordedLeftovers(published.leftovers),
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

  const isClean = published.verdict === 'clean';

  if (!isParkStanding(context, published)) record(...firstRecord(published));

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
