/**
 * The run's tier, planned before its first review. A rerun on a head whose
 * ancestor has a record from this pull request reviews only what changed
 * since that record (`delta`), or, when every change is proven prose only
 * after a clean record, runs the prose loop alone (`prose`). Anything the plan
 * cannot establish is `full`: a wrong narrow tier skips the review of a change.
 */
import path from 'node:path';
import {AuditStop} from './model.js';
import {
  changedPaths,
  fullAuditReasons,
  instructionProseFor,
  readPathClasses,
  unprovableModePaths,
} from './path-classes.js';
import {whyNotProse} from './prose-only.js';
import {auditRecordSchema, recordDirectory} from './record.js';
import type {AuditRecord} from './record.js';
import {isAncestor, recordedHeads, whySecurityParked} from './security-park.js';
import type {RecordLocation} from './security-park.js';
import {
  readSecurityRecordFiles,
  securityRecordName,
} from './security-record.js';
import type {FlowContext, RecordFinding} from './state.js';
import {git, parseJson, showAt} from './step-helpers.js';

export type TierPlan = (
  | (TierScope & {
      prReviewSince?: PrReviewScope;
      reason: string;
      tier: 'delta' | 'prose';
    })
  | {prReviewSince?: PrReviewScope; reason: string; tier: 'full'}
) & {
  /** Files earlier runs kept a finding in unpublished, whatever the tier. */
  unpublishedFiles?: string[];
};

/** What changed since which record, and what it left. */
type PrReviewScope = {
  ancestor: string;
  /** Paths the branch changed since the ancestor, its catch-up merges left out. */
  paths: string[];
  priorFindings: RecordFinding[];
};

/** The narrow tiers' scope. */
type TierScope = PrReviewScope & {
  /** The ancestor's chain ran a PR review, so this run's covers only the delta. */
  isPrReviewed: boolean;
  /** The ancestor's own run took the specialist route. */
  isSpecialistSeed: boolean;
  /** The head that chain's last PR review read, where its PR review starts. */
  prReviewedHead?: string;
};

const unpublishedFilesOf = (findings: readonly RecordFinding[]): string[] =>
  findings
    .filter((finding) => finding.unpublished === true)
    .map((finding) => finding.file);

/** Every file the plan carries an unpublished finding for. */
export const carriedUnpublishedFiles = (
  plan: TierPlan | undefined
): string[] => {
  if (plan === undefined) return [];

  return [
    ...new Set([
      ...(plan.unpublishedFiles ?? []),
      ...unpublishedFilesOf(plan.tier === 'full' ? [] : plan.priorFindings),
      ...unpublishedFilesOf(plan.prReviewSince?.priorFindings ?? []),
    ]),
  ];
};

/**
 * The full plan a narrow one becomes mid-run: it still covers the earlier PR
 * review and still keeps the carried unpublished files unpublished.
 */
export const widenedPlan = (plan: TierPlan, reason: string): TierPlan => {
  const unpublishedFiles = carriedUnpublishedFiles(plan);

  return {
    ...(plan.prReviewSince === undefined ?
      {}
    : {prReviewSince: plan.prReviewSince}),
    ...(unpublishedFiles.length === 0 ? {} : {unpublishedFiles}),
    reason,
    tier: 'full',
  };
};

/** The prompt a scoped review appends; a merge base without it reviews in full. */
export const DELTA_PROMPT = 'review-delta';

/** Whether the merge base's machinery has the scoped review prompt. */
export const hasDeltaPrompt = (context: FlowContext): boolean =>
  context.effects.readFile(
    path.join(
      context.machineryRoot,
      '.gaia/audit/prompts',
      `${DELTA_PROMPT}.md`
    )
  ) !== undefined;

const full = (reason: string): TierPlan => ({reason, tier: 'full'});

const readRecord = (
  context: Pick<FlowContext, 'effects'>,
  file: string
): AuditRecord | undefined => {
  const text = context.effects.readFile(file);

  if (text === undefined) return undefined;

  const parsed = auditRecordSchema.safeParse(parseJson(text));

  return parsed.success ? parsed.data : undefined;
};

/** The head a review of the record's run read up to. */
const reviewedUpTo = (record: AuditRecord): string =>
  record.reviewed_head ?? record.head;

/** This pull request's record for `head`, if one reads. */
export const recordFor = (
  context: RecordLocation,
  head: string
): AuditRecord | undefined => {
  const record = readRecord(
    context,
    path.join(recordDirectory(context.mainRoot), `record-${head}.json`)
  );

  return record?.pr === context.pr ? record : undefined;
};

/** Every record of this pull request, newest first. */
const pullRequestRecords = (context: FlowContext): AuditRecord[] => {
  const directory = recordDirectory(context.mainRoot);

  return recordedHeads(context)
    .map((head) =>
      readRecord(context, path.join(directory, `record-${head}.json`))
    )
    .filter((record): record is AuditRecord => record?.pr === context.pr)
    .toSorted((first, second) =>
      second.written_at.localeCompare(first.written_at)
    );
};

/**
 * The newest clean or parked record this pull request's main-checkout driver
 * wrote for a strict ancestor of HEAD that `accepts` takes, or undefined.
 */
const findAncestorRecord = (
  context: FlowContext,
  driver: string,
  accepts: (record: AuditRecord) => boolean = () => true
): AuditRecord | undefined => {
  const head = git(context, 'rev-parse', 'HEAD').stdout.trim();

  return pullRequestRecords(context)
    .filter(
      (record) =>
        record.driver === driver &&
        record.verdict !== 'interrupted' &&
        record.head !== head &&
        accepts(record)
    )
    .find((record) => isAncestor(context, record.head));
};

/** Why the delta is not prose only, or undefined when every path is. */
const whyDeltaNotProse = (
  context: FlowContext,
  {
    ancestor,
    isInstruction,
    paths,
  }: {
    ancestor: string;
    isInstruction: (file: string) => boolean;
    paths: readonly string[];
  }
): string | undefined => {
  const unprovable = unprovableModePaths(context, `${ancestor}..HEAD`);

  if (unprovable === undefined) return 'the file modes could not be read';

  for (const file of paths) {
    if (unprovable.has(file)) {
      return `${file} changes its file mode, or is a link or submodule`;
    }

    const why = whyNotProse({
      after: showAt(context, 'HEAD', file),
      before: showAt(context, ancestor, file),
      file,
      isInstruction: isInstruction(file),
    });

    if (why !== undefined) return why;
  }

  return undefined;
};

const NOT_SPECIALIST = 'was not a specialist audit';

/** Why nothing can be scoped from the record's run, if anything. */
const whyRecordUnusable = (
  record: AuditRecord,
  isSpecialist: boolean
): string | undefined => {
  if (record.security_park === true) return 'parked on a security finding';

  if (record.reviewed !== true) {
    return record.fix_unreviewed === true ?
        'left a fix commit no review read'
      : 'stopped before its review finished';
  }

  // A specialist has read nothing a default run reviewed.
  return isSpecialist && record.route !== 'specialist' ?
      NOT_SPECIALIST
    : undefined;
};

/**
 * Paths changed since `head` that the branch's own diff holds, now or at
 * `head`: a file put back to its base version leaves the diff, and the change
 * still has to be read.
 */
export const branchChangesSince = (
  context: FlowContext,
  head: string
): string[] | undefined => {
  const sinceHead = changedPaths(context, `${head}..HEAD`);
  const onBranch = changedPaths(context, `${context.base}...HEAD`);
  const onBranchThen = changedPaths(context, `${context.base}...${head}`);

  if (
    sinceHead === undefined ||
    onBranch === undefined ||
    onBranchThen === undefined
  ) {
    return undefined;
  }

  const branchPaths = new Set([...onBranch, ...onBranchThen]);

  return sinceHead.filter((file) => branchPaths.has(file));
};

/**
 * What a specialist run's PR review may cover alone: the changes since the head
 * the last PR review read (the head the record's review read up to when no head
 * was kept), from the newest specialist record that ran one, for a plan whose
 * own seed is a default record. Undefined leaves the whole pull request.
 */
const specialistPrReview = (
  context: FlowContext,
  driver: string
): PrReviewScope | undefined => {
  const record = findAncestorRecord(
    context,
    driver,
    (candidate) =>
      candidate.route === 'specialist' &&
      candidate.pr_reviewed === true &&
      candidate.reviewed === true &&
      candidate.security_park === false
  );

  if (record?.findings === undefined) return undefined;

  const from = record.pr_reviewed_head ?? reviewedUpTo(record);
  const paths = branchChangesSince(context, from);

  return (
      paths === undefined ||
        paths.length === 0 ||
        fullAuditReasons(context, paths).length > 0
    ) ?
      undefined
    : {ancestor: from, paths, priorFindings: record.findings};
};

const withPrReview = <Plan extends TierPlan>(
  plan: Plan,
  prReviewSince: PrReviewScope | undefined
): Plan => (prReviewSince === undefined ? plan : {...plan, prReviewSince});

/** The full audit an unusable record leaves. */
const unusableRecordPlan = (
  context: FlowContext,
  driver: string,
  {since, unusable}: {since: string; unusable: string}
): TierPlan => {
  const plan = full(`the run on ${since} ${unusable}`);

  // A default record only blocks the narrow review; an earlier specialist PR
  // review still covers the pull request up to it.
  return unusable === NOT_SPECIALIST ?
      withPrReview(plan, specialistPrReview(context, driver))
    : plan;
};

/** Why no run on these inputs can be narrowed, if anything. */
const whyNeverNarrow = (
  context: FlowContext,
  classes: ReturnType<typeof readPathClasses>
): string | undefined => {
  if (!classes.ok || classes.classes.isLegacy) {
    return 'the merge base has no path classes';
  }

  if (!hasDeltaPrompt(context)) {
    return 'the merge base has no scoped review prompt';
  }

  return whySecurityParked(context);
};

const planScope = (
  context: FlowContext,
  driver: string,
  {isSpecialist = false}: {isSpecialist?: boolean} = {}
): TierPlan => {
  const classes = readPathClasses(context.effects, context.machineryRoot);

  const neverNarrow = whyNeverNarrow(context, classes);

  if (neverNarrow !== undefined) return full(neverNarrow);

  const record = findAncestorRecord(context, driver);

  if (record === undefined) return full('no earlier record on this branch');

  const since = record.head.slice(0, 9);

  // A record written before tiers carried nothing to re-check.
  if (record.findings === undefined || record.security_park === undefined) {
    return full(`the record for ${since} predates scoped reruns`);
  }

  const unusable = whyRecordUnusable(record, isSpecialist);

  if (unusable !== undefined) {
    return unusableRecordPlan(context, driver, {since, unusable});
  }

  const from = reviewedUpTo(record);
  const fromShort = from.slice(0, 9);
  const paths = branchChangesSince(context, from);

  if (paths === undefined) return full('the changed paths could not be read');

  if (paths.length === 0) {
    return full(`the branch changed nothing of its own since ${fromShort}`);
  }

  const reasons = fullAuditReasons(context, paths);

  if (reasons.length > 0) return full(reasons[0] ?? 'a protected path changed');

  const scope: TierScope = {
    ancestor: from,
    isPrReviewed: record.pr_reviewed === true,
    isSpecialistSeed: record.route === 'specialist',
    paths,
    priorFindings: record.findings,
    ...(record.pr_reviewed_head === undefined ?
      {}
    : {prReviewedHead: record.pr_reviewed_head}),
  };

  // A catch-up merge since the ancestor puts the base branch's changes in
  // `ancestor..HEAD`, which the prose loop reads whole.
  const merges = git(context, 'rev-list', '--merges', `${from}..HEAD`);
  const isLinear = merges.exitCode === 0 && merges.stdout.trim() === '';

  if (record.verdict === 'clean' && isLinear) {
    const why = whyDeltaNotProse(context, {
      ancestor: from,
      isInstruction: instructionProseFor(context, classes),
      paths,
    });

    if (why === undefined) {
      return {...scope, reason: `prose only since ${fromShort}`, tier: 'prose'};
    }
  }

  const plan: TierPlan = {
    ...scope,
    reason: `changes since ${fromShort}`,
    tier: 'delta',
  };

  // Kept for a default run that goes on to escalate to a specialist.
  return scope.isSpecialistSeed ? plan : (
      withPrReview(plan, specialistPrReview(context, driver))
    );
};

// Read whatever the tier: a full audit re-reports the same issue with no
// security mark of its own, and only the file says to keep it local. A run
// that stopped before reviewing carried nothing, so it is passed over.
const seedingUnpublishedFiles = (
  context: FlowContext,
  driver: string
): string[] => {
  const record = findAncestorRecord(
    context,
    driver,
    (candidate) =>
      candidate.reviewed === true ||
      unpublishedFilesOf(candidate.findings ?? []).length > 0
  );

  return [...new Set(unpublishedFilesOf(record?.findings ?? []))];
};

// HEAD's own record and its security record need no ancestry: a rerun on the
// same head, or after an amend or rebase, still reads them. The security record
// is the only one that names a file the reviewer itself flagged.
const earlierUnpublishedFiles = (
  context: FlowContext,
  driver: string
): string[] => {
  const securityFiles = readSecurityRecordFiles(context);

  if (securityFiles === undefined) {
    throw new AuditStop(
      'parked',
      `the security record ${securityRecordName(context.pr)} could not be read`
    );
  }

  const head = git(context, 'rev-parse', 'HEAD').stdout.trim();
  const headRecord = recordFor(context, head);

  return [
    ...new Set([
      ...seedingUnpublishedFiles(context, driver),
      ...securityFiles,
      ...(headRecord?.verdict === 'interrupted' ?
        []
      : unpublishedFilesOf(headRecord?.findings ?? [])),
    ]),
  ];
};

/** Decides the run's tier; `driver` is the bundle the records must name. */
export const planTier = (
  context: FlowContext,
  driver: string,
  options: {isSpecialist?: boolean} = {}
): TierPlan => {
  const unpublishedFiles = earlierUnpublishedFiles(context, driver);
  const plan = planScope(context, driver, options);

  return unpublishedFiles.length === 0 ? plan : {...plan, unpublishedFiles};
};
