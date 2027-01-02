import {z} from 'zod';
/**
 * The audit's value sets, its findings and model-call records, and the event
 * log; the verdict record's schema is `record.ts`.
 */
import path from 'node:path';
import type {LeftoverEntry} from '../residue/leftovers.js';
import type {Acceptance} from './accept.js';
import type {BriefSources} from './brief.js';
import type {CiResult} from './ci.js';
import type {Effects} from './effects.js';
import type {DroppedFix} from './fix-patch.js';
import type {Deferral} from './minor-rubric.js';
import type {Beside, CallResult, CallSpec} from './model.js';
import type {NoteFinding} from './note-finding.js';
import type {PreexistingProof} from './preexisting-check.js';
import type {ProseBudget} from './prose-check.js';
import type {ReasonTag} from './reason-tags.js';
import type {RecordFinding} from './record.js';
import type {SpecialistAuditSignal} from './signal.js';
import type {SuiteState} from './suite.js';
import type {TierPlan} from './tier.js';
import type {WordingState} from './wording-beside.js';
import type {JudgedTest, RouteElement, UnreadTest} from './worthiness-route.js';

/** The verdicts a record carries; only `clean` is a passing verdict. */
export const recordVerdicts = ['clean', 'interrupted', 'parked'] as const;

/** The `file` of a finding about the PR body: recorded, never fixed, since the fixer never edits the body. */
export const PR_BODY_FILE = 'PR body';

/** The source every prose finding carries. */
export const PROSE_SOURCE = 'prose-check';

/** The source of the finding a failing full test suite raises: only a passing suite settles it. */
export const SUITE_SOURCE = 'test-suite';

/** The source of a weak test the test judge found, which a fix round takes (`weak-tests.ts`). */
export const TEST_VALUE_SOURCE = 'test-value';

/** The source of the finding a story file raises when the merge gate cannot read its tests. */
export const UNREAD_TEST_SOURCE = 'unread-test';

/**
 * Whether only a script's own result settles `finding`: no reviewer, judge or
 * person can, so none is asked, and it is never offered for an accept.
 */
export const isSettledByCheck = ({source}: Pick<Finding, 'source'>): boolean =>
  source === SUITE_SOURCE || source === UNREAD_TEST_SOURCE;

/** Whether `finding` is a weak test. */
export const isWeakTest = ({source}: Pick<Finding, 'source'>): boolean =>
  source === TEST_VALUE_SOURCE;

/** Finding severities, most severe first. */
export const severities = ['Critical', 'Major', 'Minor'] as const;

/** How much of the pull request a run audits; `tier.ts` plans it. */
export const tiers = ['delta', 'full', 'prose', 'settled'] as const;

/**
 * A challenger's verdict on a Critical or Major finding, or `not-challenged`
 * when its call failed twice and gave none.
 */
type ChallengerVerdict =
  | 'downgrade'
  | 'not-challenged'
  | 'refuted'
  | 'requirement-conflict'
  | 'stands';

/** What can happen to a finding by the end of the audit. */
export const findingOutcomes = [
  'fixed',
  'refuted',
  'disputed',
  'recorded',
  'polish',
  'open',
  'protected',
  'scope-exceeded',
  'deferred',
] as const;

type FindingOutcome = (typeof findingOutcomes)[number];

/** The rows a capture file holds (`.claude/hooks/prompt-capture.sh`). */
export const captureKinds = ['answer', 'message', 'prompt'] as const;

const auditRoutes = ['default', 'light', 'specialist'] as const;

/** The routes a record carries: `none` when the audit stopped before routing. */
export const recordRoutes = [...auditRoutes, 'none'] as const;

export type CaptureKind = (typeof captureKinds)[number];

export type Finding = {
  /** Why a fix round takes it whatever its line says (`requirement-admit.ts`, `fix-breaks.ts`, `weak-tests.ts`). */
  admittedAs?: 'fix-break' | 'requirement' | 'weak-test';
  category: string;
  challenger?: ChallengerVerdict;
  /** The challenger's verdict line, as it wrote it. */
  challengerText?: string;
  /** Why a carried `deferred` finding was left for later work, and who decided. */
  deferral?: Deferral;
  /** The required repair approach: a dispute's quoted requirement or a judge's redirect. */
  direction?: string;
  /**
   * Set when an abandoned fix reset away the failing test that proved this
   * finding, holding the ids that fix targeted. While set, no clean verdict.
   */
  discardedTestTargets?: string[];
  /**
   * When set, the summary of the accepted finding that settled this one, which
   * differs from its own.
   */
  echoedAccept?: string;
  failureScenario: string;
  file: string;
  /** The run's last pushed fix commit when a fix marked it `fixed`; for a repair an earlier fix made, the last one before the marking fix's own. */
  fixCommit?: string;
  /** The other files its reviewer says the fix has to change (`fix-files.ts`). */
  fixFiles?: string[];
  id: string;
  /** A fixer said the code already held the repair, and a second model confirmed it (`settleDispute`): it is `fixed` with no `fixCommit`. */
  isAlreadyRepaired?: true;
  /**
   * Whether it reads as on lines the pull request wrote, set on the carried
   * findings a flow settles.
   */
  isAuthored?: boolean;
  /** Carried from an earlier run whose challenger ruled on it. */
  isCarriedChallenged?: boolean;
  /**
   * This run took it straight from an earlier run's record, so the run table
   * does not count it as raised. One that came in only because a review of this
   * run reported it again under its id is not marked, and counts.
   */
  isCarriedIn?: boolean;
  /** A challenger ruled on it this run; a `challenger` the driver set is no ruling. */
  isChallenged?: boolean;
  /** Its unchecked direction came from a conflict ruling, so the direction check's own park that offers it for an accept is a conflict park. */
  isConflictDirection?: boolean;
  /** Set with a judge's `direction`, until `checkDirection` has read it. */
  isDirectionUnchecked?: boolean;
  /**
   * The reviewer's own security flag. `isSecurity` is this flag or the cover of
   * this run's security set, by file or by words (`run-security.ts`), which a
   * later finding or ruling can change.
   */
  isFlaggedSecurity?: boolean;
  /** The review of an audit's fix says that fix wrote the faulty thing and broke nothing with it. */
  isFromFix?: boolean;
  /** Set when the judge directed a different repair of it. */
  isJudgeDirected?: boolean;
  /** Set when the judge redirected a requirement conflict's repair by the brief's quoted precedence. */
  isJudgeRedirected?: boolean;
  /** Set when the judge refuted a requirement conflict by the brief's quoted precedence. */
  isPrecedenceSettled?: boolean;
  /** Its `question` came from an earlier run's record, not from this run. */
  isQuestionCarried?: boolean;
  /** The review calls it both rare and harmless. */
  isRareAndHarmless?: boolean;
  /** A check of the brief did not confirm the requirement it claimed (a failed call included), so a later raise cannot give it one back. */
  isRequirementRejected?: boolean;
  /** True while a check of `requirement` has not answered, as when a rate limit stopped it; false once one has. */
  isRequirementUnchecked?: boolean;
  /** A diverted security finding: its detail stays in the local record. */
  isSecurity: boolean;
  /** Only another finding's words mark it security, not its own flag or its file; set with the mark. */
  isSecurityByWords?: boolean;
  /** A review, a re-report or an earlier run's record says it repeats another finding's defect in unchanged code. */
  isSibling?: boolean;
  /** Set when a tracked-file listing fails, on every finding present then and every one `addFindings` adds in that call, so its file may not match the one another spelling names. */
  isUnlisted?: boolean;
  line?: number;
  /** What each step said about it, oldest first; the judge reads them. */
  notes: string[];
  outcome: FindingOutcome;
  /** The proof that the merge base already has it, when the run recorded it for that instead of parking. */
  preexisting?: PreexistingProof;
  /** The question left open about it. */
  question?: string;
  /** HEAD when it was raised: the commit `line` counts in. */
  raisedAt?: string;
  /** Why a review recorded it, as its row's reason tag. */
  recordedTag?: ReasonTag;
  /** Who refuted it and why, set with a `refuted` or `disputed` outcome. */
  refutation?: {by: 'Challenger' | 'Judge' | 'Requirements'; reason: string};
  /** The stated requirement it breaks, in the brief's own words (`requirement-claim.ts`). */
  requirement?: Pick<Requirement, 'id' | 'text'>;
  severity: Severity;
  /** The step that raised it: a review, the PR review, CI. */
  source: string;
  summary: string;
  /** The full name of the test, on a weak test's finding. */
  testName?: string;
  /** The tracked file `file` names, when one matches (`trackedPath`). */
  trackedFile?: string;
  /**
   * The note its review's two answers give, kept while only a security mark
   * stops it being recorded. Only a break of the audit's own fix is recorded by
   * it once the mark goes (`settleBreak`).
   */
  unnoticedNote?: string;
  /** The `unsettled` line a carried finding's record kept. */
  unsettled?: string;
  /**
   * The weak test a fix review listed as still weak when it raised this finding,
   * with that test's scenario from before (`weak-test-report.ts`).
   */
  weakTestBehind?: {failureScenario: string; id: string};
  /** What the review of an audit's fix says: whether this worked before that fix. */
  workedBefore?: boolean;
};

/** One leftover the audit recorded and did not fix, for `/gaia-residue`. */
export type Leftover = LeftoverEntry;

/** One supervised model call: priced into the run's cost and logged as a `model-call` event. */
export type ModelCallRecord = {
  /** The call's share of the CLI's own figure, kept beside the ledger-priced one; 0 when it gave none. */
  cliCostUsd: number;
  exitCode: number;
  kind: string;
  /** The call's label, as its `model-call` event logs it. */
  label: string;
  model: string;
  sessionId: string;
  step: string;
  /**
   * The id the driver started a new call under, set only when the output gave
   * none. It is apart from `sessionId`, which is resumed, because such a call
   * may have no conversation to resume.
   */
  unreportedSessionId?: string;
  /** Token buckets per model, in the usage ledger's spelling. */
  usageByModel: Record<string, TokenBuckets>;
  wallSeconds: number;
};

export type RecordVerdict = (typeof recordVerdicts)[number];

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
  /** What an audit's own fix broke and an earlier run left unrepaired (`carryFixBreaks`). */
  carriedBreaks?: readonly RecordFinding[];
  /** The GitHub Actions runs the CI wait cancelled and has not started again. */
  ciLeftCancelled?: string[];
  /** The required checks that fail for a reason the pull request did not cause, each with it. */
  ciNotOurs: string[];
  /** What CI said on the commit it was last read on. */
  ciRead?: {head: string; result: CiResult | {kind: 'not-ours'}};
  /** Whether the run converted the pull request to draft; unset before its first push. */
  draft?: 'converted' | 'unchanged';
  /** The fixes the run dropped, each saved as a local patch. */
  droppedFixes?: readonly DroppedFix[];
  /**
   * The leftovers no finding raised that an earlier run's record holds, kept
   * apart from this run's own and joined to them when the run publishes
   * (`reportedLeftovers`).
   */
  earlierLeftovers?: readonly Leftover[];
  /** Every accept recorded on this pull request, on any head; absent when none can count. */
  everyAccept?: Acceptance[];
  findings: Finding[];
  /**
   * The route made before the run's first model call, for the first review's
   * test judge, and for the first fix round's weak tests when no judge ran
   * before it.
   */
  firstRoute?: readonly RouteElement[];
  fixes: FixRecord[];
  /** This run's PR review finished, whether or not its head could be read. */
  hasPrReviewRun?: boolean;
  /** Some fix of this run declared security behaviors or ran a test writer. */
  hasSecurityWork?: boolean;
  /**
   * The accepts recorded on this head alone, the only ones that settle a
   * requirement conflict (`settlingAccepts`): an accept on an earlier head
   * binds the judging but does not clear a conflict the new code raises
   * again. Absent when none can count.
   */
  headAccepts?: Acceptance[];
  /** The branch changes what records an accept, so no accept counts for it (`withheldAccepts`). */
  isAcceptUnavailable?: boolean;
  /** Whether what CI found on the reviewed head was collected for a fix (`collectCi`). */
  isCiCollected: boolean;
  /**
   * A requirement conflict parked the run from a challenge step, or on the
   * direction of its ruling's redirect, so its stopping list holds only the conflicts.
   */
  isConflictPark?: boolean;
  /**
   * The run cut no stage short but at most the CI wait, or one that a wording
   * check of the whole branch never runs, so a person's accepts
   * may clear the head with nothing run again. Set at the flow's end
   * (`settleLeftovers`), by a park on leftovers or false wording
   * (`parkOnLeftovers`, `parkOnFalseWording`), which can come before that wait,
   * and by two parks of the default audit: on what its own fix broke, once no
   * review of a fix is left (`parkOnSpentReviews`), and on another standing
   * finding beside a red check (`parkBeforeCiFix`). The specialist audit's
   * parks on what its fix broke, in `ciPath`, set it too.
   * Unset when HEAD moved during the run (`withMovedHead`), and by a park while
   * Playwright is still owed (`runKeepingPlaywrightOwed`).
   */
  isEveryStageRun: boolean;
  /**
   * The run parked on a question only a person answers, other than a
   * requirement conflict (`isConflictPark`): a judge's, or one on approved
   * wording.
   */
  isQuestionPark?: boolean;
  /**
   * The autonomy switch is on, the session is not the terminal CLI, or a plain
   * shell started the run. No session is then counted on to ask a person, so
   * the pull request carries the next steps.
   */
  isUnattended: boolean;

  /** See `FlowContext`. */
  isUnattendedAutonomy: boolean;
  /** The tests in scope, as the run last routed them. */
  judgedTests?: readonly JudgedTest[];
  leftovers: Leftover[];
  /** The rare and harmless findings, kept apart from `findings` so that only the summary reads them. */
  noteFindings?: readonly NoteFinding[];
  /** What the advisory oracles found, once they ran: surfaced high or critical advisories, and the oracles with no result. */
  oracles?: {advisories: number; unfinished: readonly string[]};
  /** The commit whose full test suite an earlier run left owed, when this run started. */
  owedSuiteCommit?: string;
  /**
   * The finding ids an accepted park's record holds or its sibling and stale
   * reference summaries name, and every head's accepts hold, on its rerun: a new
   * finding takes none of them, and no fix review is told one, so none can raise
   * a carried finding in place.
   */
  parkedIds?: readonly string[];
  /** The head this run's PR review read, set once it finished; unset when HEAD moved during the run (`withMovedHead`). */
  prReviewedHead?: string;
  requirements: Requirement[];
  /**
   * The head the run's first review read, set once it finished, unless a
   * call beside it changed the tree (in the prose tier, once the prose
   * check that stands in for it passed): a later run may review only what
   * changed since. A follow-up check keeps the clean run's. A default run that
   * escalates unsets it until the specialist review finishes, and a HEAD that
   * moved during the run unsets it at the end (`withMovedHead`).
   */
  reviewedHead?: string;
  route: RecordRoute;
  /** Why the last route of the changed tests failed and what to do; absent when it answered. */
  routeFailure?: string;
  routeReason: string;
  securityTests: SecurityTestRecord[];
  /**
   * The test-value rows the run started with, kept after publishing folds them
   * into `leftovers`, so the summary can label them as carried.
   */
  seededTestRows?: readonly Leftover[];
  /** The head the specialist-audit signal read; set with the signal. */
  signalHead?: string;
  sources: BriefSources | undefined;
  /** Set by the default flow: whether the specialist audit is offered, and why. */
  specialistAuditSignal: SpecialistAuditSignal | undefined;
  /**
   * The unreadable story files the fix in progress reports fixed, which its
   * gate checks even when the fix left them unchanged.
   */
  storiesClaimedFixed?: readonly string[];
  /** The last head this run's full test suite passed on. */
  suitePassedHead?: string;
  /** Notes on tests the audit could not write or keep, one line each. */
  tests: string[];
  /** The worthiness pass's tally, or why it could not run. */
  testValue: TestValueRecord | undefined;
  /**
   * The planned tier, set before the first review, and on a rerun after an
   * accepted park only when the wording check is still owed; absent runs in full.
   */
  tier?: TierPlan;
  /** The changed story files whose tests the last route could not read. */
  unreadTests?: readonly UnreadTest[];
  /**
   * Every accept recorded on this pull request when none can count: they
   * settle nothing, but a security one's words still stay out of the summary.
   */
  withheldAccepts?: Acceptance[];
  /**
   * Set on the rerun after an accepted park: how many unaccepted findings that
   * park withheld as security, which this run holds only as a count, less one
   * for each distinct problem the park recorded for them that this run raised
   * again and so counts as its own.
   */
  withheldDeferred?: number;
  /**
   * The file and stated problem (`problemKey`) of each finding
   * `withheldDeferred` counts, as far as the park recorded them. They name
   * security findings, so they go only into the local security record.
   */
  withheldProblems?: readonly string[];
};

/** One fix as the run recorded it, for the judge and the summary. */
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
      /** Tests whose only verdict is out of date; absent when there are none. */
      notJudgedAgain?: number;
      recorded: number;
      /** Tests recorded as not judged: the evaluator gave no verdict, or none has read them since they last changed; absent when there are none. */
      unjudged?: number;
    }
  | {failure: string};

export const emptyAuditState = (): AuditState => ({
  accepted: [],
  ciNotOurs: [],
  findings: [],
  fixes: [],
  isCiCollected: false,
  isEveryStageRun: false,
  isUnattended: false,
  isUnattendedAutonomy: false,
  leftovers: [],
  requirements: [],
  route: 'none',
  routeReason: 'not routed',
  securityTests: [],
  sources: undefined,
  specialistAuditSignal: undefined,
  tests: [],
  testValue: undefined,
});

/** Everything a flow step reads: one audit's facts, its calls and its state. */
export type FlowContext = {
  /** The PR body's approved wording, verbatim; absent or empty when none. */
  approvedFile?: string;
  auditFolder: string;
  /** The merge base every review range starts from. */
  base: string;
  /** Set in the copy a reading call gets, for what runs beside it. */
  beside?: Beside;
  /** The audited branch. */
  branch: string;
  /** Absolute path of `brief.md`, which every judging call reads. */
  briefFile: string;
  call: StepCall;
  /** The whole PR description, which the first review reads (`description-review.ts`); absent when empty. */
  descriptionFile?: string;
  /** The design choices the PR body states, verbatim; absent or empty when none. */
  designChoicesFile?: string;
  effects: Effects;
  /** The brief lists at least one requirement or a ruling by a person. */
  hasRequirements: boolean;
  /** GAIA's own maintainer repo: maintainer checklists and gate steps apply. */
  isMaintainerRepo: boolean;
  /** See `unacceptedAuthored`: a Minor it holds for is fixed in the run. Absent fixes none. */
  isUnacceptedAuthored?: (finding: Finding) => boolean;
  /** A headless session with the autonomy switch on: protected paths are recorded, not fixed. */
  isUnattendedAutonomy: boolean;
  /** `--wording` was given; `isWordingChecked` decides. */
  isWordingAsked?: boolean;
  /**
   * The trusted copy of the audit's prompts, checklists and scripts, taken
   * from the merge base: every prompt read and machinery script run resolves
   * here, never in the audited tree.
   */
  machineryRoot: string;
  mainRoot: string;
  /** A prose fix's neighbours list, for the fixer to read; absent otherwise. */
  neighboursFile?: string;
  pr: number;
  /** The head when the audit started. */
  preAuditHead: string;
  /** The prose checks left to the loops sharing it; absent gives each its own. */
  proseBudget?: ProseBudget;
  /** The audited worktree. */
  root: string;
  runFolder: string;
  /** Announces a stage that makes no model call; model calls announce their own. */
  stage?: (name: string) => void;
  /** Notes a step's start for GAIA's mod; the returned function notes its end. */
  startStep?: (name: string) => () => void;
  state: AuditState;
  /**
   * Set in a flow that runs the full test suite beside its fix reviews. A fix's
   * gate then runs the suite only when the fix it checks tightens a weak test;
   * absent runs it before each commit. A suite left to CI (`left-to-ci.ts`)
   * runs in neither place.
   */
  suite?: SuiteState;
  /**
   * Brings the pull request's review threads up to date with the findings: call
   * it where a step has raised or settled some, never while a PR review runs,
   * whose guard watches the folder this writes in. It never throws.
   */
  syncThreads?: () => Promise<void>;
  /** The run's own temp root, removed when the run ends unless `--keep-temp` or a hook script still runs in it. */
  temporaryRoot: string;
  /** Set for the fix rounds whose fix reviews have a wording check beside them. */
  wording?: WordingState;
};

/** A route of the specialist audit: the specialist bound, or its light route. */
export const isSpecialistRoute = (route: RecordRoute): boolean =>
  route === 'light' || route === 'specialist';

export const isCriticalOrMajor = (
  finding: Pick<Finding, 'severity'>
): boolean => finding.severity === 'Critical' || finding.severity === 'Major';

/** Appends one event to the audit's log through a flow context. */
export const logEvent = (
  context: Pick<FlowContext, 'auditFolder' | 'effects'>,
  event: Record<string, unknown> & {kind: string}
): void => {
  appendEvent(context.effects, context.auditFolder, event);
};

/**
 * Runs a stage that makes no model call and logs its wall time as a
 * `stage-time` event, so the run's events show where its time went.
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

    logEvent(context, {
      kind: 'stage-time',
      name,
      seconds: Math.round((endMs - startMs) / 1000),
    });
  }
};
