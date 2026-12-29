import {describe, expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {settleDispute} from '../brief-dispute.js';
import {challengeFindings} from '../challenge.js';
import type {AuditSummary} from '../comment.js';
import type {FlowSteps} from '../flow-steps.js';
import {judgeFinding, settleConflicts} from '../judge.js';
import {acceptableStopping, settleLeftovers} from '../leftover-settle.js';
import {publishVerdict} from '../publish.js';
import {publicCalls} from '../run-security.js';
import {runFlow} from '../run.js';
import type {
  Finding,
  FlowContext,
  ModelCallRecord,
  RecordVerdict,
} from '../state.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {argvOf, fakeEffects, ok} from './fake-effects.js';
import {
  finding,
  flowContext,
  newWorld,
  proveNothing,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';
import {withFilesAtHead} from './head-files.js';
import {quietThreads} from './park-accept-world.js';
import {sideBySideSteps} from './side-by-side-steps.js';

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

type Audit = {
  /** The model calls made, as the driver collects them for the summary. */
  calls: ModelCallRecord[];
  context: FlowContext;
  reason: string;
  /** The findings the stop named, which the park offers for an accept. */
  stopping: readonly Finding[];
  verdict: RecordVerdict;
};

type Outcome = Pick<Audit, 'reason' | 'stopping' | 'verdict'>;

const outcomeOf = async (run: () => unknown): Promise<Outcome> => {
  try {
    await run();

    return {reason: '', stopping: [], verdict: 'clean'};
  } catch (error) {
    if (!(error instanceof AuditStop)) throw error;

    const {message, stopping, verdict} = error;

    return {reason: message, stopping, verdict};
  }
};

// Keeps each call's record, as the driver does before it publishes.
const recording = (call: FlowContext['call']) => {
  const calls: ModelCallRecord[] = [];

  return {
    call: async (...input: Parameters<FlowContext['call']>) => {
      const result = await call(...input);

      calls.push(result.record);

      return result;
    },
    calls,
  };
};

// A redirect that commits its fix and settles the finding.
const WORKING_REDIRECT = {isCommitted: true, isFixed: true};

// The specialist flow with the real judge; every other step is a stand-in that
// leaves the one security finding standing until the judge rules on it.
const auditSecurityFinding = async (
  decision: string,
  redirect = WORKING_REDIRECT
): Promise<Audit & {prompts: string[]; reasonings: string[]}> => {
  const scripted = scriptedCalls([
    () => ({
      structured: {
        approach: 'check the expiry before the lookup',
        decision,
        evidence: 'src/guard.ts:9',
        reasoning: REASONING,
      },
    }),
  ]);
  const {call, calls} = recording(scripted.call);
  const context = flowContext(
    withFilesAtHead(worldEffects(newWorld()), ['src/guard.ts']),
    call
  );
  const reasonings: string[] = [];
  const steps: FlowSteps = {
    ...sideBySideSteps(() => steps),
    challengeFindings: async () => {},
    checkDirection: async () => {},
    judgeFinding: async (...input) => {
      const ruling = await judgeFinding(...input);

      reasonings.push(ruling.reasoning);

      return ruling;
    },
    recordPreexisting: proveNothing,
    repairFinalGate: async () => ({
      after: 'c1',
      before: 'c1',
      heldOut: [],
      isCommitted: false,
    }),
    routeAudit: () => ({reason: 'test', route: 'specialist'}),
    runFix: async (_context, label, findings) => {
      const isRedirect = label.startsWith('judge-redirect');

      if (isRedirect && redirect.isFixed) {
        for (const entry of findings) entry.outcome = 'fixed';
      }

      return {
        after: 'c1',
        before: 'c0',
        heldOut: [],
        isCommitted: isRedirect && redirect.isCommitted,
      };
    },
    runOracles: async () => '',
    runProseCheck: async () => {},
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
  const outcome = await outcomeOf(async () => runFlow(context, steps));

  return {
    ...outcome,
    calls,
    context,
    prompts: scripted.specs.map((spec) => spec.prompt),
    reasonings,
  };
};

const publishedSurfaces = ({
  calls,
  context,
  reason,
  stopping,
  verdict,
}: Audit) => {
  const effects = publishEffects();
  const summary: AuditSummary = {
    ...context.state,
    calls: publicCalls(calls, context.state.findings),
    head: HEAD,
    isSpecialistRequested: true,
    pricedCalls: [],
    reason,
    stoppingFindings: acceptableStopping(
      stopping,
      context.state.findings,
      context.state
    ),
    verdict,
    wallSeconds: 0,
  };

  publishVerdict(
    {
      auditFolder: context.auditFolder,
      base: 'b'.repeat(40),
      driver: '/main/.gaia/cli/gaia',
      effects,
      machineryRoot: context.machineryRoot,
      mainRoot: context.mainRoot,
      pr: context.pr,
      root: context.root,
      run: {
        requested_audit: 'default',
        started_at: '2026-12-06T00:00:00.000Z',
      },
      threads: quietThreads,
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
      expect(audit.reason).toBe(
        verdict === 'parked' ?
          'the judge parked a security finding (reasoning recorded locally)'
        : ''
      );

      const {comment, parkDetail, status} = publishedSurfaces(audit);

      // The rulings stay in the audit folder: the summary lists none.
      expect(comment).toContain('GAIA Audit:');
      expect(comment).not.toContain('rulings');
      expect(status).toBeDefined();
      expect(parkDetail === undefined).toBe(verdict === 'clean');

      for (const surface of [comment, status, parkDetail ?? '']) {
        expect(surface).not.toContain(REASONING.slice(0, 20));
        expect(surface).not.toContain('token-check');
        expect(surface).not.toContain(String(LINE));
        expect(surface).not.toContain('review#1');
      }
    }
  );
});

const ID = 'review#1';

const securityFinding = (overrides: Partial<Finding> = {}): Finding =>
  finding({file: FILE, id: ID, isSecurity: true, line: LINE, ...overrides});

// One security finding already in the audit, then the step under test.
const auditStep = async (
  overrides: Partial<Finding>,
  step: (context: FlowContext, target: Finding) => unknown,
  reply = ''
): Promise<Audit> => {
  const {call, calls} = recording(
    scriptedCalls([() => ({result: reply})]).call
  );
  const context = flowContext(worldEffects(newWorld()), call);
  const target = securityFinding(overrides);

  context.state.findings.push(target);

  const outcome = await outcomeOf(async () => step(context, target));

  return {...outcome, calls, context};
};

const leftovers = async (overrides: Partial<Finding>): Promise<Audit> =>
  auditStep(overrides, (context) => {
    settleLeftovers(context);
  });

describe('a diverted security finding', () => {
  test.each<[string, RecordVerdict, boolean, () => Promise<Audit>]>([
    [
      'a Critical whose only fix edits a protected path',
      'parked',
      true,
      async () => leftovers({outcome: 'protected', severity: 'Critical'}),
    ],
    ['a Major left open', 'parked', true, async () => leftovers({})],
    [
      'a discarded security test',
      'parked',
      false,
      async () => leftovers({discardedTestTargets: [ID], outcome: 'recorded'}),
    ],
    [
      'a judge redirect that commits nothing',
      'parked',
      true,
      async () =>
        auditSecurityFinding('redirect', {isCommitted: false, isFixed: false}),
    ],
    [
      'a finding that stands after a judge redirect',
      'parked',
      true,
      async () =>
        auditSecurityFinding('redirect', {isCommitted: true, isFixed: false}),
    ],
    [
      'a challenger requirement conflict',
      'parked',
      true,
      async () =>
        auditStep(
          {},
          async (context, target) =>
            challengeFindings(context, [target], {settleConflicts}),
          'REQUIREMENT-CONFLICT: two requirements disagree'
        ),
    ],
    [
      'a fixer dispute the requirements are silent on',
      'clean',
      false,
      async () =>
        auditStep(
          {severity: 'Minor'},
          async (context, target) =>
            settleDispute(context, target, 'intended behavior'),
          'BRIEF-SILENT: nothing covers it'
        ),
    ],
  ])('is named by id on no published surface after %s', async (...row) => {
    const [, verdict, isOffered, run] = row;
    const audit = await run();

    // The id exists upstream, and the case reached the verdict it names.
    expect(audit.context.state.findings.map((entry) => entry.id)).toContain(ID);
    expect(audit.verdict).toBe(verdict);

    const {comment, parkDetail, status} = publishedSurfaces(audit);

    expect(comment).toContain('Diverted security findings: 1');
    expect(status).toBeDefined();
    expect(parkDetail === undefined).toBe(verdict === 'clean');

    // An offered finding shows only as a count of what blocks the merge.
    expect(comment?.includes('the merge: 1 security finding.')).toBe(isOffered);
    expect(comment).not.toContain('no problem that blocks the merge');

    for (const surface of [comment, status, parkDetail ?? '']) {
      expect(surface).not.toContain(ID);
      expect(surface).not.toContain('token-check');
      expect(surface).not.toContain(String(LINE));
    }
  });
});
