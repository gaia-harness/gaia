/**
 * The run's tier, planned before its first review. A rerun on a head whose
 * ancestor has a record from this pull request reviews only what changed
 * since that record (`delta`), or, when every change is proven prose only
 * after a clean record, runs the prose loop alone (`prose`). Anything the plan
 * cannot establish is `full`: a wrong narrow tier skips the review of a change.
 */
import {z} from 'zod';
import path from 'node:path';
import {
  changedPaths,
  fullAuditReasons,
  instructionProseFor,
  modeChangedPaths,
  readPathClasses,
} from './path-classes.js';
import {whyNotProse} from './prose-only.js';
import {auditParkSchema, auditRecordSchema, recordDirectory} from './record.js';
import type {AuditRecord} from './record.js';
import type {FlowContext, RecordFinding} from './state.js';
import {git, parseJson, showAt} from './step-helpers.js';

export type TierPlan =
  | (TierScope & {
      prReviewSince?: PrReviewScope;
      reason: string;
      tier: 'delta' | 'prose';
    })
  | {prReviewSince?: PrReviewScope; reason: string; tier: 'full'};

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

type RecordLocation = Pick<FlowContext, 'effects' | 'mainRoot' | 'pr'>;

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

const isAncestor = (context: FlowContext, head: string): boolean =>
  git(context, 'merge-base', '--is-ancestor', head, 'HEAD').exitCode === 0;

/** The heads that have a record file, whichever pull request wrote it. */
const recordedHeads = (context: FlowContext): string[] => {
  const listed = context.effects.run('ls', [
    '-1',
    recordDirectory(context.mainRoot),
  ]);

  if (listed.exitCode !== 0) return [];

  return listed.stdout
    .split('\n')
    .flatMap((name) => /^record-([0-9a-f]{40})\.json$/.exec(name)?.[1] ?? []);
};

type ParkReading = {isUnreadable: boolean; record?: ParkRecord};

type ParkRecord = z.infer<typeof auditParkSchema>;

/**
 * What the record file for `head` says to park detection. It is unreadable when
 * it is this pull request's, or names no pull request, and its park fields do
 * not parse.
 */
const readPark = (context: RecordLocation, head: string): ParkReading => {
  const text = context.effects.readFile(
    path.join(recordDirectory(context.mainRoot), `record-${head}.json`)
  );

  if (text === undefined) return {isUnreadable: false};

  const json = parseJson(text);
  const parsed = auditParkSchema.safeParse(json);

  if (parsed.success) {
    return {
      isUnreadable: false,
      ...(parsed.data.pr === context.pr ? {record: parsed.data} : {}),
    };
  }

  const owner = z.object({pr: z.number()}).safeParse(json);

  return {isUnreadable: !owner.success || owner.data.pr === context.pr};
};

/** Whether the record for `head` holds a security park, or cannot say. */
export const mayHoldSecurityPark = (
  context: RecordLocation,
  head: string
): boolean => {
  const {isUnreadable, record} = readPark(context, head);

  return isUnreadable || record?.security_park === true;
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
 * Why a recorded security park forces a full audit: HEAD's record or the pull
 * request's newest reviewed one holds one, or a record cannot be read. Neither
 * needs to be an ancestor or this driver's: no security finding is carried to a
 * later run, so an older seed would not re-check it, and an amend or rebase
 * drops the parked head from the history.
 */
const whySecurityParked = (context: FlowContext): string | undefined => {
  const records: ParkRecord[] = [];

  for (const recorded of recordedHeads(context)) {
    const {isUnreadable, record} = readPark(context, recorded);

    if (isUnreadable) {
      return `the record for ${recorded.slice(0, 9)} could not be read`;
    }

    if (record !== undefined) records.push(record);
  }

  records.sort((first, second) =>
    second.written_at.localeCompare(first.written_at)
  );

  const head = git(context, 'rev-parse', 'HEAD').stdout.trim();
  const parked = [
    records.find((record) => record.head === head),
    records.find(
      (record) =>
        (record.verdict !== 'interrupted' && record.reviewed === true) ||
        record.security_park === true
    ),
  ].find((record) => record?.security_park === true);

  return parked === undefined ? undefined : (
      `the run on ${parked.head.slice(0, 9)} parked on a security finding`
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
  const modeChanged = modeChangedPaths(context, `${ancestor}..HEAD`);

  if (modeChanged === undefined) return 'the file modes could not be read';

  for (const file of paths) {
    if (modeChanged.has(file)) return `${file} changes its file mode`;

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

/** Decides the run's tier; `driver` is the bundle the records must name. */
export const planTier = (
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
