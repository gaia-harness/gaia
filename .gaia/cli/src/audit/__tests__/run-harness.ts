/** A specialist-flow run whose steps log what they did and raise the findings a test scripts. */
import {expect} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {checkDirection} from '../direction-check.js';
import type {FixOutcome} from '../fix.js';
import type {FlowSteps} from '../flow-steps.js';
import type {JudgeRuling} from '../judge.js';
import {runFlow} from '../run.js';
import type {Finding, FlowContext} from '../state.js';
import {callResult, withPrompts} from './challenge-fixtures.js';
import type {FakeEffects} from './fake-effects.js';
import {fakeEffects, ok} from './fake-effects.js';
import {finding, flowContext, proveNothing} from './fix-world.js';
import {sideBySideSteps} from './side-by-side-steps.js';

export type Harness = {context: FlowContext; log: string[]; steps: FlowSteps};

/** The fixes a run made, as its log names them. */
export const fixesOf = (log: readonly string[]): string[] =>
  log.filter((line) => line.startsWith('fix '));

export type ScriptedCi =
  {findings: Partial<Finding>[]; kind: 'new-failures'} | {kind: 'green'};

type Script = {
  ci?: ScriptedCi[];
  /** What the direction check's model answers; unanswered, every direction passes. */
  directionCheck?: Record<string, boolean | string>;
  /** A fix of the round-1 findings that commits nothing. */
  fixCommitsNothing?: boolean;
  /** Findings each fix holds out for the judge, by fix label. */
  heldOut?: Record<string, Partial<Finding>[]>;
  /** What the judge rules, by finding id; refute when absent. */
  judge?: Record<string, Partial<JudgeRuling>>;
  prReview?: Partial<Finding>[];
  /** Whether the final gate needed a repair commit. */
  repairsFinalGate?: boolean;
  /** Findings each review raises, by step label. */
  reviews?: Record<string, Partial<Finding>[]>;
  route?: 'light' | 'specialist';
};

export const raise = (
  context: FlowContext,
  source: string,
  partials: readonly Partial<Finding>[]
): Finding[] => {
  const raised = partials.map((partial, index) =>
    finding({id: `${source}#${index + 1}`, source, ...partial})
  );

  context.state.findings.push(...raised);

  return raised;
};

export const harness = (script: Script): Harness => {
  const log: string[] = [];
  const context = flowContext(withPrompts(fakeEffects()), async () => {
    if (script.directionCheck === undefined) {
      throw new Error('the bound never calls a model itself');
    }

    return callResult({structured: script.directionCheck});
  });
  const ci = [...(script.ci ?? [])];
  let commits = 0;

  const fixOutcome = (label: string, isCommitted: boolean): FixOutcome => {
    commits += isCommitted ? 1 : 0;

    return {
      after: `c${commits}`,
      before: `c${commits - 1}`,
      heldOut: raise(context, `${label}-held`, script.heldOut?.[label] ?? []),
      isCommitted,
    };
  };

  const steps: FlowSteps = {
    ...sideBySideSteps(() => steps),
    challengeFindings: async (_context, findings) => {
      log.push(`challenge ${findings.map((entry) => entry.id).join(',')}`);
    },
    checkDirection: async (...check) =>
      script.directionCheck === undefined ?
        undefined
      : checkDirection(...check),
    judgeFinding: async (_context, judged) => {
      log.push(`judge ${judged.id}`);

      return {
        approach: 'another way',
        asked: 'refute',
        decision: 'refute',
        evidence: 'src/a.ts:3',
        reasoning: 'not reachable',
        ...script.judge?.[judged.id],
      };
    },
    recordPreexisting: proveNothing,
    repairFinalGate: async () => {
      log.push('final gate');

      return fixOutcome('final-gate', script.repairsFinalGate === true);
    },
    routeAudit: () => ({reason: 'test', route: script.route ?? 'specialist'}),
    runFix: async (...[, label, findings, {beforeFixer} = {}]) => {
      // This stub hands every finding to a fixer, so each has its direction checked.
      await beforeFixer?.(findings);
      log.push(`fix ${label}`);

      for (const entry of findings) entry.outcome = 'fixed';

      const isCommitted =
        findings.length > 0 &&
        !(label === 'review' && script.fixCommitsNothing === true);

      return fixOutcome(label, isCommitted);
    },
    runOracles: async () => {
      log.push('oracles');

      return '';
    },
    runProseCheck: async () => {},
    runPrReview: async () => {
      log.push('pr review');

      return raise(context, 'pr-review', script.prReview ?? []);
    },
    runReview: async (_context, {step}, range) => {
      log.push(`review ${step} ${range}`);

      return raise(context, step, script.reviews?.[step] ?? []);
    },
    runWorthiness: async (_context, {isAfterLaterFix = false} = {}) => {
      log.push(isAfterLaterFix ? 'worthiness after ci' : 'worthiness');
    },
    waitForCi: async () => {
      log.push('ci');

      const next = ci.shift() ?? {kind: 'green'};

      return next.kind === 'green' ?
          next
        : {findings: raise(context, 'ci', next.findings), kind: next.kind};
    },
  };

  return {context, log, steps};
};

/** Makes `effects` answer every read of HEAD with `head`'s commit. */
export const answerHead = (effects: FakeEffects, head: () => string): void => {
  const {run} = effects;

  effects.run = (command, args, options) =>
    args.join(' ').endsWith(' rev-parse HEAD') ?
      ok(`${head()}\n`)
    : run(command, args, options);
};

/** What the flow threw; undefined when it ran to its end. */
export const stopOf = async ({context, steps}: Harness): Promise<unknown> =>
  runFlow(context, steps).then(
    () => undefined,
    (error: unknown) => error
  );

export const byId = (context: FlowContext, id: string): Finding | undefined =>
  context.state.findings.find((entry) => entry.id === id);

export const parksWith = async (
  run: Harness,
  reason: RegExp | string
): Promise<void> => {
  const stopped = await stopOf(run);

  expect(stopped).toBeInstanceOf(AuditStop);
  expect(stopped).toMatchObject({verdict: 'parked'});
  expect((stopped as AuditStop).message).toMatch(reason);
};

export const MAJOR = {severity: 'Major'} as const;

export const MINOR = {severity: 'Minor'} as const;

/** A Major standing after each of the bound's reviews, so the judge rules on the last. */
export const atCap = {
  'fix-review-1': [MAJOR],
  'fix-review-2': [MAJOR],
  review: [MAJOR],
};
