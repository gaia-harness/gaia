import {expect, test} from 'vitest';
import type {FlowSteps} from '../flow-steps.js';
import {runProseCheck} from '../prose-check.js';
import {runProseTier} from '../prose-tier.js';
import type {FlowContext} from '../state.js';
import {PROSE_SOURCE} from '../state.js';
import {ok} from './fake-effects.js';
import type {ScriptedCall, World} from './fix-world.js';
import {
  commits,
  fixer,
  flowContext,
  newWorld,
  proveNothing,
  ranGateSteps,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';
import {sideBySideSteps} from './side-by-side-steps.js';

const PAGE = 'wiki/dependencies/Zod.md';
const CODE = 'src/a.ts';

const findsNothing: ScriptedCall = () => ({structured: {findings: []}});

type Attempt = {
  criterion?: string;
  file: string;
  gate?: World['gate'];
  untracked?: string;
};

// The real prose check, fix and gate of a whole-branch wording run, whose
// fixer edits `file`, and edits it again when the gate sends it back.
const wordingRun = async ({
  criterion = 'truthful',
  file,
  gate = {},
  untracked = '',
}: Attempt): Promise<{context: FlowContext; stop: unknown; world: World}> => {
  const world = newWorld({auditChanged: [PAGE], gate});
  const effects = worldEffects(world);
  const {runAsync} = effects;

  effects.runAsync = async (command, args, options) =>
    args.includes('--others') ?
      ok(untracked)
    : runAsync(command, args, options);

  const finds: ScriptedCall = () => ({
    structured: {
      findings: [{criterion, file, fix: 'say it so', line: 3, text: 'A claim'}],
    },
  });
  const fixes = fixer(world, effects, {
    changes: [file],
    entries: [
      {
        changed_paths: [file],
        disposition: 'fixed',
        finding_class: `defect/${PROSE_SOURCE}#1`,
      },
    ],
  });
  const {call} = scriptedCalls([
    finds,
    fixes,
    ...(gate.knip !== undefined || untracked !== '' ? [fixes] : []),
    findsNothing,
  ]);
  const context = flowContext(effects, call);

  context.state.tier = {
    ancestor: 'b'.repeat(40),
    isSpecialistSeed: false,
    isWholeBranch: true,
    paths: [PAGE],
    priorFindings: [],
    reason: 'the whole branch is wiki wording',
    tier: 'prose',
  };

  const uncommitted = {
    after: 'h',
    before: 'h',
    heldOut: [],
    isCommitted: false,
  };
  const steps: FlowSteps = {
    ...sideBySideSteps(() => steps),
    challengeFindings: async () => {},
    checkDirection: async () => {},
    judgeFinding: async () => {
      throw new Error('nothing to judge');
    },
    recordPreexisting: proveNothing,
    repairFinalGate: async () => uncommitted,
    routeAudit: () => ({reason: 'test', route: 'specialist'}),
    runFix: async () => uncommitted,
    runOracles: async () => '',
    runProseCheck,
    runPrReview: async () => [],
    runReview: async () => [],
    runWorthiness: async () => {},
    waitForCi: async () => ({kind: 'green'}),
  };
  const stop = await runProseTier(context, steps).then(
    () => undefined,
    (error: unknown) => error
  );

  return {context, stop, world};
};

test.each<[string, Attempt]>([
  ['undeclared-files', {file: PAGE, untracked: 'wiki/modules/Extra.md'}],
  ['knip', {file: CODE, gate: {knip: [1, 1, 1, 1]}}],
])(
  'a wording fix that keeps failing %s commits nothing and parks on its false sentence',
  async (step, attempt) => {
    const {context, stop, world} = await wordingRun(attempt);

    expect(context.state.tests.join('\n')).toContain(`gate failed at ${step}`);
    expect(commits(world)).toEqual([]);
    expect(stop).toMatchObject({
      stopping: [{file: attempt.file, outcome: 'recorded'}],
      verdict: 'parked',
    });
    expect(context.state.reviewedHead).toBeUndefined();
  }
);

test('knip runs for a wording fix that edits a code file, and not for one that edits only a page', async () => {
  const code = await wordingRun({file: CODE});
  const page = await wordingRun({file: PAGE});

  expect(code.stop).toBeUndefined();
  expect(page.stop).toBeUndefined();
  expect(ranGateSteps(code.world)).toContain('knip');
  expect(ranGateSteps(page.world)).not.toContain('knip');
  expect(commits(code.world)).toHaveLength(1);
  expect(commits(page.world)).toHaveLength(1);
});

test.each<[string, Attempt]>([
  ['undeclared-files', {file: PAGE, untracked: 'wiki/modules/Extra.md'}],
  ['knip', {file: CODE, gate: {knip: [1, 1, 1, 1]}}],
])(
  'a style fix that keeps failing %s commits nothing and leaves its finding recorded',
  async (step, attempt) => {
    const {context, stop, world} = await wordingRun({
      ...attempt,
      criterion: 'brief',
    });

    expect(context.state.tests.join('\n')).toContain(`gate failed at ${step}`);
    expect(commits(world)).toEqual([]);
    expect(stop).toBeUndefined();
    expect(context.state.findings).toMatchObject([{outcome: 'recorded'}]);
  }
);
