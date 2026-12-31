/** The verdict record, one per audited head: its shape and where it lives. */
import {z} from 'zod';
import path from 'node:path';
import type {Deferral, DeferralCriterion} from './minor-rubric.js';
import {REASON_TAGS} from './reason-tags.js';
import type {ReasonTag} from './reason-tags.js';
import {
  findingOutcomes,
  recordRoutes,
  recordVerdicts,
  severities,
  tiers,
} from './state.js';
import type {Finding, FlowContext, Leftover} from './state.js';

// Typed against the rubric, which cannot be imported here (it imports this
// module), so a criterion added or dropped there fails the type check.
const recordedCriteria = {
  1: true,
  2: true,
  3: true,
  4: true,
  5: true,
} as const satisfies Record<DeferralCriterion, true>;

/**
 * A finding a run left standing, carried for the next run to re-check. Its id
 * and outcome are optional, since older records carry neither.
 */
const recordFindingSchema = z.strictObject({
  category: z.string().optional(),
  /** A challenger ruled on it, so a re-report of its fix is not challenged again. */
  challenged: z.boolean().optional(),
  /** Why a `deferred` one was deferred; older records carry none. */
  deferral: z
    .strictObject({
      by: z.custom<Deferral['by']>(
        (value) => value === 'driver' || value === 'judge'
      ),
      criterion: z.custom<DeferralCriterion>(
        (value) =>
          typeof value === 'number' && Object.hasOwn(recordedCriteria, value)
      ),
      unreachable: z.literal(true).optional(),
    })
    .optional(),
  failure_scenario: z.string().optional(),
  file: z.string(),
  /** A review says an audit's fix broke it, so a later run takes it up again. */
  fix_break: z.literal(true).optional(),
  id: z.string().optional(),
  line: z.number().int().optional(),
  /** The fixer's `cannot_fix:`, `dispute:` and polish notes, which a reopened authored Minor's next fix reads, as does that of a raise that replaces a carried one. */
  notes: z.array(z.string()).optional(),
  outcome: z.literal(findingOutcomes).optional(),
  /** The question left open about it. */
  question: z.string().optional(),
  /** The head `line` counts in; older records carry none. */
  raised_at: z
    .string()
    .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
    .optional(),
  /** A break is rare and harmless, so a later run records it when the brief rejects its claim. */
  rare_and_harmless: z.literal(true).optional(),
  /** Why a review recorded it, as its row's reason tag. */
  recorded_tag: z
    .custom<ReasonTag>((value) =>
      Object.values(REASON_TAGS).includes(value as ReasonTag)
    )
    .optional(),
  /** The stated requirement it breaks; `admitted` when a check of the brief agreed, so a fix takes it wherever its line sits. */
  requirement: z
    .strictObject({
      admitted: z.boolean().optional(),
      id: z.string(),
      text: z.string(),
    })
    .optional(),
  severity: z.literal(severities),
  /** It repeats another finding's defect, so an unchanged file is left alone. */
  sibling: z.boolean().optional(),
  summary: z.string(),
  /** The driver's line on a `recorded` finding left unsettled with no `question`; kept apart because the summary lists a `question` as one somebody must answer. */
  unsettled: z.string().optional(),
});

/** What a run takes from a record of the requirement its finding breaks. */
export type CarriedClaim = Pick<
  Finding,
  'admittedAs' | 'isRequirementUnchecked' | 'requirement'
>;

export type RecordFinding = z.infer<typeof recordFindingSchema>;

// The marks of a claim that a record says a check of the brief agreed with.
const CHECKED_CLAIM = {
  admittedAs: 'requirement',
  isRequirementUnchecked: false,
} as const satisfies CarriedClaim;

/** The requirement a record says its finding breaks, and whether a check agreed. */
export const carriedRequirement = ({
  fix_break: isBreak,
  requirement,
}: RecordFinding): CarriedClaim =>
  requirement === undefined ?
    {}
  : {
      // A break's claim is not published until a check agrees with it.
      ...(isBreak === true ? {isRequirementUnchecked: true} : {}),
      // Its flag outlives its `admittedAs`, which a break's own mark replaces.
      ...(requirement.admitted === true ? CHECKED_CLAIM : {}),
      requirement: {id: requirement.id, text: requirement.text},
    };

/** What a record keeps of a finding's break marks and of the reason a review recorded it. */
export const ownFixRecordFields = ({
  admittedAs,
  isRareAndHarmless,
  recordedTag,
}: Finding): Pick<
  RecordFinding,
  'fix_break' | 'rare_and_harmless' | 'recorded_tag'
> => ({
  ...(admittedAs === 'fix-break' ? {fix_break: true} : {}),
  ...(admittedAs === 'fix-break' && isRareAndHarmless === true ?
    {rare_and_harmless: true}
  : {}),
  ...(recordedTag === undefined ? {} : {recorded_tag: recordedTag}),
});

/**
 * A record's finding as a reviewer is handed it: what is left out is the
 * driver's own, kept in the record for a later run.
 */
export const reviewerFields = ({
  category: _category,
  failure_scenario: _failureScenario,
  fix_break: _fixBreak,
  notes: _notes,
  question: _question,
  raised_at: _raisedAt,
  rare_and_harmless: _rareAndHarmless,
  recorded_tag: _recordedTag,
  unsettled: _unsettled,
  ...finding
}: RecordFinding) => finding;

/**
 * A leftover no finding raised, such as a check that could not run. A rerun
 * that a person's accepts end runs no stage that would raise it again, so it
 * reads it back from here; a leftover a finding raised it rebuilds from
 * `findings` instead.
 */
const recordLeftoverSchema = z.strictObject({
  class: z.string(),
  line: z.number().int(),
  path: z.string(),
  summary: z.string(),
  /** The test a test-value row is about, so a rerun can check it still stands. */
  test: z.strictObject({fullName: z.string(), signal: z.string()}).optional(),
});

/** The leftover class every test-value row carries, before its route. */
export const WORTHINESS_CLASS_PREFIX = 'worthiness/';

// Less the test-value rows that name no test. Only a record from before rows
// named theirs holds one, and nothing could prove it stale; the run folder's
// recorded row stands in for it.
const recordLeftoversSchema = z
  .array(recordLeftoverSchema)
  .transform((leftovers) =>
    leftovers.filter(
      (entry) =>
        !entry.class.startsWith(WORTHINESS_CLASS_PREFIX) ||
        entry.test !== undefined
    )
  );

const sha = z.string().regex(/^[0-9a-f]{40}$/);

/**
 * The verdict record, one per audited head. Its fields are snake_case for a
 * jq reader.
 */
export const auditRecordSchema = z.strictObject({
  /**
   * The findings a person accepted as by design, when that cleared the head,
   * each with the failure scenario the review gave it, since the clean record
   * replaces the parked one that held it.
   */
  accepted: z
    .array(
      z.object({
        failure_scenario: z.string().optional(),
        file: z.string().optional(),
        id: z.string(),
        reason: z.string(),
        summary: z.string().optional(),
      })
    )
    .optional(),
  /** The earlier head, or the merge base, a narrow run planned from. */
  ancestor: sha.optional(),
  audit_folder: z.string(),
  base: z.string(),
  /** The run's model cost in USD, as the summary prices it. */
  cost_usd: z.number().nonnegative().optional(),
  /** The bundle that wrote the record; the merge gate requires the main checkout's. */
  driver: z.string(),
  /** The non-security findings left standing; a security finding is never carried. */
  findings: z.array(recordFindingSchema).optional(),
  head: sha,
  /** The run's leftovers no finding raised; older records carry none. */
  leftovers: recordLeftoversSchema.optional(),
  /**
   * On an interrupted run's record, what the park it replaced left standing.
   * That park's accepts may still end it, and their rerun reads this in place
   * of the interrupted run's own fields. A later run never narrows past these
   * findings either.
   */
  park: z
    .strictObject({
      findings: z.array(recordFindingSchema).optional(),
      /** That park came before the wording check of the whole branch had run. */
      is_wording_unread: z.literal(true).optional(),
      leftovers: recordLeftoversSchema.optional(),
      route: z.literal(recordRoutes),
      withheld_deferred: z.number().int().positive().optional(),
    })
    .optional(),
  pr: z.number().int().positive(),
  /** A PR review covered the pull request up to `pr_reviewed_head`. */
  pr_reviewed: z.boolean().optional(),
  pr_reviewed_head: sha.optional(),
  reason: z.string(),
  /**
   * A record this one replaced at the same head could not be read and may have
   * named a break of an audit's own fix (`mayHoldBreak`), so every later run
   * parks until a person moves or deletes this file. It counts only on a record
   * whose run did not finish a review of the code (`isChecked`).
   */
  replaced_break_unread: z.literal(true).optional(),
  /**
   * The findings not about wording that the records this one replaced at the
   * same head left, fixed or standing, less those a clean code review among
   * them settled. The choice of the wiki wording route reads them, and,
   * unless the record `isChecked`, so does the carry of an audit's own breaks
   * (`carried-breaks.ts`).
   */
  replaced_findings: z.array(recordFindingSchema).optional(),
  /**
   * When the newest clean code review among the records this one replaced at
   * the same head was written: it still settles what other records left. Only
   * the choice of the wiki wording route reads it.
   */
  replaced_review_at: z.iso.datetime().optional(),
  /**
   * A record this one replaced at the same head could not be read, or named no
   * findings or tier, so what it left is unknown until a code review ends
   * clean. Only the choice of the wiki wording route reads it.
   */
  replaced_unreadable: z.literal(true).optional(),
  /**
   * A record this one replaced at the same head named no tier, so its driver
   * wrote no security-seen marker, or was a `--loop` one (`isLoopRecord`). No
   * later run narrows its plan, whatever a code review has read since.
   */
  replaced_untiered: z.literal(true).optional(),
  /**
   * The run's first review finished, and so did the specialist review of a
   * default run that escalated, with no security finding raised and HEAD not
   * moved during the run: the pull request up to `reviewed_head` was reviewed
   * and a later run may start there, unless this run was a wording check of the
   * whole branch.
   */
  reviewed: z.boolean().optional(),
  reviewed_head: sha.optional(),
  route: z.literal(recordRoutes),
  route_reason: z.string(),
  schema: z.literal(1),
  tier: z.literal(tiers).optional(),
  verdict: z.literal(recordVerdicts),
  /** The run's wall time in seconds, as the summary reports it. */
  wall_seconds: z.number().int().nonnegative().optional(),
  /**
   * How many standing security findings no accept settles, left out of `findings`,
   * not counting those a park stopped on.
   * A rerun that a person's accepts start at this head never reads them from
   * here, so its summary adds this count, less one for each file and stated
   * problem it covers that the rerun's own stages raised again. The local
   * security record says which it covers; when it does not, none is taken off.
   */
  withheld_deferred: z.number().int().positive().optional(),
  written_at: z.iso.datetime(),
});

export type AuditRecord = z.infer<typeof auditRecordSchema>;

// The route of the deleted `--loop` flow, which only an older record names.
const RETIRED_ROUTE = 'loop';

const routedSchema = z.looseObject({
  park: z.looseObject({route: z.unknown()}).optional(),
  route: z.unknown(),
});

const namesRetiredRoute = ({park, route}: z.infer<typeof routedSchema>) =>
  route === RETIRED_ROUTE || park?.route === RETIRED_ROUTE;

const currentRoute = (route: unknown): unknown =>
  route === RETIRED_ROUTE ? 'none' : route;

/** Whether `json` is a record a `--loop` run left, or one holding such a run's park. */
export const isLoopRecord = (json: unknown): boolean => {
  const routed = routedSchema.safeParse(json);

  return routed.success && namesRetiredRoute(routed.data);
};

/**
 * A `--loop` record, its retired route read as `none`, for what it left
 * standing and whether it reviewed the code; undefined for any other record,
 * or one with a further problem.
 */
export const readLoopRecord = (json: unknown): AuditRecord | undefined => {
  const routed = routedSchema.safeParse(json);

  if (!routed.success || !namesRetiredRoute(routed.data)) return undefined;

  const {park, route} = routed.data;

  return auditRecordSchema.safeParse({
    ...routed.data,
    ...(park === undefined ?
      {}
    : {park: {...park, route: currentRoute(park.route)}}),
    route: currentRoute(route),
  }).data;
};

/** Whether `record`'s run reviewed code: a wording check and a settled run mark their record `reviewed`, yet read none. */
export const isCodeReviewed = ({reviewed, tier}: AuditRecord): boolean =>
  tier !== 'prose' && tier !== 'settled' && reviewed === true;

/**
 * Whether `record` is a wording check of the whole branch, which reviewed no
 * code: the only run planned from the merge base itself as a `prose` one.
 */
export const isWholeWordingRecord = ({
  ancestor,
  base,
  tier,
}: AuditRecord): boolean => tier === 'prose' && ancestor === base;

/**
 * Whether what `record` left is unknown: it names no findings or no tier, as an
 * older driver's may, or it replaced a record whose own leavings are unknown
 * (`replaced_unreadable`).
 */
export const isLeftUnknown = ({
  findings,
  replaced_unreadable: isReplacedUnreadable,
  tier,
}: AuditRecord): boolean =>
  isReplacedUnreadable === true || findings === undefined || tier === undefined;

/** What a record keeps of the one it replaces at the same head. */
export type ReplacedFields = Pick<
  AuditRecord,
  | 'replaced_break_unread'
  | 'replaced_findings'
  | 'replaced_review_at'
  | 'replaced_unreadable'
  | 'replaced_untiered'
>;

/** Whether `record` names no tier, or carries `replaced_untiered`. */
export const isUntiered = ({
  replaced_untiered: isReplacedUntiered,
  tier,
}: AuditRecord): boolean => isReplacedUntiered === true || tier === undefined;

const pullRequestSchema = z.object({pr: z.number()});

/**
 * Whether `json` is a record that does not parse and could be `pr`'s. A file
 * naming another pull request is not, whatever else it holds: another driver's
 * records may carry other fields.
 */
export const isUnreadableRecordOf = (json: unknown, pr: number): boolean => {
  const named = pullRequestSchema.safeParse(json);

  return (
    !auditRecordSchema.safeParse(json).success &&
    (!named.success || named.data.pr === pr)
  );
};

/** Whether an unreadable record's `text` may name a break; undefined is a file that cannot be opened. */
export const mayHoldBreak = (text: string | undefined): boolean =>
  text === undefined ||
  text.includes('"fix_break"') ||
  text.includes('"replaced_break_unread"');

/**
 * Whether `record`'s run finished a review of the code, so it got past the check
 * that every earlier break could be read.
 */
export const isChecked = (record: AuditRecord): boolean =>
  record.verdict !== 'interrupted' && isCodeReviewed(record);

/** `records`, the newest first. */
export const newestFirst = (records: readonly AuditRecord[]): AuditRecord[] =>
  records.toSorted((first, second) =>
    second.written_at.localeCompare(first.written_at)
  );

/** The directory of records, which Claude's tools cannot write. */
export const recordDirectory = (mainRoot: string): string =>
  path.join(mainRoot, '.gaia/local/protected/audit');

/** Whether nothing is at `file`, which `readFile` cannot tell from a file it may not read. */
export const isAbsent = (
  effects: Pick<FlowContext['effects'], 'run'>,
  file: string
): boolean => effects.run('test', ['!', '-e', file]).exitCode === 0;

/** The protected audit folder's file names; undefined when it cannot be listed. */
export const listRecords = ({
  effects,
  mainRoot,
}: Pick<FlowContext, 'effects' | 'mainRoot'>): string[] | undefined => {
  const listed = effects.run('ls', ['-1', recordDirectory(mainRoot)]);

  return listed.exitCode === 0 ?
      listed.stdout.split('\n').filter((name) => name !== '')
    : undefined;
};

/**
 * The record's `leftovers` field: the leftovers no finding raised. Every
 * leftover a finding raises carries its severity, so one without a severity
 * is the run's own; none is ever a security finding's, which is never listed.
 */
export const recordedLeftovers = (
  leftovers: readonly Leftover[]
): Pick<AuditRecord, 'leftovers'> => {
  const own = leftovers
    .filter((leftover) => leftover.severity === undefined)
    .map(({class: leftoverClass, line, path: file, summary, test}) => ({
      class: leftoverClass,
      line,
      path: file,
      summary,
      ...(test === undefined ? {} : {test}),
    }));

  return own.length === 0 ? {} : {leftovers: own};
};
