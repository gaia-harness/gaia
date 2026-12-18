/** A person's accept of a direction the fixer may not carry out, from the park that offers it to the rerun that settles it. */
import {beforeEach, describe, expect, onTestFinished, test, vi} from 'vitest';
import {auditFlow} from '../audit-flow.js';
import {checkDirection} from '../direction-check.js';
import {runFix} from '../fix.js';
import {flowSteps} from '../flow-steps.js';
import {acceptableStopping} from '../leftover-settle.js';
import {AuditStop} from '../model.js';
import {addFindings} from '../review.js';
import {fixAndHold} from '../run-repair.js';
import type {Finding} from '../state.js';
import {emptyAuditState} from '../state.js';
import {NO_FIX} from './accepted-park-world.js';
import {githubWith} from './brief-fixtures.js';
import {callResult, withPrompts} from './challenge-fixtures.js';
import type {FakeEffects} from './fake-effects.js';
import {fakeEffects} from './fake-effects.js';
import {
  finding,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';
import {
  acceptStopping,
  BASE,
  published,
  RECORDS,
  STOPPING,
  stoppingFile,
} from './park-accept-world.js';
import {FOLDER, HEAD} from './publish-world.js';

const SUMMARY = 'the guard lets a bad command through';

// The park a judge's redirect onto an enforcement path ends in, as published.
const parkOf = async (severity: Finding['severity']): Promise<FakeEffects> => {
  const target = finding({
    direction: 'also edit the guard',
    isDirectionUnchecked: true,
    severity,
    summary: SUMMARY,
  });
  const {call} = scriptedCalls([
    () => ({
      structured: {
        answer: 'infeasible',
        barred: '.claude/hooks/guard.sh',
        requirement: '',
        requirement_id: '',
        step: 'also edit the guard',
      },
    }),
  ]);
  const context = flowContext(worldEffects(newWorld()), call);

  context.state.findings.push(target);

  const stop: unknown = await fixAndHold(
    {context, heldOut: [], steps: {checkDirection, runFix}},
    'judge-redirect',
    [target]
  ).catch((error: unknown) => error);

  if (!(stop instanceof AuditStop)) throw new Error('the run did not park');

  return published({
    findings: context.state.findings,
    isEveryStageRun: false,
    reason: stop.message,
    stoppingFindings: acceptableStopping(stop.stopping, context.state.findings),
    verdict: 'parked',
  });
};

// What the accept hook writes for every finding the park numbered.
const acceptAll = (park: FakeEffects): FakeEffects => {
  // An empty PR description and no captures, so no distiller call runs.
  const effects = withPrompts(fakeEffects({onRun: githubWith('')}));

  for (const file of [STOPPING, `${RECORDS}/record-${HEAD}.json`]) {
    effects.files.set(file, park.files.get(file) ?? '');
  }

  acceptStopping(effects, HEAD, stoppingFile(park).findings);

  return effects;
};

describe('an accept of a direction that needs an enforcement path', () => {
  beforeEach(() => {
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    vi.spyOn(flowSteps, 'repairFinalGate').mockResolvedValue(NO_FIX);
    vi.spyOn(flowSteps, 'runProseCheck').mockResolvedValue(undefined);
    vi.spyOn(flowSteps, 'runOracles').mockResolvedValue('');
    vi.spyOn(flowSteps, 'runWorthiness').mockResolvedValue();
    vi.spyOn(flowSteps, 'waitForCi').mockResolvedValue({kind: 'green'});
  });

  test.each([
    ['Major', false],
    ['Critical', true],
  ] as const)(
    'settles a %s on the rerun, its PR review raising it again: %s',
    async (severity, isRaisedAgain) => {
      const park = await parkOf(severity);

      expect(stoppingFile(park).findings).toMatchObject([
        {number: 1, severity, summary: SUMMARY},
      ]);

      const effects = acceptAll(park);
      const state = emptyAuditState();
      const briefs: string[] = [];

      vi.spyOn(flowSteps, 'runPrReview').mockImplementation(async (context) =>
        isRaisedAgain ?
          addFindings(context, 'pr-review', [
            {file: 'src/a.ts', line: 3, severity, summary: SUMMARY},
          ])
        : []
      );

      // Resolving is what lets the driver publish clean.
      await auditFlow({
        // The challenger, the only model call, reads the accept in the brief.
        call: async () => {
          briefs.push(effects.files.get(`${FOLDER}/brief.md`) ?? '');

          return callResult({result: 'REFUTED: src/a.ts:3 accepted by design'});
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
      } as unknown as Parameters<typeof auditFlow>[0]);

      expect(state.accepted).toMatchObject([{finding: {summary: SUMMARY}}]);
      expect(state.findings.map(({outcome}) => outcome)).toEqual(
        isRaisedAgain ? ['refuted'] : []
      );
      expect(
        briefs.map((brief) =>
          brief.includes(`A person accepted this ${severity}`)
        )
      ).toEqual(isRaisedAgain ? [true] : []);
    }
  );
});
