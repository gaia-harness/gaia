import {describe, expect, test} from 'vitest';
import type {AuditSummary} from '../comment.js';
import {judgeFinding} from '../judge.js';
import {AuditStop} from '../model.js';
import {publishVerdict} from '../publish.js';
import type {FlowSteps} from '../run.js';
import {runFlow} from '../run.js';
import type {FlowContext, RecordVerdict} from '../state.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {argvOf, fakeEffects, ok} from './fake-effects.js';
import {
  finding,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

const HEAD = 'a'.repeat(40);
const FILE = 'app/sessions/token-check.server.ts';
const LINE = 4817;
const REASONING = 'any visitor can replay an expired token at the callback';

const publishEffects = (): FakeEffects =>
  fakeEffects({
    onRun: (call) => {
      const [command, first, second] = argvOf(call);

      if (command !== 'gh') return undefined;
      if (first === 'repo') return ok('owner/repository\n');
      if (first === 'pr' && second === 'view') return ok(`${HEAD}\n`);

      return undefined;
    },
  });

const argumentAfter = (
  runs: readonly RunCall[],
  isWanted: (value: string) => boolean
): string | undefined => runs.flatMap((run) => run.args).find(isWanted);

type Audit = {context: FlowContext; reason: string; verdict: RecordVerdict};

// The specialist flow with the real judge; every other step is a stand-in that
// leaves the one security finding standing until the judge rules on it.
const auditSecurityFinding = async (
  decision: string
): Promise<Audit & {prompts: string[]; reasonings: string[]}> => {
  const {call, specs} = scriptedCalls([
    () => ({
      structured: {
        approach: 'check the expiry before the lookup',
        decision,
        evidence: 'src/guard.ts:9',
        reasoning: REASONING,
      },
    }),
  ]);
  const context = flowContext(worldEffects(newWorld()), call);
  const reasonings: string[] = [];
  const steps: FlowSteps = {
    challengeFindings: async () => {},
    judgeFinding: async (...input) => {
      const ruling = await judgeFinding(...input);

      reasonings.push(ruling.reasoning);

      return ruling;
    },
    repairFinalGate: async () => ({
      after: 'c1',
      before: 'c1',
      heldOut: [],
      isCommitted: false,
    }),
    routeAudit: () => ({reason: 'test', route: 'specialist'}),
    runFix: async (_context, label, findings) => {
      const isRedirect = label.startsWith('judge-redirect');

      if (isRedirect) {
        for (const entry of findings) entry.outcome = 'fixed';
      }

      return {after: 'c1', before: 'c0', heldOut: [], isCommitted: isRedirect};
    },
    runOracles: () => '',
    runPrReview: async () => [],
    runReview: async (_context, {step}) => {
      if (step !== 'review') return [];

      const raised = [finding({file: FILE, isSecurity: true, line: LINE})];

      context.state.findings.push(...raised);

      return raised;
    },
    runWorthiness: async () => {},
    waitForCi: async () => ({kind: 'green'}),
  };
  const outcome = await runFlow(context, steps).then(
    (): Omit<Audit, 'context'> => ({reason: '', verdict: 'clean'}),
    (error: unknown): Omit<Audit, 'context'> => {
      if (!(error instanceof AuditStop)) throw error;

      return {reason: error.message, verdict: error.verdict};
    }
  );

  return {
    ...outcome,
    context,
    prompts: specs.map((spec) => spec.prompt),
    reasonings,
  };
};

const publishedSurfaces = ({context, reason, verdict}: Audit) => {
  const effects = publishEffects();
  const summary: AuditSummary = {
    ...context.state,
    calls: [],
    head: HEAD,
    isSpecialistRequested: true,
    pricedCalls: [],
    reason,
    verdict,
    wallSeconds: 0,
  };

  publishVerdict(
    {
      auditFolder: context.auditFolder,
      base: 'b'.repeat(40),
      effects,
      machineryRoot: context.machineryRoot,
      mainRoot: context.mainRoot,
      pr: context.pr,
      root: context.root,
    },
    summary
  );

  const parkRun = effects.runs.find((run) =>
    run.args.some((value) => value.endsWith('autonomy-park.sh'))
  );

  return {
    comment: effects.files.get(`${context.auditFolder}/pr-comment.md`),
    parkDetail: parkRun?.args[parkRun.args.indexOf('--detail') + 1],
    status: argumentAfter(effects.runs, (value) =>
      value.startsWith('description=')
    ),
  };
};

describe('a judge ruling on a security finding', () => {
  test.each<[string, RecordVerdict]>([
    ['park', 'parked'],
    ['redirect', 'clean'],
    ['refute', 'clean'],
  ])(
    'publishes neither its reasoning nor the location on a %s',
    async (decision, verdict) => {
      const audit = await auditSecurityFinding(decision);

      // Both values reached the audit: the judge was given the location and
      // answered with the reasoning.
      expect(audit.prompts).toHaveLength(1);
      expect(audit.prompts[0]).toContain(FILE);
      expect(audit.prompts[0]).toContain(String(LINE));
      expect(audit.reasonings).toEqual([REASONING]);
      expect(audit.verdict).toBe(verdict);
      // A park names the finding, so the local record can be searched for it.
      expect(audit.reason).toBe(
        verdict === 'parked' ?
          'the judge parked security finding review#1 (reasoning recorded locally)'
        : ''
      );

      const {comment, parkDetail, status} = publishedSurfaces(audit);

      expect(comment).toContain('### Challenger and judge rulings');
      expect(status).toBeDefined();
      expect(parkDetail === undefined).toBe(verdict === 'clean');

      for (const surface of [comment, status, parkDetail ?? '']) {
        expect(surface).not.toContain(REASONING.slice(0, 20));
        expect(surface).not.toContain('token-check');
        expect(surface).not.toContain(String(LINE));
      }
    }
  );
});
