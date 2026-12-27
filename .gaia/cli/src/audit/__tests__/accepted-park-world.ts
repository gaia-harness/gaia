/** The rerun after a cut-short park's accepts, over a scripted record and scripted steps. */
import type {Acceptance} from '../accept.js';
import {runStagesAfterAcceptedPark} from '../accepted-park-stages.js';
import type {FixOutcome} from '../fix.js';
import type {FlowSteps} from '../flow-steps.js';
import type {LoopSteps} from '../loop-flow.js';
import {unacceptedAuthored} from '../minor-rubric.js';
import type {AuditRecord, RecordFinding} from '../record.js';
import {problemKey} from '../security-record.js';
import type {Finding, FlowContext} from '../state.js';
import {RECORD} from './accept-heads-world.js';
import {fakeEffects, ok} from './fake-effects.js';
import {finding, flowContext, proveNothing} from './fix-world.js';
import {BASE} from './park-accept-world.js';
import {HEAD} from './publish-world.js';
import {SECURITY_RECORD} from './security-words-fixtures.js';

export const NO_FIX: FixOutcome = {
  after: 'h',
  before: 'h',
  heldOut: [],
  isCommitted: false,
};

export const STANDING: RecordFinding = {
  file: 'src/a.ts',
  id: 'review#2',
  line: 5,
  outcome: 'recorded',
  raised_at: HEAD,
  severity: 'Minor',
  summary: 'a recorded nit',
};

export const raisedAgain = (file = 'src/own.ts'): Finding =>
  finding({
    file,
    id: 'pr-review#1',
    line: 5,
    raisedAt: HEAD,
    severity: 'Minor',
    summary: STANDING.summary,
    trackedFile: file,
  });

const isEveryLineAuthored = (): boolean => true;

// The rerun over a park whose record holds `findings`. Lines in src/own.ts are
// the pull request's own; in the full loop, every line is.
export const rerun = async (
  findings: readonly RecordFinding[],
  {
    earlierAccepts = [],
    headAccepts,
    isCoverRecorded = true,
    isUnattendedAutonomy = false,
    leftovers = [],
    prReview = [],
    runStages = runStagesAfterAcceptedPark,
    securityRecord,
    withheld = securityRecord,
    withheldDeferred,
    ...overrides
  }: Partial<FlowSteps> & {
    earlierAccepts?: Acceptance[];
    headAccepts?: Acceptance[];
    /** Whether the park recorded which findings its count covers: `withheld`. */
    isCoverRecorded?: boolean;
    isUnattendedAutonomy?: boolean;
    leftovers?: NonNullable<AuditRecord['leftovers']>;
    prReview?: Finding[];
    runStages?: (context: FlowContext, steps: LoopSteps) => Promise<void>;
    securityRecord?: readonly Finding[];
    withheld?: readonly Finding[];
    withheldDeferred?: number;
  } = {}
): Promise<{context: FlowContext; fixed: string[]}> => {
  const effects = fakeEffects({onRun: () => ok('')});
  const context = flowContext(
    effects,
    async () => {
      throw new Error('no model call');
    },
    {isUnattendedAutonomy, pr: 12, preAuditHead: HEAD}
  );
  const fixed: string[] = [];

  if (headAccepts !== undefined) context.state.headAccepts = headAccepts;

  // As the run reads them: every head's accepts hold this head's.
  context.state.everyAccept = [...earlierAccepts, ...(headAccepts ?? [])];

  context.isUnacceptedAuthored = unacceptedAuthored(
    context,
    ({file}) => file === 'src/own.ts'
  );
  effects.files.set(
    RECORD,
    JSON.stringify({
      audit_folder: '/audit',
      base: BASE,
      driver: '/main/.gaia/cli/gaia',
      findings,
      head: HEAD,
      leftovers,
      pr: 12,
      reason: 'the judge parked review#1',
      route: 'specialist',
      route_reason: 'asked for',
      schema: 1,
      verdict: 'parked',
      withheld_deferred: withheldDeferred,
      written_at: '2026-12-09T00:00:00.000Z',
    })
  );

  if (securityRecord !== undefined) {
    effects.files.set(
      SECURITY_RECORD,
      JSON.stringify({
        findings: securityRecord,
        head: HEAD,
        pr: 12,
        schema: 1,
        withheldProblems:
          isCoverRecorded ?
            withheld?.map(problemKey).filter((key) => key !== undefined)
          : undefined,
      })
    );
  }

  const steps = {
    authoredLines: () => isEveryLineAuthored,
    challengeFindings: async () => {},
    recordPreexisting: proveNothing,
    repairFinalGate: async () => NO_FIX,
    runFix: async (_context, _label, targets) => {
      for (const target of targets) {
        fixed.push(target.id);
        target.outcome = 'fixed';
      }

      return NO_FIX;
    },
    runOracles: async () => '',
    runProseCheck: async () => undefined,
    runPrReview: async ({state}) => {
      state.findings.push(...prReview);
      state.hasPrReviewRun = true;

      return prReview;
    },
    runWorthiness: async () => {},
    waitForCi: async () => ({kind: 'green'}),
    ...overrides,
  } as Partial<LoopSteps> as LoopSteps;

  await runStages(context, steps).catch((error: unknown) => {
    context.state.routeReason = String(error);
  });

  return {context, fixed};
};

// The rerun of a park that left `prior`, whose PR review raises that defect
// again as `raise`.
export const raiseOver = async (
  prior: Partial<RecordFinding>,
  raise: Partial<Finding>,
  steps: Partial<FlowSteps> = {}
): ReturnType<typeof rerun> =>
  rerun([{...STANDING, file: 'src/own.ts', ...prior}], {
    ...steps,
    prReview: [{...raisedAgain(), ...raise}],
  });
