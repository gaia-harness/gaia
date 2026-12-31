/**
 * The run record: one entry for every `gaia audit run` that got past its
 * preflight and could write one, in one append-only file. A verdict record is
 * per head, so a rerun on the same head replaces it; an entry here is never
 * replaced.
 */
import {z} from 'zod';
import path from 'node:path';
import {CI_WAIT_STAGE} from './ci.js';
import {auditKinds, auditLabel, totalCost} from './comment-format.js';
import type {AuditKind} from './comment-format.js';
import type {AuditSummary} from './comment.js';
import type {AuditOptions, Preflight} from './preflight.js';
import {recordDirectory} from './record.js';
import type {Finding, FlowContext, RecordVerdict} from './state.js';
import {recordRoutes, recordVerdicts, tiers} from './state.js';
import {git, parseJson} from './step-helpers.js';

const time = z.iso.datetime();

/**
 * `loop` is an audit older drivers ran. Its entries still say what a pull
 * request cost, though no run can be asked for one now.
 */
const recordedKinds = [...auditKinds, 'loop'] as const;

export type RecordedKind = (typeof recordedKinds)[number];

/** The routes a run history can name, those of older drivers included. */
export const historyRoutes = [...recordRoutes, 'loop'] as const;

/**
 * Its fields are snake_case for a jq reader. An unknown field is ignored, so an
 * older driver reads a newer one's entries.
 */
const runEntrySchema = z.object({
  /** A person said to go on after the stop on runs that keep parking (`stop-rule.ts`). */
  after_stop: z.literal(true).optional(),
  /** What the audit summary calls the run. */
  audit: z.literal(recordedKinds),
  /** The run's own folder, which no other run shares: it names the run. */
  audit_folder: z.string(),
  /** Lines added and removed since the merge base when the run started. */
  changed_lines: z.number().int().nonnegative().optional(),
  /** Each model call's session, whose spend is the audit's and not the build's. */
  child_sessions: z.array(z.string()).optional(),
  /**
   * The spans in which CI ran on the head the run started from (`ciSpansOf` in
   * `ci-checks.ts`).
   */
  ci_before: z
    .array(z.object({completed_at: time, started_at: time}))
    .optional(),
  /**
   * How long the run itself waited for CI; absent when the run ended before it
   * could publish, or published before a wait's time was logged.
   */
  ci_wait_seconds: z.number().nonnegative().optional(),
  cost_usd: z.number().nonnegative().optional(),
  /** Absent when the run ended before it could publish. */
  ended_at: time.optional(),
  /**
   * The findings the run ended with. `raised` leaves out those the run took
   * straight from an earlier run's record, but counts one that came in only
   * because a review of this run reported it again under its id. `left` leaves
   * out the fixed, refuted and disputed ones the run did not stop on. Absent
   * when the run ended before it could publish, or an older driver ran it.
   */
  findings: z
    .object({
      fixed: z.number().int().nonnegative(),
      left: z.number().int().nonnegative(),
      raised: z.number().int().nonnegative(),
    })
    .optional(),
  /** A model call could not be fully priced, so `cost_usd` is a minimum. */
  has_unpriced: z.literal(true).optional(),
  /**
   * A model call reported neither usage nor a cost, as one that was killed, so
   * `cost_usd` may leave out what it spent.
   */
  has_unreported_call: z.literal(true).optional(),
  head: z.string(),
  /** `AuditState.isEveryStageRun`; absent when the run ended before it could publish. */
  is_every_stage_run: z.boolean().optional(),
  pr: z.number().int().positive(),
  /** What the person asked for; a default audit that escalates is still one. */
  requested_audit: z.literal(recordedKinds),
  route: z.literal(historyRoutes),
  schema: z.literal(1),
  started_at: time,
  /** It parked on findings to fix (`isStoppedOnFindings`). */
  stopped_on_findings: z.literal(true).optional(),
  /**
   * Absent when the run planned none. A rerun of only the stages an accepted
   * park cut short is never `full`.
   */
  tier: z.literal(tiers).optional(),
  verdict: z.literal(recordVerdicts),
  wall_seconds: z.number().int().nonnegative().optional(),
});

export type RecordContext = Pick<FlowContext, 'effects' | 'mainRoot'>;

export type RunEntry = z.infer<typeof runEntrySchema>;

/** What a run's entry holds from its start on. */
export type RunStart = Pick<
  RunEntry,
  'after_stop' | 'changed_lines' | 'ci_before' | 'started_at'
> & {requested_audit: AuditKind};

type RunContext = Pick<FlowContext, 'auditFolder' | 'pr'> &
  RecordContext & {run: RunStart};

const runRecordFile = (mainRoot: string): string =>
  path.join(recordDirectory(mainRoot), 'runs.jsonl');

const append = ({effects, mainRoot}: RecordContext, entry: RunEntry): void => {
  effects.mkdir(recordDirectory(mainRoot));
  effects.appendFile(runRecordFile(mainRoot), `${JSON.stringify(entry)}\n`);
};

/**
 * Every run's entry. A run writes a row at its start and again as it publishes;
 * its last row stands.
 */
export const readRunEntries = ({
  effects,
  mainRoot,
}: RecordContext): RunEntry[] => {
  const entries = new Map<string, RunEntry>();
  const text = effects.readFile(runRecordFile(mainRoot)) ?? '';

  for (const line of text.split('\n')) {
    const parsed = runEntrySchema.safeParse(parseJson(line));

    if (parsed.success) entries.set(parsed.data.audit_folder, parsed.data);
  }

  return [...entries.values()];
};

/** Lines the branch adds and removes since `base`; undefined when git cannot say. */
const changedLineCount = (
  context: Pick<FlowContext, 'effects' | 'root'>,
  base: string
): number | undefined => {
  const diff = git(context, 'diff', '--shortstat', `${base}...HEAD`);

  if (diff.exitCode !== 0) return undefined;

  // ` 2 files changed, 10 insertions(+), 3 deletions(-)`, or nothing.
  return diff.stdout
    .split(',')
    .slice(1)
    .reduce((sum, part) => sum + Number.parseInt(part, 10), 0);
};

export const runStartOf = (
  effects: FlowContext['effects'],
  options: AuditOptions,
  {base, ciBefore, isAfterStop}: Preflight
): RunStart => ({
  ...(isAfterStop && {after_stop: true}),
  changed_lines: changedLineCount({effects, root: options.root}, base),
  ...(ciBefore !== undefined && {
    ci_before: ciBefore.map(({completedAt, startedAt}) => ({
      completed_at: completedAt,
      started_at: startedAt,
    })),
  }),
  requested_audit: auditLabel({
    isSpecialistRequested: options.isSpecialist,
    route: 'none',
  }),
  started_at: effects.now().toISOString(),
});

/**
 * Throws when the record folder cannot be made or written: the verdict record
 * goes there at the end, so a run stops before a model call is paid for.
 */
export const requireRecordFolder = ({
  effects,
  mainRoot,
}: RecordContext): void => {
  const directory = recordDirectory(mainRoot);

  effects.mkdir(directory);

  if (effects.run('test', ['-w', directory]).exitCode !== 0) {
    throw new Error(`the audit record folder cannot be written: ${directory}`);
  }
};

/** Writes the entry a run keeps if it is killed: interrupted, with no cost and no end. */
export const recordRunStart = (context: RunContext, head: string): void => {
  append(context, {
    ...context.run,
    audit: context.run.requested_audit,
    audit_folder: context.auditFolder,
    head,
    pr: context.pr,
    route: 'none',
    schema: 1,
    verdict: 'interrupted',
  });
};

const ciWaitEventSchema = z.union([
  z.object({kind: z.literal('stage'), stage: z.string()}),
  z.object({
    kind: z.literal('stage-time'),
    name: z.literal(CI_WAIT_STAGE),
    seconds: z.number(),
    time: z.iso.datetime(),
  }),
  z.object({
    kind: z.literal('model-call'),
    time: z.iso.datetime(),
    wallSeconds: z.number(),
  }),
]);

type Span = {end: number; start: number};

// An event is logged as what it times ends.
const spanOf = (endedAt: string, seconds: number): Span => {
  const end = Date.parse(endedAt) / 1000;

  return {end, start: end - seconds};
};

// The part of `wait` in which no model call ran: a review beside the wait is
// the audit's own work.
const idleSeconds = (wait: Span, calls: readonly Span[]): number => {
  let idle = 0;
  let from = wait.start;

  for (const {end, start} of calls.toSorted((a, b) => a.start - b.start)) {
    idle += Math.max(0, Math.min(start, wait.end) - from);
    from = Math.max(from, end);
  }

  return idle + Math.max(0, wait.end - from);
};

// Undefined when a CI wait's time is not logged yet: a signal does not end the
// sleep between two reads, so the run can publish before the wait settles.
const ciWaitSeconds = ({
  auditFolder,
  effects,
}: Pick<FlowContext, 'auditFolder' | 'effects'>): number | undefined => {
  const events = effects.readFile(path.join(auditFolder, 'events.jsonl')) ?? '';
  const calls: Span[] = [];
  const waits: Span[] = [];
  let isWaiting = false;

  for (const line of events.split('\n')) {
    const {data: event} = ciWaitEventSchema.safeParse(parseJson(line));

    if (event?.kind === 'stage') isWaiting = event.stage === CI_WAIT_STAGE;

    if (event?.kind === 'stage-time') {
      isWaiting = false;
      waits.push(spanOf(event.time, event.seconds));
    }

    if (event?.kind === 'model-call') {
      calls.push(spanOf(event.time, event.wallSeconds));
    }
  }

  if (isWaiting) return undefined;

  return waits.reduce((sum, wait) => sum + idleSeconds(wait, calls), 0);
};

/**
 * The id a call's spend stands under in the usage ledger. '' means a resumed
 * call that printed no id, whose session an earlier call of the run names.
 */
export const spendSessionId = ({
  sessionId,
  unreportedSessionId = '',
}: AuditSummary['calls'][number]): string => sessionId || unreportedSessionId;

const findingCounts = ({
  findings,
  stoppingFindings,
}: AuditSummary): RunEntry['findings'] => {
  const stopping = new Set(stoppingFindings.map(({id}) => id));
  const closed = new Set<Finding['outcome']>(['disputed', 'fixed', 'refuted']);

  return {
    fixed: findings.filter(({outcome}) => outcome === 'fixed').length,
    // A park can stop on a disputed finding, which then waits on a person.
    left: findings.filter(
      ({id, outcome}) => stopping.has(id) || !closed.has(outcome)
    ).length,
    raised: findings.filter((finding) => finding.isCarriedIn !== true).length,
  };
};

const isStoppedOnFindings = (
  summary: AuditSummary,
  verdict: RecordVerdict
): boolean =>
  verdict === 'parked' &&
  // A red check and a failed gate are listed as findings too.
  (summary.isOnFindings === true ||
    summary.stoppingFindings.some(
      ({source}) => source !== 'ci' && source !== 'final-gate'
    )) &&
  summary.isConflictPark !== true &&
  summary.isQuestionPark !== true &&
  summary.isHeadMoved !== true &&
  summary.movedHeadNote === undefined;

/** Completes the run's entry as it publishes. */
export const recordRunEnd = (
  context: RunContext,
  summary: AuditSummary,
  verdict: RecordVerdict
): void => {
  append(context, {
    ...context.run,
    audit: auditLabel(summary),
    audit_folder: context.auditFolder,
    child_sessions: summary.calls
      .map((call) => spendSessionId(call))
      .filter((id) => id !== ''),
    ci_wait_seconds: ciWaitSeconds(context),
    cost_usd: Number(totalCost(summary).toFixed(2)),
    ended_at: context.effects.now().toISOString(),
    findings: findingCounts(summary),
    ...(summary.pricedCalls.some((call) => call.isMinimum === true) && {
      has_unpriced: true,
    }),
    ...(summary.calls.some(
      (call) =>
        call.cliCostUsd === 0 &&
        Object.values(call.usageByModel).every((buckets) =>
          Object.values(buckets).every((count) => count === 0)
        )
    ) && {has_unreported_call: true}),
    head: summary.head,
    is_every_stage_run: summary.isEveryStageRun,
    pr: context.pr,
    route: summary.route,
    schema: 1,
    ...(isStoppedOnFindings(summary, verdict) && {stopped_on_findings: true}),
    ...(summary.tier !== undefined && {tier: summary.tier.tier}),
    verdict,
    wall_seconds: summary.wallSeconds,
  });
};
