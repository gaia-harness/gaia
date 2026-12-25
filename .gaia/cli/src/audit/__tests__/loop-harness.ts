/** The scripted steps the full loop's test files drive it with. */
import type {FixOutcome} from '../fix.js';
import type {MinorRuling} from '../judge-minors.js';
import {runLoopFlow} from '../loop-flow.js';
import type {LoopSteps} from '../loop-flow.js';
import type {Finding, FlowContext} from '../state.js';
import {fakeEffects} from './fake-effects.js';
import {finding, flowContext, proveNothing} from './fix-world.js';
import {pairOf} from './pair-steps.js';
import {cleanWording} from './prose-steps.js';
import {passingSuite} from './suite-steps.js';

export type Harness = {context: FlowContext; log: string[]; steps: LoopSteps};

export type Script = {
  /** Finding ids their first fix leaves unfixed, and the outcome it gives them. */
  fixLeaves?: Record<string, Finding['outcome']>;
  /** The note a first fix that leaves a finding adds, by id; a `cannot_fix` note when absent. */
  fixNotes?: Record<string, string>;
  /** What the judge rules on an unfixed Minor, by finding id; no ruling when absent. */
  judgeMinors?: Record<string, MinorRuling['decision']>;
  prReview?: Partial<Finding>[];
  repairsFinalGate?: boolean;
  /** Findings each review raises, by step label. */
  reviews?: Record<string, Partial<Finding>[]>;
};

export const NOT_AUTHORED = 'old/b.ts';

export const isAuthoredFile = (entry: Finding): boolean =>
  entry.file !== NOT_AUTHORED;

export const harness = (script: Script): Harness => {
  const log: string[] = [];
  const context = flowContext(fakeEffects(), async () => {
    throw new Error('the loop never calls a model itself');
  });
  let commits = 0;
  const leftOnce = new Set<string>();

  const raise = (source: string, partials: readonly Partial<Finding>[]) => {
    const raised = partials.map((partial, index) =>
      finding({id: `${source}#${index + 1}`, source, ...partial})
    );

    context.state.findings.push(...raised);

    return raised;
  };

  const fixOutcome = (isCommitted: boolean): FixOutcome => {
    commits += isCommitted ? 1 : 0;

    return {
      after: `c${commits}`,
      before: `c${commits - 1}`,
      heldOut: [],
      isCommitted,
    };
  };

  const steps: LoopSteps = {
    authoredLines: () => isAuthoredFile,
    challengeFindings: async () => {},
    checkDirection: async () => {},
    judgeFinding: async () => ({
      approach: '',
      asked: 'refute',
      decision: 'refute',
      evidence: 'src/a.ts:3',
      reasoning: 'not reachable',
    }),
    judgeMinors: async (_context, findings) => {
      log.push(`judge minors ${findings.map((entry) => entry.id).join(',')}`);

      return findings.flatMap((entry) => {
        const decision = script.judgeMinors?.[entry.id];

        return decision === undefined ?
            []
          : [
              {
                approach: 'another way',
                decision,
                evidence: 'src/a.ts:3',
                finding: entry,
                reasoning: 'ruled.',
              },
            ];
      });
    },
    readProse: cleanWording,
    recordPreexisting: proveNothing,
    repairFinalGate: async () => {
      log.push('final gate');

      return fixOutcome(script.repairsFinalGate === true);
    },
    routeAudit: () => {
      throw new Error('the loop has no routes');
    },
    // eslint-disable-next-line max-params -- stubs `runFix`, whose options bag is its fourth parameter
    runFix: async (_context, label, findings, {beforeFixer} = {}) => {
      // This stub hands every finding to a fixer, so each has its direction checked.
      await beforeFixer?.(findings);
      log.push(`fix ${label} ${findings.map((entry) => entry.id).join(',')}`);

      for (const entry of findings) {
        const left = script.fixLeaves?.[entry.id];

        entry.outcome =
          left === undefined || leftOnce.has(entry.id) ? 'fixed' : left;
        leftOnce.add(entry.id);

        // The fixer's own decline is what makes a Minor the judge's to rule on.
        if (left !== undefined && entry.outcome === left) {
          entry.notes.push(script.fixNotes?.[entry.id] ?? 'cannot_fix: test');
        }
      }

      return fixOutcome(findings.length > 0);
    },
    runOracles: async () => '',
    runProseCheck: async () => {},
    runPrReview: async () => {
      log.push('pr review');

      return raise('pr-review', script.prReview ?? []);
    },
    runReview: async (_context, {step}) => {
      log.push(`review ${step}`);

      return raise(step, script.reviews?.[step] ?? []);
    },
    runReviewPair: async (...args) => pairOf(steps)(...args),
    runSuite: passingSuite,
    runWorthiness: async () => {},
    waitForCi: async () => ({kind: 'green'}),
  };

  return {context, log, steps};
};

export const MINOR = {severity: 'Minor'} as const;

export const MAJOR = {severity: 'Major'} as const;

export const byId = (context: FlowContext, id: string): Finding | undefined =>
  context.state.findings.find((entry) => entry.id === id);

export const stopOf = async (run: Harness): Promise<unknown> =>
  runLoopFlow(run.context, run.steps).then(
    () => undefined,
    (error: unknown) => error
  );
