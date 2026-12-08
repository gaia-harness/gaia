import {describe, expect, test} from 'vitest';
import type {CiResult} from '../ci.js';
import type {DefaultFlowSteps} from '../default-flow.js';
import {runDefaultFlow} from '../default-flow.js';
import {AuditStop} from '../model.js';
import type {Finding, FlowContext} from '../state.js';
import {fakeEffects} from './fake-effects.js';
import {finding, flowContext} from './fix-world.js';

type Script = {
  ci?: CiResult[];
  isUnattended?: boolean;
  /** Whether the fix leaves the review's findings open. */
  leavesOpen?: boolean;
  review?: Partial<Finding>[];
  signal?: string[];
};

const harness = (
  script: Script
): {context: FlowContext; log: string[]; steps: DefaultFlowSteps} => {
  const log: string[] = [];
  const context = flowContext(
    fakeEffects(),
    async () => {
      throw new Error('the default flow never calls a model itself');
    },
    {isUnattendedAutonomy: script.isUnattended ?? false}
  );
  const ci = [...(script.ci ?? [])];
  const reasons = script.signal ?? [];
  const steps: DefaultFlowSteps = {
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
    runWorthiness: async () => {
      log.push('worthiness');
    },
    specialistAuditSignal: () => ({
      findingCounts: {critical: 0, major: 0, security: 0},
      firedPaths: [],
      isFired: reasons.length > 0,
      reasons,
    }),
    waitForCi: async () => {
      log.push('ci');

      return ci.shift() ?? {kind: 'green'};
    },
  };

  return {context, log, steps};
};

describe('runDefaultFlow', () => {
  test('one review, one fix, the final gate with one repair, worthiness and CI, then clean', async () => {
    const {context, log, steps} = harness({review: [{severity: 'Minor'}]});

    await runDefaultFlow(context, steps);

    expect(log).toEqual([
      'review first-review',
      'fix review first-review#1',
      'final-gate repairs<=1',
      'prose since head-1',
      'worthiness',
      'ci',
    ]);
    expect(context.state.route).toBe('default');
    expect(context.state.routeReason).toBe(
      'specialist audit not offered: no signal fired'
    );
  });

  test('no findings means no fix', async () => {
    const {context, log, steps} = harness({});

    await runDefaultFlow(context, steps);

    expect(log[1]).toBe('final-gate repairs<=1');
  });

  test('a fired signal attended finishes the audit and names the offer, never escalating', async () => {
    const {context, log, steps} = harness({
      signal: ['.github/workflows/ci.yml changed'],
    });

    await runDefaultFlow(context, steps);

    expect(log.some((line) => line.startsWith('specialist'))).toBe(false);
    expect(context.state.routeReason).toBe(
      'specialist audit offered: .github/workflows/ci.yml changed'
    );
    expect(context.state.specialistAuditSignal?.isFired).toBe(true);
  });

  test('a fired signal unattended runs the specialist flow on top of the audit fix, instead of the audit tail', async () => {
    const {context, log, steps} = harness({
      isUnattended: true,
      review: [{severity: 'Major'}],
      signal: ['the review raised a Major: first-review#1'],
    });

    await runDefaultFlow(context, steps);

    expect(log).toEqual([
      'review first-review',
      'fix review first-review#1',
      'specialist specialist: audit, then specialist: the review raised a Major: first-review#1',
    ]);
  });

  test('no signal unattended stops after the audit', async () => {
    const {context, log, steps} = harness({isUnattended: true});

    await runDefaultFlow(context, steps);

    expect(log.at(-1)).toBe('ci');
  });

  test('a Critical or Major the fix left open parks', async () => {
    const {context, steps} = harness({
      leavesOpen: true,
      review: [{severity: 'Critical'}],
    });

    await expect(runDefaultFlow(context, steps)).rejects.toThrow(
      /a confirmed Critical was left open: first-review#1/
    );
  });

  test('a new CI failure gets one fix and one more wait; still red parks', async () => {
    const failure = {
      findings: [finding({id: 'ci#1', source: 'ci', summary: 'check x fails'})],
      kind: 'new-failures' as const,
    };
    const {context, log, steps} = harness({ci: [failure, failure]});

    await expect(runDefaultFlow(context, steps)).rejects.toThrow(AuditStop);
    expect(log.slice(-4)).toEqual([
      'ci',
      'fix ci ci#1',
      'prose since c0',
      'ci',
    ]);
  });
});
