import {describe, expect, test} from 'vitest';
import {challengeFindings, settleDispute} from '../challenge.js';
import type {AuditSummary} from '../comment.js';
import type {FlowSteps} from '../flow-steps.js';
import {judgeFinding, settleConflicts} from '../judge.js';
import {
  acceptableStopping,
  parkOnLeftovers,
  settleLeftovers,
} from '../leftover-settle.js';
import {AuditStop} from '../model.js';
import {publishVerdict} from '../publish.js';
import {
  markRunSecurity,
  publicRunText,
  runSecuritySet,
} from '../run-security.js';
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
  scriptedCalls,
  worldEffects,
} from './fix-world.js';
import {withFilesAtHead} from './head-files.js';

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
  /** The model calls made, as the driver collects them for the comment. */
  calls: ModelCallRecord[];
  context: FlowContext;
  reason: string;
  verdict: RecordVerdict;
};

type Outcome = Pick<Audit, 'reason' | 'verdict'>;

const outcomeOf = async (run: () => unknown): Promise<Outcome> => {
  try {
    await run();

    return {reason: '', verdict: 'clean'};
  } catch (error) {
    if (!(error instanceof AuditStop)) throw error;

    return {reason: error.message, verdict: error.verdict};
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

const publishedSurfaces = ({calls, context, reason, verdict}: Audit) => {
  const effects = publishEffects();
  const summary: AuditSummary = {
    ...context.state,
    ...publicRunText(context.state.rulings, calls, context.state.findings),
    head: HEAD,
    isSpecialistRequested: true,
    pricedCalls: [],
    reason,
    stoppingFindings: [],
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

      expect(comment).toContain('### Challenger and judge rulings');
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

const settledConflict = (): Finding =>
  finding({
    challenger: 'requirement-conflict',
    id: 'review#2',
    isFlaggedSecurity: false,
    isPrecedenceSettled: true,
    outcome: 'disputed',
    refutation: {by: 'Requirements', reason: 'the other side wins'},
  });

const withSecurityInItsFile = (settled: Finding) => {
  const context = flowContext(worldEffects(newWorld()), scriptedCalls([]).call);
  const security = finding({
    isFlaggedSecurity: true,
    isSecurity: true,
    outcome: 'recorded',
    severity: 'Minor',
  });

  context.state.findings.push(settled, security);
  markRunSecurity(
    context.state.findings,
    runSecuritySet(context.state.findings)
  );

  return {context, security};
};

describe('a conflict settled by precedence whose file takes the security mark', () => {
  test('stays disputed, so no challenger or fixer takes it up, and parks while the mark holds', () => {
    const settled = settledConflict();
    const {context} = withSecurityInItsFile(settled);

    expect(settled).toMatchObject({isSecurity: true, outcome: 'disputed'});

    const stop = (() => {
      try {
        parkOnLeftovers(context);
      } catch (error) {
        return error;
      }

      return undefined;
    })();

    expect(stop).toBeInstanceOf(AuditStop);
    expect((stop as AuditStop).stopping).toContain(settled);
  });

  test('is offered for accept by a park on another finding', () => {
    const settled = settledConflict();
    const {context} = withSecurityInItsFile(settled);
    const other = finding({file: 'src/other.ts', id: 'review#3'});

    expect(
      acceptableStopping([other], [...context.state.findings, other])
    ).toContain(settled);
  });

  test('keeps its ruling and does not park once a refute ends the cover, before the marks are recomputed', () => {
    const settled = settledConflict();
    const {context, security} = withSecurityInItsFile(settled);

    security.outcome = 'refuted';

    expect(() => {
      parkOnLeftovers(context);
    }).not.toThrow();
    expect(settled).toMatchObject({
      isPrecedenceSettled: true,
      outcome: 'disputed',
      refutation: {by: 'Requirements', reason: 'the other side wins'},
    });
  });

  test('a later stage that reopens it keeps it open when the cover ends', () => {
    const settled = settledConflict();
    const {context, security} = withSecurityInItsFile(settled);

    settled.outcome = 'open';
    security.outcome = 'refuted';
    markRunSecurity(
      context.state.findings,
      runSecuritySet(context.state.findings)
    );

    expect(settled.outcome).toBe('open');
    expect(() => {
      parkOnLeftovers(context);
    }).toThrow(AuditStop);
  });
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
  test.each<[string, RecordVerdict, () => Promise<Audit>]>([
    [
      'a Critical whose only fix edits a protected path',
      'parked',
      async () => leftovers({outcome: 'protected', severity: 'Critical'}),
    ],
    ['a Major left open', 'parked', async () => leftovers({})],
    [
      'a discarded security test',
      'parked',
      async () => leftovers({discardedTestTargets: [ID], outcome: 'recorded'}),
    ],
    [
      'a judge redirect that commits nothing',
      'parked',
      async () =>
        auditSecurityFinding('redirect', {isCommitted: false, isFixed: false}),
    ],
    [
      'a finding that stands after a judge redirect',
      'parked',
      async () =>
        auditSecurityFinding('redirect', {isCommitted: true, isFixed: false}),
    ],
    [
      'a challenger requirement conflict',
      'parked',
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
      async () =>
        auditStep(
          {severity: 'Minor'},
          async (context, target) =>
            settleDispute(context, target, 'intended behavior'),
          'BRIEF-SILENT: nothing covers it'
        ),
    ],
  ])('is named by id on no published surface after %s', async (...row) => {
    const [, verdict, run] = row;
    const audit = await run();

    // The id exists upstream, and the case reached the verdict it names.
    expect(audit.context.state.findings.map((entry) => entry.id)).toContain(ID);
    expect(audit.verdict).toBe(verdict);

    const {comment, parkDetail, status} = publishedSurfaces(audit);

    expect(comment).toContain('Diverted security findings: 1');
    expect(status).toBeDefined();
    expect(parkDetail === undefined).toBe(verdict === 'clean');

    for (const surface of [comment, status, parkDetail ?? '']) {
      expect(surface).not.toContain(ID);
    }
  });
});
