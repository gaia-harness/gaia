/** A park while Playwright is owed, a person's accept, and the rerun. */
import {describe, expect, onTestFinished, test, vi} from 'vitest';
import {auditFlow} from '../audit-flow.js';
import {AuditStop} from '../audit-stop.js';
import {flowSteps} from '../flow-steps.js';
import {isPlaywrightOwed} from '../left-to-ci.js';
import type * as LeftToCi from '../left-to-ci.js';
import {emptyAuditState} from '../state.js';
import type {AuditState} from '../state.js';
import {fakeEffects, ok} from './fake-effects.js';
import type {FakeEffects} from './fake-effects.js';
import {
  BASE,
  parked,
  published,
  quietThreads,
  seedAccepts,
  STOPPING,
} from './park-accept-world.js';
import {FOLDER, HEAD, isGh} from './publish-world.js';

// What makes Playwright owed is covered beside the gate; here only its effect on
// the park is.
vi.mock('../left-to-ci.js', async (importOriginal) => ({
  ...(await importOriginal<typeof LeftToCi>()),
  isPlaywrightOwed: vi.fn(() => false),
}));

const rerun = async (
  effects: FakeEffects,
  state: AuditState
): Promise<void> => {
  await auditFlow({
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
  } as unknown as Parameters<typeof auditFlow>[0]);
};

// An accepted park whose stages the next run still owes, with `parkState` as
// what that park published.
const acceptedPark = (parkState: {isEveryStageRun: boolean}): FakeEffects => {
  // An empty PR description and no captures, so no distiller call runs.
  const effects = fakeEffects({
    onRun: (call) =>
      isGh(call, 'pr', 'view') ?
        ok(JSON.stringify({body: '', closingIssuesReferences: []}))
      : undefined,
  });

  effects.files.set(
    STOPPING,
    published({...parked, ...parkState}).files.get(STOPPING) ?? ''
  );
  seedAccepts(effects, HEAD, [1, 2]);

  return effects;
};

describe('a park while Playwright is owed', () => {
  test('is followed, once accepted, by a run of the final gate', async () => {
    let gates = 0;

    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    vi.spyOn(flowSteps, 'runPrReview').mockResolvedValue([]);
    vi.spyOn(flowSteps, 'challengeFindings').mockResolvedValue();
    vi.spyOn(flowSteps, 'repairFinalGate').mockImplementation(async () => {
      gates += 1;

      return {after: HEAD, before: HEAD, heldOut: [], isCommitted: false};
    });
    vi.spyOn(flowSteps, 'runProseCheck').mockResolvedValue(undefined);
    vi.spyOn(flowSteps, 'runOracles').mockResolvedValue('');
    vi.spyOn(flowSteps, 'runWorthiness').mockResolvedValue();

    const state = emptyAuditState();

    vi.mocked(isPlaywrightOwed).mockReturnValue(true);
    vi.spyOn(flowSteps, 'waitForCi').mockImplementation(async () => {
      state.isEveryStageRun = true;

      throw new AuditStop('parked', 'parked after every stage but Playwright');
    });

    await expect(
      rerun(acceptedPark({isEveryStageRun: false}), state)
    ).rejects.toThrow('parked after every stage but Playwright');

    vi.mocked(isPlaywrightOwed).mockReturnValue(false);
    vi.mocked(flowSteps.waitForCi).mockResolvedValue({kind: 'green'});

    await rerun(
      acceptedPark({isEveryStageRun: state.isEveryStageRun}),
      emptyAuditState()
    );

    expect(gates).toBe(2);
  });
});
