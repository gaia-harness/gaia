import {z} from 'zod';
/**
 * The audit's value sets, its findings and model-call records, the verdict
 * record, and the event log.
 */
import path from 'node:path';
import type {LeftoverEntry} from '../residue/leftovers.js';
import type {Acceptance} from './accept.js';
import type {BriefSources} from './brief.js';
import type {Effects} from './effects.js';
import type {CallResult, CallSpec} from './model.js';
import type {SpecialistAuditSignal} from './signal.js';
import type {TierPlan} from './tier.js';

/** The verdicts a record carries; only `clean` is a passing verdict. */
const recordVerdicts = ['clean', 'interrupted', 'parked'] as const;

/** Finding severities, most severe first. */
export const severities = ['Critical', 'Major', 'Minor'] as const;

/** A challenger's verdict on a Critical or Major finding. */
type ChallengerVerdict =
  'downgrade' | 'refuted' | 'requirement-conflict' | 'stands';

/**
 * What can happen to a finding by the end of the audit, in the order the PR
 * comment tallies them.
 */
export const findingOutcomes = [
  'fixed',
  'refuted',
  'disputed',
  'recorded',
  'polish',
  'open',
  'protected',
] as const;

type FindingOutcome = (typeof findingOutcomes)[number];

/** The rows a capture file holds (`.claude/hooks/prompt-capture.sh`). */
export const captureKinds = ['answer', 'message', 'prompt'] as const;

const auditRoutes = ['default', 'light', 'specialist'] as const;

/**
 * How much of the branch a run reviews: all of it, only the changes since an
 * earlier record's head, or those changes proven prose only.
 */
const auditTiers = ['full', 'delta', 'prose'] as const;

/** A finding a record carries forward for the next run to re-check. */
const recordFindingSchema = z.strictObject({
  file: z.string(),
  line: z.number().int().optional(),
  severity: z.literal(severities),
  summary: z.string(),
});

export type RecordFinding = z.infer<typeof recordFindingSchema>;

/** The routes a record carries: `none` when the audit stopped before routing. */
const recordRoutes = [...auditRoutes, 'none'] as const;

export type CaptureKind = (typeof captureKinds)[number];

export type Finding = {
  category: string;
  challenger?: ChallengerVerdict;
  /** The challenger's verdict line, as it wrote it. */
  challengerText?: string;
  /** The required repair approach: a dispute's quoted requirement or a judge's redirect. */
  direction?: string;
  /**
   * Set when an abandoned fix reset away the failing test that proved this
   * finding, holding the ids that fix targeted. While set, no clean verdict.
   */
  discardedTestTargets?: string[];
  failureScenario: string;
  file: string;
  id: string;
  /** A diverted security finding: its detail stays in the local record. */
  isSecurity: boolean;
  line?: number;
  /** What each step said about it, oldest first; the judge reads them. */
  notes: string[];
  outcome: FindingOutcome;
  /** What a requirement would have to say to settle it, when none does. */
  question?: string;
  /** HEAD when it was raised: the commit `line` counts in. */
  raisedAt?: string;
  /** Who refuted it and why, set with a `refuted` or `disputed` outcome. */
  refutation?: {by: 'Challenger' | 'Judge' | 'Requirements'; reason: string};
  severity: Severity;
  /** The step that raised it: a review, the PR review, CI. */
  source: string;
  summary: string;
};

/** One leftover the audit recorded and did not fix, for `/gaia-residue`. */
export type Leftover = LeftoverEntry;

/** One supervised model call, as the comment's cost table reads it. */
export type ModelCallRecord = {
  /** The CLI's own figure, kept beside the ledger-priced one. */
  cliCostUsd: number;
  exitCode: number;
  kind: string;
  /** The step's display name in the comment's cost table. */
  label: string;
  model: string;
  sessionId: string;
  /** When the call started, in epoch milliseconds; the cost table nets overlapping calls with it. */
  startedAtMs?: number;
  step: string;
  /** Token buckets per model, in the usage ledger's spelling. */
  usageByModel: Record<string, TokenBuckets>;
  wallSeconds: number;
};

export type RecordVerdict = (typeof recordVerdicts)[number];

/** One timed run of a stage that makes no model call, for the cost table. */
export type StageTiming = {endMs: number; name: string; startMs: number};

export const requirementSchema = z.object({
  id: z.string(),
  source: z.string(),
  text: z.string(),
});

export type RecordRoute = (typeof recordRoutes)[number];

export type Requirement = z.infer<typeof requirementSchema>;

export type Severity = (typeof severities)[number];

export type TokenBuckets = {
  cache_read: number;
  cache_write_1h: number;
  cache_write_5m: number;
  fresh_input: number;
  output: number;
};

/**
 * The verdict record, one per audited head. Its fields are snake_case for a
 * jq reader.
 */
export const auditRecordSchema = z.strictObject({
  /** The findings a person accepted as by design, when that cleared the head. */
  accepted: z.array(z.object({id: z.string(), reason: z.string()})).optional(),
  /** The head a delta or prose run reviewed changes since. */
  ancestor: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
  audit_folder: z.string(),
  base: z.string(),
  /** The run's model cost in USD, as the summary comment prices it. */
  cost_usd: z.number().nonnegative().optional(),
  /** The bundle that wrote the record; the merge gate requires the main checkout's. */
  driver: z.string(),
  /** The non-security findings still standing, for the next run to re-check. */
  findings: z.array(recordFindingSchema).optional(),
  /** `reviewed` is false because a fix commit after the last review went unread. */
  fix_unreviewed: z.boolean().optional(),
  head: z.string().regex(/^[0-9a-f]{40}$/),
  pr: z.number().int().positive(),
  /** A PR review ran on this head or on an ancestor record this run built on. */
  pr_reviewed: z.boolean().optional(),
  reason: z.string(),
  /**
   * A review of this head finished, a prose run that built on one passed, or
   * the flow ran every stage after fix commits its last review never read;
   * `reviewed_head` then names the head that review read. The next run audits
   * in full from a record without it.
   */
  reviewed: z.boolean().optional(),
  /**
   * The head the last review read, when fix commits after it went unread: the
   * next run's delta starts here, so it reads them.
   */
  reviewed_head: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
  route: z.literal(recordRoutes),
  route_reason: z.string(),
  schema: z.literal(1),
  /** The run left an unfixed security finding: the next run audits in full. */
  security_park: z.boolean().optional(),
  tier: z.literal(auditTiers).optional(),
  verdict: z.literal(recordVerdicts),
  written_at: z.iso.datetime(),
});

export type AuditRecord = z.infer<typeof auditRecordSchema>;

/** The directory of records, which Claude's tools cannot write. */
export const recordDirectory = (mainRoot: string): string =>
  path.join(mainRoot, '.gaia/local/protected/audit');

/** Appends one row to the audit folder's `events.jsonl`. */
export const appendEvent = (
  effects: Effects,
  auditFolder: string,
  event: Record<string, unknown> & {kind: string}
): void => {
  const row = {time: effects.now().toISOString(), ...event};

  effects.appendFile(
    path.join(auditFolder, 'events.jsonl'),
    `${JSON.stringify(row)}\n`
  );
};

/** What a flow records as it goes; a park or an error keeps what it had. */
export type AuditState = {
  /** A person's accepts that cleared this head's park, when they did. */
  accepted: Acceptance[];
  ciPreexisting: string[];
  findings: Finding[];
  fixes: FixRecord[];
  /** The branch changes what records an accept, so no accept counts for it. */
  isAcceptUnavailable?: boolean;
  /** The requirement distiller failed twice, so the audit judged nothing. */
  isDistillationFailed?: boolean;
  /**
   * The flow reached its end, so a park from here cut no stage short and a
   * person's accepts may clear the head with nothing run again.
   */
  isEveryStageRun: boolean;
  /** A fix committed after the last finished review, so none read that commit. */
  isFixUnreviewed?: boolean;
  /** Whether the pre-audit head's CI was waited out before the first push. */
  isPreAuditCiSettled: boolean;
  /** A PR review ran in this run. */
  isPrReviewed?: boolean;
  /** This head's changes have been reviewed; see the record's `reviewed`. */
  isReviewed?: boolean;
  /**
   * No person is at the session: the autonomy switch is on, or the session
   * is not the terminal CLI. A park then comments on the PR.
   */
  isUnattended: boolean;
  leftovers: Leftover[];
  oracles: string;
  requirements: Requirement[];
  /** The head the last finished review read. */
  reviewedHead?: string;
  route: RecordRoute;
  routeReason: string;
  rulings: string[];
  securityTests: SecurityTestRecord[];
  sources: BriefSources | undefined;
  /** Set by the default flow: whether the specialist audit is offered, and why. */
  specialistAuditSignal: SpecialistAuditSignal | undefined;
  /** The gate runs, CI waits and other stages that make no model call, timed. */
  stageTimings: StageTiming[];
  /** Notes on tests the audit could not write or keep, one line each. */
  tests: string[];
  /** The worthiness pass's tally, or why it could not run. */
  testValue: TestValueRecord | undefined;
  /** The tier the run planned before its first review; undefined is full. */
  tier: TierPlan | undefined;
};

/** One fix as the run recorded it, for the judge and the comment. */
export type FixRecord = {
  after: string;
  before: string;
  isCommitted: boolean;
  label: string;
  outcome: string;
  round: number;
};

/** One security test the audit wrote, and how it ended. */
export type SecurityTestRecord = {
  file: string;
  status: 'held-out' | 'passing' | 'passing-after-fix';
  title: string;
};

/** One model call as a step asks for it; the session adds the deadline. */
export type StepCall = (
  spec: Omit<CallSpec, 'deadlineSeconds'>
) => Promise<CallResult>;

export type TestValueRecord =
  | {
      checked: number;
      recorded: number;
      /** Tests the evaluator gave no verdict for; absent when there are none. */
      unjudged?: number;
    }
  | {failure: string};

export const emptyAuditState = (): AuditState => ({
  accepted: [],
  ciPreexisting: [],
  findings: [],
  fixes: [],
  isEveryStageRun: false,
  isPreAuditCiSettled: false,
  isUnattended: false,
  leftovers: [],
  oracles: '',
  requirements: [],
  route: 'none',
  routeReason: 'not routed',
  rulings: [],
  securityTests: [],
  sources: undefined,
  specialistAuditSignal: undefined,
  stageTimings: [],
  tests: [],
  testValue: undefined,
  tier: undefined,
});

/** Everything a flow step reads: one audit's facts, its calls and its state. */
export type FlowContext = {
  /** The PR body's approved wording, verbatim; absent or empty when none. */
  approvedFile?: string;
  auditFolder: string;
  /** The merge base every review range starts from. */
  base: string;
  /** Absolute path of `brief.md`, which every judging call reads. */
  briefFile: string;
  call: StepCall;
  effects: Effects;
  /** The brief lists at least one requirement or a ruling by a person. */
  hasRequirements: boolean;
  /** GAIA's own maintainer repo: maintainer checklists and gate steps apply. */
  isMaintainerRepo: boolean;
  /** Unattended with the autonomy switch on: protected paths are recorded, not fixed. */
  isUnattendedAutonomy: boolean;
  /**
   * The trusted copy of the audit's prompts, checklists and scripts, taken
   * from the merge base: every prompt read and machinery script run resolves
   * here, never in the audited tree.
   */
  machineryRoot: string;
  mainRoot: string;
  pr: number;
  /** The head when the audit started, for telling new CI failures apart. */
  preAuditHead: string;
  /** The audited worktree. */
  root: string;
  runFolder: string;
  /** Announces a stage that makes no model call; model calls announce their own. */
  stage?: (name: string) => void;
  state: AuditState;
};

/** Critical and Major findings are challenged and can reach the judge. */
export const isCriticalOrMajor = (finding: Finding): boolean =>
  finding.severity === 'Critical' || finding.severity === 'Major';

/** Appends one event to the audit's log through a flow context. */
export const logEvent = (
  context: Pick<FlowContext, 'auditFolder' | 'effects'>,
  event: Record<string, unknown> & {kind: string}
): void => {
  appendEvent(context.effects, context.auditFolder, event);
};

/**
 * Runs a stage that makes no model call and records its wall time, so the
 * cost table can show where the run's time went.
 */
export const timeStage = async <T>(
  context: Pick<FlowContext, 'auditFolder' | 'effects' | 'state'>,
  name: string,
  run: () => Promise<T> | T
): Promise<T> => {
  const startMs = context.effects.now().getTime();

  try {
    return await run();
  } finally {
    const endMs = context.effects.now().getTime();

    context.state.stageTimings.push({endMs, name, startMs});
    logEvent(context, {
      kind: 'stage-time',
      name,
      seconds: Math.round((endMs - startMs) / 1000),
    });
  }
};
