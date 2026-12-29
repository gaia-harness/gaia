import path from 'node:path';
import {
  acceptedPark,
  dropLoopPark,
  keepAcceptedPark,
  numberStopping,
  writeStopping,
} from './accept.js';
import {replaceBuildCost} from './build-cost.js';
import {totalCost} from './comment-format.js';
import {
  withheldPriors,
  withheldProblems,
  withheldStandingCount,
} from './comment-left.js';
import {publishedSecuritySet} from './comment-withheld.js';
import type {AuditSummary} from './comment.js';
import type {Effects} from './effects.js';
import type {FindingThreads} from './finding-threads.js';
import {runBounded} from './gate.js';
import {isAcceptedParkKept} from './leftover-settle.js';
import {movedHead} from './moved-head.js';
import type {MovedHead} from './moved-head.js';
import {parkSteps, rerunFlag} from './park-comment.js';
import {replacedFindings, replacedPark} from './parked-minors.js';
import {removeParkComment, repositoryView} from './publish-comments.js';
import {postStatusAndHandOff} from './publish-status.js';
import {tierFields} from './record-tier-fields.js';
import {
  auditRecordSchema,
  recordDirectory,
  recordedLeftovers,
} from './record.js';
import type {AuditRecord} from './record.js';
import {rowLinks} from './row-links.js';
import {recordRunEnd} from './run-record.js';
import type {RunStart} from './run-record.js';
import {markRunSecurity} from './run-security.js';
import {writeSecurityRecord} from './security-record.js';
import type {RecordVerdict} from './state.js';
import {appendEvent} from './state.js';
import {GH_TIMEOUT_SECONDS} from './step-helpers.js';
import {stopLine} from './stop-rule.js';
import {summaryBody} from './summary-body.js';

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
  run: RunStart;
  /** Told each head the verdict status landed on, so its progress status closes as finished. */
  settleStatus?: (sha: string) => void;
  /** Writes the run's one review; see `FindingThreads`. */
  threads: Pick<FindingThreads, 'postSummary'>;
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

// A rerun of an accepted park that stopped on no finding, as on a failing suite,
// keeps that park while the stopping file still holds it for this head.
const writeParkStopping = (
  context: PublishContext,
  published: AuditSummary,
  replace: () => void
): void => {
  if (
    isAcceptedParkKept(published) &&
    acceptedPark(context, published.head) !== undefined
  ) {
    keepAcceptedPark(context);
  } else {
    replace();
  }
};

/**
 * Publishes a verdict. Parked: the record, the summary, the cost table, the
 * status, then the park. Clean: the same steps then ready, with the clean
 * record written last over a parked one. When the PR's head is no longer the
 * audited head, the verdict is published as a park. Interrupted: the record
 * and the summary. `securityRecord` is the local security file written.
 */
export const publishVerdict = (
  context: PublishContext,
  summary: AuditSummary
): AuditSummary & {securityRecord?: string} => {
  const {auditFolder, base, driver, effects, mainRoot, pr, threads} = context;
  const repositoryNames = repositoryView(context);
  const {name: repository} = repositoryNames;

  // The backstop to the marking at entry: an outcome set since the last add
  // (a refuted security finding, say) changes the set, so every mark is
  // recomputed before anything publishes.
  markRunSecurity([...summary.findings], publishedSecuritySet(summary));
  let published: AuditSummary = summary;
  // The sha the status lands on: the host refuses one it has never seen, so a
  // local head that is not the PR head parks on the PR head, and the park script
  // then pushes the branch, unless HEAD moved during the run.
  let statusHead = summary.head;
  let moved: MovedHead | undefined;
  let prHead: string | undefined;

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

    prHead = view.stdout.trim();

    if (prHead !== summary.head) {
      statusHead = prHead || summary.head;
      const result = movedHead(summary, prHead, statusHead);

      ({moved} = result);
      published = {
        ...published,
        isHeadMoved: statusHead !== summary.head,
        // A moved head blocks nothing by itself, so a park keeps its own mark.
        isUnfinishedOnly:
          summary.verdict === 'clean' || summary.isUnfinishedOnly,
        movedHeadNote: [summary.movedHeadNote, result.moved.park]
          .filter(Boolean)
          .join('; '),
        reason: result.reason,
        verdict: 'parked',
      };
    }
  }

  published = {
    ...published,
    links: rowLinks(context, {
      head: summary.head,
      prHead,
      repository: repositoryNames,
    }),
  };

  // A park on another head than the audited one stopped on nothing a
  // person could accept at the audited head.
  const stopping =
    published.verdict === 'parked' && published.head === statusHead ?
      numberStopping(published.stoppingFindings, published.findings)
    : [];

  const recordContext = {effects, mainRoot, pr, preAuditHead: published.head};
  // Read once, before this run's first write: a clean run writes its record
  // twice.
  const replaced = replacedFindings(recordContext);

  dropLoopPark(recordContext, published.head);

  // The run history takes a verdict only once the record holds it. It feeds
  // the shown costs and the stop of `stop-rule.ts`, never a verdict, so a failed
  // append does not fail the publish.
  const appendRunHistory = (verdict: RecordVerdict): void => {
    try {
      recordRunEnd(context, published, verdict);
    } catch (error) {
      // Not to `events.jsonl`: a full disk refuses that append too.
      process.stderr.write(
        `gaia audit: the run history was not written: ${String(error)}\n`
      );
    }
  };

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
      ...(verdict === 'interrupted' ? replacedPark(recordContext) : {}),
      pr,
      reason,
      ...replaced,
      route: published.route,
      route_reason: published.routeReason,
      schema: 1,
      ...tierFields(published, withheldStandingCount(published)),
      verdict,
      wall_seconds: published.wallSeconds,
      written_at: effects.now().toISOString(),
    });
    appendRunHistory(verdict);
  };

  // The merge gate reads only the record, so a clean one is written last,
  // once every GitHub step has landed. Until then the head's record says
  // parked, which also replaces a clean record an earlier run left for it.
  const isClean = published.verdict === 'clean';

  record(
    isClean ? 'parked' : published.verdict,
    isClean ?
      'publish did not finish: the summary, status or ready step failed'
    : published.reason
  );

  // Read after `record` appended this run to the history.
  published.isNextRunStopped = stopLine(context, pr) !== undefined;

  const stoppingTarget = {
    base,
    head: published.head,
    isConflictPark: published.isConflictPark === true,
    isEveryStageRun: published.isEveryStageRun,
  };

  // Not emptied here for a clean run: a rerun after a failed publish still
  // clears the head on the accepts.
  if (published.verdict === 'parked') {
    writeParkStopping(context, published, () => {
      writeStopping({effects, mainRoot, pr}, stoppingTarget, stopping);
    });
  }

  // A run on accepts adds to the park's record, which holds the accepted ones.
  const securityRecord =
    published.verdict === 'interrupted' ?
      undefined
    : writeSecurityRecord(
        {
          effects,
          isAdded: published.accepted.length > 0,
          mainRoot,
          pr,
          withheldProblems: withheldProblems(published),
        },
        published.head,
        [...published.findings, ...withheldPriors(published)]
      );

  // The steps go in the summary only for an unattended park whose own
  // comment was withheld: a person's session asks them otherwise.
  const postSummary = (isWithSteps: boolean): void => {
    // A render after the first only adds links.
    let isLinkRender = false;
    const isWithheld = threads.postSummary(effects, {
      isInterrupted: published.verdict === 'interrupted',
      render: (commentOf) => {
        const body = summaryBody(context, published, {
          commentOf,
          isLinkRender,
          steps:
            isWithSteps ?
              parkSteps(pr, stopping, {
                isAcceptUnavailable: published.isAcceptUnavailable,
                rerunFlag: rerunFlag(published),
              })
            : [],
        });

        isLinkRender = true;

        return body;
      },
    });

    // A withheld summary has lost its recorded findings, so a clean verdict
    // stops here as a failed publish: the head's record stays parked, and no
    // status or ready step runs.
    if (isWithheld && isClean) {
      throw new Error(
        'the audit summary could not be checked for machine-local references, so it was withheld and the clean verdict was not recorded; run the audit again'
      );
    }
  };

  // Only an unattended park writes the park comment anew; after a clean
  // verdict or an attended park an earlier one is stale. A clean run removes
  // it before the summary, whose publish fails on a withheld clean summary.
  if (isClean) removeParkComment(context, repository);

  postSummary(false);
  appendEvent(effects, auditFolder, {
    kind: 'published',
    reason: published.reason,
    verdict: published.verdict,
  });

  if (published.verdict === 'interrupted') return published;

  // An attended park removes it only once its own summary has posted.
  if (!isClean && !published.isUnattended) {
    removeParkComment(context, repository);
  }

  replaceBuildCost(context, published);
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

  return {...published, securityRecord};
};
