/** The rerun after an accepted park that stopped a wiki wording run before its check had read the branch. */
import {describe, expect, onTestFinished, test, vi} from 'vitest';
import {auditFlow} from '../audit-flow.js';
import type {AuditSummary} from '../comment.js';
import {flowSteps} from '../flow-steps.js';
import {proseSummary} from '../prose-summary.js';
import {publishVerdict} from '../publish.js';
import {emptyAuditState, PROSE_SOURCE} from '../state.js';
import type {AuditState, Finding} from '../state.js';
import type {TierPlan} from '../tier.js';
import {fakeEffects, ok} from './fake-effects.js';
import type {FakeEffects} from './fake-effects.js';
import {proveNothing} from './fix-world.js';
import {
  acceptStopping,
  BASE,
  finding,
  github,
  quietThreads,
  stoppingFile,
} from './park-accept-world.js';
import {contextFor, FOLDER, HEAD, isGh, summary} from './publish-world.js';

const WHOLE_BRANCH: TierPlan = {
  ancestor: BASE,
  isSpecialistSeed: false,
  isWholeBranch: true,
  paths: ['wiki/dependencies/Zod.md'],
  priorFindings: [],
  reason: 'the whole branch is wiki wording',
  tier: 'prose',
};

const stopped = finding({id: 'fix-review#1', severity: 'Major'});

const FINAL_GATE_PARK: Partial<AuditSummary> = {
  findings: [stopped],
  route: 'default',
  stoppingFindings: [stopped],
  tier: WHOLE_BRANCH,
  verdict: 'parked',
};

// A quote that is not on its line cannot be placed, so it counts as the pull
// request's own.
const falseSentence = finding({
  file: 'wiki/dependencies/Zod.md',
  id: `${PROSE_SOURCE}#1`,
  outcome: 'recorded',
  severity: 'Minor',
  source: PROSE_SOURCE,
  summary: proseSummary({criterion: 'truthful', fix: 'y', text: 'x'}),
});

/** Publishes `runs` at one head, accepts the last park, then reruns with a check that finds `found`, on a pull request described by `body`. */
const rerunOver = async (
  runs: readonly Partial<AuditSummary>[],
  {body = '', found = []}: {body?: string; found?: readonly Finding[]} = {}
): Promise<{checked: string[]; error: unknown; state: AuditState}> => {
  const effects: FakeEffects = fakeEffects({
    onRun: (call) =>
      isGh(call, 'pr', 'view') && !call.args.includes('headRefOid') ?
        ok(JSON.stringify({body, closingIssuesReferences: []}))
      : github(call),
  });
  const checked: string[] = [];
  const unchanged = {
    after: HEAD,
    before: HEAD,
    heldOut: [],
    isCommitted: false,
  };

  for (const run of runs) publishVerdict(contextFor(effects), summary(run));

  acceptStopping(effects, HEAD, stoppingFile(effects).findings);

  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  vi.spyOn(flowSteps, 'runPrReview').mockResolvedValue([]);
  vi.spyOn(flowSteps, 'challengeFindings').mockResolvedValue();
  vi.spyOn(flowSteps, 'repairFinalGate').mockResolvedValue(unchanged);
  vi.spyOn(flowSteps, 'recordPreexisting').mockImplementation(proveNothing);
  vi.spyOn(flowSteps, 'runProseCheck').mockImplementation(
    async ({state}, since) => {
      checked.push(since);
      state.findings.push(...found);

      return undefined;
    }
  );
  vi.spyOn(flowSteps, 'runOracles').mockResolvedValue('');
  vi.spyOn(flowSteps, 'runWorthiness').mockResolvedValue();
  vi.spyOn(flowSteps, 'waitForCi').mockResolvedValue({kind: 'green'});

  const state = emptyAuditState();
  const error = await auditFlow({
    call: () => {
      throw new Error('every model-calling stage is faked');
    },
    effects,
    options: {isSpecialist: false, mainRoot: '/main', pr: 12, root: '/x'},
    preflight: {
      auditFolder: FOLDER,
      base: BASE,
      machineryRoot: '/machinery',
      preAuditHead: HEAD,
      runFolder: '/main/.gaia/local/runs/feat/x',
    },
    state,
    threads: quietThreads,
  } as unknown as Parameters<typeof auditFlow>[0]).then(
    () => undefined,
    (error_: unknown) => error_
  );

  return {checked, error, state};
};

describe('the rerun after an accepted park', () => {
  test.each<[string, Partial<AuditSummary>[], string]>([
    ['of a wording run before its check had run', [FINAL_GATE_PARK], BASE],
    [
      'of a wording run before its check had run, an interrupted run over it',
      [FINAL_GATE_PARK, {verdict: 'interrupted'}],
      BASE,
    ],
    [
      'of a wording run after its check had run',
      [{...FINAL_GATE_PARK, reviewedHead: HEAD}],
      HEAD,
    ],
    [
      'of a run that reviewed code',
      [{...FINAL_GATE_PARK, tier: undefined}],
      HEAD,
    ],
  ])(
    '%s checks the wording from the right head',
    async (_name, runs, since) => {
      const {checked, error} = await rerunOver(runs);

      expect(error).toBeUndefined();
      expect(checked).toEqual([since]);
    }
  );

  test('parks on a false sentence, and again until its check has run', async () => {
    const {error, state} = await rerunOver([FINAL_GATE_PARK], {
      found: [falseSentence],
    });

    expect(error).toMatchObject({
      stopping: [falseSentence],
      verdict: 'parked',
    });
    // Its own record then says the check is still owed.
    expect(state.tier).toMatchObject({isWholeBranch: true, tier: 'prose'});
    expect(state.reviewedHead).toBeUndefined();
  });

  test('still owes its check when it stops before the check', async () => {
    // A description is distilled, and no distiller prompt can be read here.
    const {checked, error, state} = await rerunOver([FINAL_GATE_PARK], {
      body: 'Describes the change.',
    });

    expect(error).toMatchObject({
      message: expect.stringContaining('distiller.md'),
    });
    expect(checked).toEqual([]);
    expect(state.tier).toMatchObject({isWholeBranch: true, tier: 'prose'});
    expect(state.reviewedHead).toBeUndefined();
  });

  test('records its check as run once it ends clean', async () => {
    const {state} = await rerunOver([FINAL_GATE_PARK]);

    expect(state.reviewedHead).toBe(HEAD);
  });
});
