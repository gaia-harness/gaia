import {describe, expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import type {CiResult} from '../ci.js';
import {runOwedPlaywright} from '../fix-final-gate.js';
import {openFollowUpFindings} from '../follow-up-findings.js';
import {
  followUpPlan,
  settleByFollowUp,
  widenedRerun,
} from '../follow-up-flow.js';
import type {FollowUpSteps} from '../follow-up-flow.js';
import type {FollowUp} from '../follow-up.js';
import {runGate} from '../gate.js';
import {carriedFindings} from '../record-tier-fields.js';
import type {AuditRecord} from '../record.js';
import {isCodeReviewed} from '../record.js';
import type {Finding, FlowContext} from '../state.js';
import {summary} from './comment-fixtures.js';
import {argvOf, fail, fakeEffects, ok} from './fake-effects.js';
import {finding, flowContext} from './fix-world.js';

const CLEAN = 'a'.repeat(40);
const READ = 'c'.repeat(40);
const STANDING = {
  file: 'src/x.ts',
  id: 'first-review#1',
  outcome: 'recorded',
  severity: 'Minor',
  summary: 'left standing',
} as const;

const seed: AuditRecord = {
  audit_folder: '/f',
  base: 'b'.repeat(40),
  driver: '/main/.gaia/cli/gaia',
  findings: [STANDING],
  head: CLEAN,
  leftovers: [{class: 'oracle', line: 1, path: 'src/o.ts', summary: 'unread'}],
  pr: 7,
  reason: 'clean',
  reviewed: true,
  reviewed_head: READ,
  route: 'specialist',
  route_reason: 'x',
  schema: 1,
  tier: 'full',
  verdict: 'clean',
  written_at: '2026-12-11T00:00:00.000Z',
};

type Script = {
  /** The paths of the branch's whole diff, then of the diff since the clean head. */
  changed?: [string[], string[]];
  ci?: CiResult;
  gateFails?: boolean;
  kind: FollowUp['kind'];
  /** The exit of each Playwright run. */
  playwrightExit?: number;
  raised?: Partial<Finding>[];
  /** Real steps in place of the fakes. */
  real?: Partial<FollowUpSteps>;
};

const start = ({
  changed = [['app/a.ts'], ['app/a.ts']],
  ci = {kind: 'green'},
  gateFails = false,
  kind,
  playwrightExit = 0,
  raised = [],
  real = {},
}: Script) => {
  const log: string[] = [];
  const effects = fakeEffects({
    onRun: (call) => {
      const {args} = call;

      if (argvOf(call).join(' ') === 'pnpm pw') {
        return fail('no', playwrightExit);
      }

      if (args.includes('rev-parse')) return ok(`${'f'.repeat(40)}\n`);
      if (!args.includes('--name-only')) return undefined;

      return ok(
        changed[args.some((arg) => arg.startsWith(CLEAN)) ? 1 : 0].join('\0')
      );
    },
  });
  const context: FlowContext = flowContext(effects, async () => {
    throw new Error('no model call');
  });

  effects.files.set(
    `${context.machineryRoot}/.gaia/audit/prompts/review-delta.md`,
    'Review only.'
  );

  const followUp: FollowUp = {
    cleanHead: CLEAN,
    kind,
    paths: kind === 'review' ? ['app/a.ts'] : [],
    reviewFrom: CLEAN,
    seed,
  };
  const steps: FollowUpSteps = {
    admitRequirementBreaks: async () => {
      log.push('admit');
    },
    runGate: async (_context, tier, label) => {
      log.push(`gate ${tier} ${label}`);

      return gateFails ?
          {failedStep: 'build', isPassing: false, logFile: '/l'}
        : {isPassing: true, logFile: '/l', passed: []};
    },
    runOwedPlaywright: async () => {},
    runReview: async (_context, {step}, range) => {
      log.push(`${step} ${range}`);

      const found = raised.map((partial, index) =>
        finding({id: `${step}#${index + 1}`, source: step, ...partial})
      );

      context.state.findings.push(...found);

      return found;
    },
    runWorthiness: async () => {
      log.push('worthiness');
    },
    specialistAuditSignal: () => ({
      findingCounts: {critical: 0, major: 0, security: 0},
      firedPaths: [],
      isFired: false,
      reasons: [],
    }),
    waitForCi: async () => {
      log.push('ci');

      return ci;
    },
    ...real,
  };

  context.state.tier = followUpPlan(context, followUp);

  return {
    context,
    log,
    settle: async () => settleByFollowUp(context, followUp, steps),
  };
};

const run = async (script: Script) => {
  const {context, log, settle} = start(script);

  return {context, isSettled: await settle(), log};
};

describe('a run settled without a review', () => {
  test('runs the gate, CI and the test pass, and keeps the chain of the clean run', async () => {
    const {context, isSettled, log} = await run({kind: 'settled'});
    const {state} = context;

    expect(isSettled).toBe(true);
    expect(log).toEqual(['gate final follow-up', 'ci', 'worthiness']);
    expect(state).toMatchObject({
      isEveryStageRun: true,
      reviewedHead: READ,
      route: 'specialist',
      tier: {ancestor: CLEAN, tier: 'settled'},
    });
    // What the clean run left is still in the code, so its rows stay.
    expect(state.leftovers).toMatchObject([{summary: 'left standing'}]);
    expect(state.earlierLeftovers).toMatchObject([{summary: 'unread'}]);
    expect(carriedFindings(summary({tier: state.tier}))).toEqual([STANDING]);
  });

  test('a branch that changes nothing the web app is built from runs no gate step', async () => {
    const {log} = await run({
      changed: [['.gaia/scripts/a.sh'], ['app/a.ts']],
      kind: 'settled',
    });

    expect(log).toEqual(['ci', 'worthiness']);
  });

  test('its record is no code review', () => {
    expect(isCodeReviewed({...seed, tier: 'settled'})).toBe(false);
    expect(isCodeReviewed({...seed, tier: 'delta'})).toBe(true);
  });
});

describe('a run settled by one review', () => {
  test('reviews only the changes since the clean head and lists a Minor', async () => {
    const {context, isSettled, log} = await run({
      kind: 'review',
      raised: [{severity: 'Minor', summary: 'a small slip'}],
    });

    expect(isSettled).toBe(true);
    expect(log).toEqual([
      'gate final follow-up',
      `follow-up-review ${CLEAN}..HEAD`,
      'admit',
      'ci',
      'worthiness',
    ]);
    expect(context.state).toMatchObject({
      reviewedHead: READ,
      route: 'default',
      tier: {paths: ['app/a.ts'], tier: 'delta'},
    });
    // The review was handed the earlier finding and did not raise it again.
    expect(context.state.leftovers).toMatchObject([{summary: 'a small slip'}]);
  });
});

describe('a check that cannot settle the run', () => {
  const red: CiResult = {
    findings: [finding({id: 'ci#1', source: 'ci'})],
    kind: 'new-failures',
  };

  test.each<[string, Script, string[]]>([
    [
      'a failing gate step',
      {gateFails: true, kind: 'review'},
      ['gate final follow-up'],
    ],
    [
      'a red required check',
      {ci: red, kind: 'settled'},
      ['gate final follow-up', 'ci'],
    ],
    [
      'a Major',
      {kind: 'review', raised: [{severity: 'Major'}]},
      ['gate final follow-up', `follow-up-review ${CLEAN}..HEAD`],
    ],
    [
      'a security Minor',
      {kind: 'review', raised: [{isSecurity: true, severity: 'Minor'}]},
      ['gate final follow-up', `follow-up-review ${CLEAN}..HEAD`],
    ],
    [
      'a re-reported recorded finding raised to Major',
      {kind: 'review', raised: [{outcome: 'recorded', severity: 'Major'}]},
      ['gate final follow-up', `follow-up-review ${CLEAN}..HEAD`],
    ],
    [
      'a re-reported recorded Minor flagged as security',
      {
        kind: 'review',
        raised: [{isSecurity: true, outcome: 'recorded', severity: 'Minor'}],
      },
      ['gate final follow-up', `follow-up-review ${CLEAN}..HEAD`],
    ],
  ])('%s hands it on with no plan', async (_name, script, expected) => {
    const {context, isSettled, log} = await run(script);

    expect(isSettled).toBe(false);
    expect(log).toEqual(expected);
    expect(context.state.tier).toBeUndefined();
    expect(context.state.reviewedHead).toBeUndefined();
    expect(context.state.earlierLeftovers).toBeUndefined();
    expect(context.state.leftovers).toEqual([]);
  });

  test('what its review found stays open for the first fix, a CI failure aside', async () => {
    const {context} = await run({
      kind: 'review',
      raised: [{severity: 'Major'}],
    });

    context.state.findings.push(...red.findings);

    expect(openFollowUpFindings(context).map(({id}) => id)).toEqual([
      'follow-up-review#1',
    ]);

    const prose = {
      ...followUpPlan(context, {
        cleanHead: CLEAN,
        kind: 'settled',
        paths: [],
        reviewFrom: CLEAN,
        seed,
      }),
      tier: 'prose',
    } as const;

    expect(widenedRerun(context, prose).tier).toBe('full');
    context.state.findings.splice(0);
    expect(widenedRerun(context, prose)).toBe(prose);
  });
});

describe('a check that parks', () => {
  test('Playwright owed at the end parks when it fails', async () => {
    const {log, settle} = start({
      kind: 'settled',
      playwrightExit: 1,
      real: {runOwedPlaywright},
    });

    await expect(settle()).rejects.toThrow('final gate: e2e');
    expect(log).toEqual(['gate final follow-up', 'ci']);
  });

  test('a gate step another run holds up parks, with no normal rerun', async () => {
    const {log, settle} = start({
      kind: 'settled',
      playwrightExit: 75,
      real: {runGate},
    });

    await expect(settle()).rejects.toThrow('e2e was refused');
    expect(log).toEqual([]);
  });

  test('a park in the CI wait keeps what the next run starts from', async () => {
    const {context, settle} = start({
      kind: 'settled',
      real: {
        waitForCi: async () => {
          throw new AuditStop('parked', 'CI has not finished');
        },
      },
    });

    await expect(settle()).rejects.toThrow('CI has not finished');
    expect(context.state).toMatchObject({
      earlierLeftovers: [{summary: 'unread'}],
      reviewedHead: READ,
      tier: {ancestor: CLEAN, tier: 'settled'},
    });
    expect(carriedFindings(summary({tier: context.state.tier}))).toEqual([
      STANDING,
    ]);
  });
});
