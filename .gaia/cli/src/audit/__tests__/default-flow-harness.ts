/**
 * A default-flow run whose steps log what they did; the challenger applies
 * `Script.challenge` to every finding it is given.
 */
import {applyChallengerReply} from '../challenge.js';
import type {CiResult} from '../ci.js';
import {requireCitation} from '../citation.js';
import type {DefaultFlowSteps} from '../default-flow.js';
import type {Finding, FlowContext} from '../state.js';
import {withPrompts} from './challenge-fixtures.js';
import {fail, fakeEffects, ok} from './fake-effects.js';
import {finding, flowContext, proveNothing} from './fix-world.js';

export type Script = {
  /** The challenger's reply to each finding it is given. */
  challenge?: string;
  ci?: CiResult[];
  isUnattended?: boolean;
  /** Whether the fix leaves the review's findings open. */
  leavesOpen?: boolean;
  /** The files the protected-path matcher confirms. */
  protectedPaths?: string[];
  review?: Partial<Finding>[];
  signal?: string[];
};

export const harness = (
  script: Script
): {context: FlowContext; log: string[]; steps: DefaultFlowSteps} => {
  const log: string[] = [];
  const context = flowContext(
    // The prompts let a test swap in the real challenger and judge.
    withPrompts(
      fakeEffects({
        // Only src/b.ts exists at HEAD, a regular file of 20 lines.
        onRun: (call) => {
          if (call.command !== 'git') return undefined;

          if (call.args.includes('rev-parse')) return ok('head-1\n');

          if (call.args.includes('ls-tree')) {
            return call.args.at(-1) === 'src/b.ts' ?
                ok('100644 blob abc\tsrc/b.ts\n')
              : ok('');
          }

          return (
            call.args.includes('cat-file') ?
              call.args.at(-1) === 'HEAD:src/b.ts' ?
                ok('line\n'.repeat(20))
              : fail('missing', 128)
            : undefined
          );
        },
      })
    ),
    async () => {
      throw new Error('the default flow never calls a model itself');
    },
    {isUnattendedAutonomy: script.isUnattended ?? false}
  );
  const ci = [...(script.ci ?? [])];
  const reasons = script.signal ?? [];
  const steps: DefaultFlowSteps = {
    challengeFindings: async (flowContext_, findings, options) => {
      log.push(`challenge ${findings.map((entry) => entry.id).join(',')}`);

      for (const entry of findings) {
        const reply = script.challenge ?? 'STANDS: no counter-evidence';

        applyChallengerReply(
          flowContext_,
          entry,
          options.isCitationRequired ?
            requireCitation(flowContext_, reply)
          : reply
        );
      }
    },
    checkDirection: async () => {},
    isProtectedPath: (_context, file) =>
      (script.protectedPaths ?? []).includes(file),
    recordPreexisting: proveNothing,
    repairFinalGate: async (_context, maximumRepairs) => {
      log.push(`final-gate repairs<=${maximumRepairs}`);

      return {after: 'c', before: 'c', heldOut: [], isCommitted: false};
    },
    runFix: async (_context, label, findings) => {
      log.push(`fix ${label} ${findings.map((entry) => entry.id).join(',')}`);

      for (const entry of findings) {
        if (!script.leavesOpen) entry.outcome = 'fixed';
      }

      return {after: 'c1', before: 'c0', heldOut: [], isCommitted: true};
    },
    runProseCheck: async (_context, since) => {
      log.push(`prose since ${since}`);
    },
    runReview: async (_context, {step}) => {
      log.push(`review ${step}`);

      const raised = (script.review ?? []).map((partial, index) =>
        finding({id: `${step}#${index + 1}`, source: step, ...partial})
      );

      context.state.findings.push(...raised);

      return raised;
    },
    runSpecialistFlow: async (flowContext_, steps_) => {
      const routed = steps_?.routeAudit(flowContext_);

      log.push(`specialist ${routed?.route}: ${routed?.reason}`);
    },
    runWorthiness: async (_context, {isAfterLaterFix = false} = {}) => {
      log.push(isAfterLaterFix ? 'worthiness after ci' : 'worthiness');
    },
    // A reduced signal.ts: a non-security Critical or Major not fixed,
    // refuted or settled by the brief's precedence fires the offer, so a
    // refute or downgrade can lower it.
    specialistAuditSignal: (_context, findings) => {
      const unresolved = findings.filter(
        (entry) =>
          !entry.isSecurity &&
          (entry.severity === 'Critical' || entry.severity === 'Major') &&
          entry.outcome !== 'fixed' &&
          entry.outcome !== 'refuted' &&
          entry.isPrecedenceSettled !== true
      );
      const allReasons = [
        ...reasons,
        ...unresolved.map(
          (entry) =>
            `the review left a ${entry.severity} unfixed (${entry.outcome}): ${entry.id}`
        ),
      ];

      return {
        findingCounts: {critical: 0, major: unresolved.length, security: 0},
        firedPaths: [],
        isFired: allReasons.length > 0,
        reasons: allReasons,
      };
    },
    waitForCi: async () => {
      log.push('ci');

      return ci.shift() ?? {kind: 'green'};
    },
  };

  return {context, log, steps};
};

export const protectedMajor = ({
  isSecurity = false,
  ...script
}: Script & {isSecurity?: boolean}): ReturnType<typeof harness> =>
  harness({
    leavesOpen: true,
    protectedPaths: ['.claude/hooks/x.sh'],
    review: [{file: '.claude/hooks/x.sh', isSecurity, severity: 'Major'}],
    ...script,
  });
