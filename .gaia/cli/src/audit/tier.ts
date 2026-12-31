/**
 * The run's tier, planned before its first review. A rerun whose branch has a
 * reviewed record from this pull request on an ancestor head reviews only the
 * changes since the head that record's review read (`delta`); when every one
 * of them is Markdown proven prose only, neither instruction prose
 * (`instructionProseFor`) nor a page whose steps Claude executes, after a clean
 * record, it runs the prose check alone (`prose`). A default run whose whole
 * branch is a wiki wording change (`tier-wiki.ts`) takes the prose check too,
 * with or without such a record. Anything the plan cannot establish is `full`: a
 * wrong narrow tier skips the review of a change. `follow-up.ts` plans first,
 * after a clean run.
 */
import {z} from 'zod';
import path from 'node:path';
import {isDescriptionChanged} from './description-review.js';
import {readPathClasses} from './path-classes.js';
import type {PathClassesResult} from './path-classes.js';
import {
  auditRecordSchema,
  isUnreadableRecordOf,
  isUntiered,
  isWholeWordingRecord,
  listRecords,
  newestFirst,
  recordDirectory,
} from './record.js';
import type {AuditRecord, RecordFinding} from './record.js';
import {securityRecordName} from './security-record.js';
import {securitySeenName} from './security-seen.js';
import type {FlowContext, RecordRoute} from './state.js';
import {logEvent} from './state.js';
import {git, parseJson} from './step-helpers.js';
import {
  branchChangesSince,
  fullAuditNeeds,
  whyRerunNeedsFullAudit,
} from './tier-paths.js';
import {whyNotProseTier} from './tier-prose.js';
import {planWikiWording} from './tier-wiki.js';

export {isTestFile} from './tier-prose.js';

/** What a narrow run covers, and what it re-checks. */
export type NarrowPlan = {
  /** The head the seed's review read, the head a clean run left for a follow-up check, or the merge base for the whole branch. The delta starts here, except in a follow-up review (`reviewFrom`). */
  ancestor: string;
  /** The seed holds a Minor on the PR description, which has changed since the seed's run. */
  isDescriptionChanged?: true;
  /** The seed's run took the specialist route. */
  isSpecialistSeed: boolean;
  /** Planned from the merge base; only `leftovers` comes from an earlier record. */
  isWholeBranch?: true;
  /** The leftovers no finding raised, from the seed or, for the whole branch, the newest finished run; absent when the seed recorded none. */
  leftovers?: NonNullable<AuditRecord['leftovers']>;
  /** A second diff the review is shown: from git's own merge of `ancestor` and the base branch, over the branch's own changes since it that the diff from `ancestor` does not already show the same way, such as a base change a commit put back. */
  ownMergeDiff?: {from: string; paths: string[]};
  /** The paths changed since `ancestor` that the branch's own diff holds, with those of `ownMergeDiff`; for a follow-up check, the branch's own changes, a catch-up aside; empty on the rerun after an accepted park. */
  paths: string[];
  priorFindings: RecordFinding[];
  /** The head the seed's chain last ran a PR review on, when one did. */
  prReviewedHead?: string;
  reason: string;
  /** When the seed's record was written; absent, no accept counts as given before it. */
  recordedAt?: string;
  /** What a follow-up review diffs from: git's own merge of `ancestor` and the base branch, or `ancestor` itself when nothing came in. */
  reviewFrom?: string;
  tier: 'delta' | 'prose' | 'settled';
};

export type TierPlan = NarrowPlan | {reason: string; tier: 'full'};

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

const securityRecordSchema = z.object({findings: z.array(z.unknown())});

// The PR review record `pr-review-record.sh` writes in the branch's run folder.
// It stores a `security` value on every finding, so anything but `false` counts.
const PR_REVIEW_RECORD = 'pr-review.json';
const prReviewRecordSchema = z.object({
  findings: z.array(z.object({security: z.unknown()})).default([]),
  pr: z.number(),
});

type RecordsContext = Pick<FlowContext, 'effects' | 'mainRoot' | 'pr'>;

/** Why the PR review's record forbids a narrow run, if it does. */
const whyPrReviewHistory = (context: FlowContext): string | undefined => {
  const listed = context.effects.run('ls', ['-1', context.runFolder]);

  if (listed.exitCode !== 0) return 'the PR review record could not be read';

  if (!listed.stdout.split('\n').includes(PR_REVIEW_RECORD)) return undefined;

  const parsed = prReviewRecordSchema.safeParse(
    parseJson(
      context.effects.readFile(
        path.join(context.runFolder, PR_REVIEW_RECORD)
      ) ?? ''
    )
  );

  if (!parsed.success) return 'the PR review record could not be read';

  // The record is per branch, so it can be an earlier pull request's.
  return (
      parsed.data.pr === context.pr &&
        parsed.data.findings.some((finding) => finding.security !== false)
    ) ?
      'the PR review raised a security finding on this pull request'
    : undefined;
};

/**
 * Why this pull request's security history forbids a narrow run: a run once
 * raised a security finding, or the security record holds one or cannot be
 * read. Narrowing would mean carrying security findings across runs.
 */
const whySecurityHistory = (
  context: FlowContext,
  names: readonly string[]
): string | undefined => {
  if (names.includes(securitySeenName(context.pr))) {
    return 'an earlier run on this pull request raised a security finding';
  }

  const recordName = securityRecordName(context.pr);

  if (!names.includes(recordName)) return undefined;

  const parsed = securityRecordSchema.safeParse(
    parseJson(
      context.effects.readFile(
        path.join(recordDirectory(context.mainRoot), recordName)
      ) ?? ''
    )
  );

  if (!parsed.success) return 'the security record could not be read';

  return parsed.data.findings.length > 0 ?
      'the security record holds a finding'
    : undefined;
};

const isAncestor = (context: FlowContext, head: string): boolean =>
  git(context, 'merge-base', '--is-ancestor', head, 'HEAD').exitCode === 0;

/**
 * The audit records of this pull request, and the files that cannot be read
 * and could be one of them (`isUnreadableRecordOf`).
 */
export const readRecords = (
  context: RecordsContext,
  names: readonly string[]
): {records: AuditRecord[]; unreadable: string[]} => {
  const directory = recordDirectory(context.mainRoot);
  const records: AuditRecord[] = [];
  const unreadable: string[] = [];

  for (const name of names.filter((entry) =>
    /^record-[0-9a-f]{40}\.json$/.test(entry)
  )) {
    const json = parseJson(
      context.effects.readFile(path.join(directory, name)) ?? ''
    );
    const parsed = auditRecordSchema.safeParse(json);

    if (parsed.success) {
      if (parsed.data.pr === context.pr) records.push(parsed.data);
    } else if (isUnreadableRecordOf(json, context.pr)) {
      unreadable.push(name);
    }
  }

  return {records, unreadable};
};

/** This pull request's newest record, on any head and with any verdict. */
export const newestRecord = (
  context: RecordsContext
): AuditRecord | undefined =>
  newestFirst(readRecords(context, listRecords(context) ?? []).records)[0];

/**
 * The newest record the main checkout's driver wrote for this pull request on
 * a strict ancestor of HEAD whose first review finished, never an interrupted
 * one, and which carries its standing findings. A wording check of the whole
 * branch never seeds: it reviewed no code.
 */
export const findSeed = (
  context: FlowContext,
  {driver, records}: {driver: string; records: readonly AuditRecord[]}
): AuditRecord | undefined => {
  const head = git(context, 'rev-parse', 'HEAD').stdout.trim();

  return newestFirst(
    records.filter(
      (record) =>
        record.driver === driver &&
        record.verdict !== 'interrupted' &&
        record.head !== head &&
        !isWholeWordingRecord(record) &&
        record.reviewed === true &&
        record.reviewed_head !== undefined &&
        record.findings !== undefined
    )
  ).find(
    (record) =>
      isAncestor(context, record.head) &&
      isAncestor(context, record.reviewed_head ?? record.head)
  );
};

const findingKey = ({file, line, severity, summary}: RecordFinding): string =>
  JSON.stringify([file, line, severity, summary]);

/**
 * The route a run was asked for, which decides the records it may narrow from;
 * the light route is chosen later, never asked for.
 */
export type RunRoute = Exclude<RecordRoute, 'light' | 'none'>;

// A specialist reads what a default run did not.
const SEEDS_BY_RUN_ROUTE: Record<
  RunRoute,
  {isUsable: (seed: AuditRecord['route']) => boolean; kind: string}
> = {
  default: {isUsable: () => true, kind: 'default'},
  specialist: {isUsable: (seed) => seed === 'specialist', kind: 'specialist'},
};

/** Why this run cannot narrow from `seed`, if it cannot. */
export const whySeedUnusable = (
  seed: AuditRecord,
  {records, route}: {records: readonly AuditRecord[]; route: RunRoute}
): string | undefined => {
  // A newer record that could not seed (this head's own, an interrupted one)
  // can hold findings the seed never saw, and narrowing would drop them. One
  // it only carried from the seed is re-checked from the seed.
  const seen = new Set((seed.findings ?? []).map(findingKey));

  if (
    records.some(
      (record) =>
        record.written_at.localeCompare(seed.written_at) > 0 &&
        [...(record.findings ?? []), ...(record.park?.findings ?? [])].some(
          (finding) => !seen.has(findingKey(finding))
        )
    )
  ) {
    return 'a newer record on this pull request than the one to start from leaves findings standing';
  }

  const {isUsable, kind} = SEEDS_BY_RUN_ROUTE[route];

  return isUsable(seed.route) ? undefined : (
      `the earlier record was not a ${kind} audit`
    );
};

export type PlanOptions = {
  /** The bundle a seed record must name. */
  driver: string;
  route: RunRoute;
};

type PlanInputs = {
  classes: PathClassesResult & {ok: true};
  records: readonly AuditRecord[];
};

type PlanInputsResult =
  {inputs: PlanInputs; ok: true} | {ok: false; why: string};

const unready = (why: string): PlanInputsResult => ({ok: false, why});

/** What every narrow plan needs, or why the run cannot be narrow. */
export const readPlanInputs = (context: FlowContext): PlanInputsResult => {
  const names = listRecords(context);

  if (names === undefined) {
    return unready('the audit records could not be listed');
  }

  const securityHistory =
    whySecurityHistory(context, names) ?? whyPrReviewHistory(context);

  if (securityHistory !== undefined) return unready(securityHistory);

  const {records, unreadable} = readRecords(context, names);

  if (unreadable.length > 0) {
    return unready(`a record could not be read: ${unreadable.join(', ')}`);
  }

  // A driver that wrote no tier wrote no security-seen marker either, so a
  // security finding its run raised and fixed left no trace. A replaced
  // `--loop` record counts too: `whySeedUnusable` does not read the
  // `replaced_findings` that hold what it left.
  if (records.some((record) => isUntiered(record))) {
    return unready(
      'an earlier record on this pull request, or one it replaced, came from an older audit driver'
    );
  }

  const classes = readPathClasses(context.effects, context.machineryRoot);

  if (!classes.ok || classes.classes.isLegacy) {
    return unready('the merge base has no path classes');
  }

  if (!hasDeltaPrompt(context)) {
    return unready('the merge base has no scoped review prompt');
  }

  return {inputs: {classes, records}, ok: true};
};

// `planReplayRun` (audit-floor/tape.ts) plans with no state.
export const hasUnreadStories = ({
  state,
}: Partial<Pick<FlowContext, 'state'>>): boolean =>
  (state?.unreadTests ?? []).length > 0;

// A plan with no state has no audit, so no description to compare: a replay
// tape holds no answer for that read.
const hasState = ({state}: Partial<Pick<FlowContext, 'state'>>): boolean =>
  state !== undefined;

/** What a narrow plan carries from the record it starts from. */
export const seedFields = (
  context: FlowContext,
  seed: AuditRecord
): Omit<NarrowPlan, 'ancestor' | 'paths' | 'reason' | 'tier'> => ({
  ...(hasState(context) && isDescriptionChanged(context, seed) ?
    {isDescriptionChanged: true as const}
  : {}),
  isSpecialistSeed: seed.route === 'specialist',
  ...(seed.leftovers === undefined ? {} : {leftovers: seed.leftovers}),
  priorFindings: seed.findings ?? [],
  recordedAt: seed.written_at,
  ...(seed.pr_reviewed_head === undefined ?
    {}
  : {prReviewedHead: seed.pr_reviewed_head}),
});

/** The plan from an earlier reviewed record on this pull request. */
const planFromRecord = (
  context: FlowContext,
  {classes, driver, records, route}: PlanInputs & PlanOptions
): TierPlan => {
  const seed = findSeed(context, {driver, records});

  if (seed?.reviewed_head === undefined || seed.findings === undefined) {
    return full('no earlier reviewed record on this branch');
  }

  const unusable = whySeedUnusable(seed, {records, route});

  if (unusable !== undefined) return full(unusable);

  const ancestor = seed.reviewed_head;
  const since = ancestor.slice(0, 9);
  const paths = branchChangesSince(context, ancestor);

  if (paths === undefined) return full('the changed paths could not be read');

  if (paths.length === 0) {
    return full(`the branch changed nothing of its own since ${since}`);
  }

  const needs = fullAuditNeeds(context, paths);
  const reason = whyRerunNeedsFullAudit(context, {
    ancestor,
    hasFullReview: () =>
      seed.tier === 'full' ||
      findSeed(context, {
        driver,
        records: records.filter(({tier}) => tier === 'full'),
      }) !== undefined,
    needs,
  });

  if (reason !== undefined) return full(reason);

  const scope = {ancestor, paths, ...seedFields(context, seed)};

  // The prose tier runs no PR review, which a specialist request asks for, no
  // review of the change itself, which a protected file needs, and no fix round
  // that takes an unreadable story.
  if (
    needs.length === 0 &&
    !hasUnreadStories(context) &&
    route === 'default' &&
    seed.verdict === 'clean' &&
    whyNotProseTier(context, {ancestor, classes, paths}) === undefined
  ) {
    return {...scope, reason: `prose only since ${since}`, tier: 'prose'};
  }

  return {...scope, reason: `changes since ${since}`, tier: 'delta'};
};

/** Decides the run's tier. */
export const planTier = (
  context: FlowContext,
  options: PlanOptions
): TierPlan => {
  const read = readPlanInputs(context);

  if (!read.ok) return full(read.why);

  const {inputs} = read;

  // The prose tier runs no PR review, which the specialist route asks for. The
  // whole branch goes first: a plan from a record never parks on false wording.
  if (options.route === 'default') {
    const wiki = planWikiWording(context, inputs);

    if (wiki.ok) return wiki.plan;

    logEvent(context, {kind: 'wiki-wording-refused', why: wiki.why});
  }

  return planFromRecord(context, {...inputs, ...options});
};

/** The full plan a narrow one becomes mid-run, saying why. */
export const widenedPlan = (reason: string): TierPlan => full(reason);
