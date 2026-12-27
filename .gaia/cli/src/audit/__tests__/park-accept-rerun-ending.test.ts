import {describe, expect, onTestFinished, test, vi} from 'vitest';
import {auditFlow} from '../audit-flow.js';
import {flowSteps} from '../flow-steps.js';
import {publishVerdict} from '../publish.js';
import {emptyAuditState} from '../state.js';
import {fakeEffects, ok} from './fake-effects.js';
import {
  BASE,
  github,
  parked,
  published,
  quietThreads,
  RECORDS,
  seedAccepts,
  STOPPING,
} from './park-accept-world.js';
import {contextFor, FOLDER, HEAD, isGh, summary} from './publish-world.js';

describe('accepts', () => {
  test('a rerun that accepts every finding of a park that cut the audit short ends only after the PR review, the final gate and the later stages', async () => {
    const ran: string[] = [];
    const unchanged = {
      after: HEAD,
      before: HEAD,
      heldOut: [],
      isCommitted: false,
    };

    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    vi.spyOn(flowSteps, 'runPrReview').mockImplementation(async () => {
      ran.push('PR review');

      return [];
    });
    vi.spyOn(flowSteps, 'challengeFindings').mockResolvedValue();
    vi.spyOn(flowSteps, 'repairFinalGate').mockImplementation(async () => {
      ran.push('final gate');

      return unchanged;
    });
    vi.spyOn(flowSteps, 'runProseCheck').mockImplementation(async () => {
      ran.push('prose check');

      return undefined;
    });
    vi.spyOn(flowSteps, 'runOracles').mockImplementation(async () => {
      ran.push('oracles');

      return '';
    });
    vi.spyOn(flowSteps, 'runWorthiness').mockImplementation(async () => {
      ran.push('worthiness');
    });
    vi.spyOn(flowSteps, 'waitForCi').mockImplementation(async () => {
      ran.push('CI wait');

      return {kind: 'green'};
    });

    // An empty PR description and no captures, so no distiller call runs.
    const effects = fakeEffects({
      onRun: (call) =>
        isGh(call, 'pr', 'view') ?
          ok(JSON.stringify({body: '', closingIssuesReferences: []}))
        : undefined,
    });

    effects.files.set(
      STOPPING,
      published({...parked, isEveryStageRun: false}).files.get(STOPPING) ?? ''
    );
    seedAccepts(effects, HEAD, [1, 2]);

    // Resolving is what lets the driver publish clean.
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
      state: emptyAuditState(),
      threads: quietThreads,
    } as unknown as Parameters<typeof auditFlow>[0]);

    expect(ran).toEqual([
      'PR review',
      'final gate',
      'prose check',
      'oracles',
      'worthiness',
      'CI wait',
    ]);
    // The planner never runs here: its own reasons would name a record or
    // the path classes, not the accept.
    expect(effects.files.get(`${FOLDER}/events.jsonl`)).toContain(
      '"reason":"the stages an accepted park cut short","stage":"tier","tier":"full"'
    );
  });

  test('an accept recorded after preflight read it does not end the run', async () => {
    // An empty PR description and no captures, so no distiller call runs.
    const effects = fakeEffects({
      onRun: (call) =>
        isGh(call, 'pr', 'view') ?
          ok(JSON.stringify({body: '', closingIssuesReferences: []}))
        : undefined,
    });

    effects.files.set(STOPPING, published(parked).files.get(STOPPING) ?? '');
    seedAccepts(effects, HEAD, [1, 2]);

    const state = emptyAuditState();

    // The run goes on to the review brief rather than ending on the accept.
    await expect(
      auditFlow({
        call: () => {
          throw new Error('stop here');
        },
        effects,
        options: {isSpecialist: false, mainRoot: '/main', pr: 12, root: '/x'},
        preflight: {
          auditFolder: FOLDER,
          base: 'b'.repeat(40),
          isEndedByAccept: false,
          machineryRoot: '/machinery',
          preAuditHead: HEAD,
          runFolder: '/main/.gaia/local/runs/feat/x',
        },
        state,
        threads: quietThreads,
      } as unknown as Parameters<typeof auditFlow>[0])
    ).rejects.toThrow('cannot read the review-brief prompt');

    expect(state.accepted).toEqual(emptyAuditState().accepted);
  });

  test('a rerun on the accepted head publishes clean with no model call, the accepts in the record and the comment', async () => {
    const effects = published(parked);

    seedAccepts(effects, HEAD, [1, 2]);

    const state = emptyAuditState();

    await auditFlow({
      call: () => {
        throw new Error('no model call may run');
      },
      effects,
      options: {
        isSpecialist: false,
        mainRoot: '/main',
        pr: 12,
        root: '/main/.claude/worktrees/x',
      },
      preflight: {
        auditFolder: FOLDER,
        base: 'b'.repeat(40),
        isEndedByAccept: true,
        machineryRoot: '/machinery',
        preAuditHead: HEAD,
        runFolder: '/main/.gaia/local/runs/feat/x',
      },
      state,
      threads: quietThreads,
    } as unknown as Parameters<typeof auditFlow>[0]);

    expect(state.accepted).toHaveLength(2);

    const cleared = fakeEffects({onRun: github});

    publishVerdict(
      contextFor(cleared),
      summary({accepted: state.accepted, verdict: 'clean'})
    );

    expect(
      JSON.parse(
        cleared.files.get(`${RECORDS}/record-${HEAD}.json`) ?? '{}'
      ) as unknown
    ).toMatchObject({
      accepted: [
        {id: 'review#1', reason: 'reason 1'},
        {id: 'review#2', reason: 'reason 2'},
      ],
      verdict: 'clean',
    });

    const comment = cleared.files.get(`${FOLDER}/pr-comment.md`) ?? '';

    expect(comment).toContain(
      '- 🔴 **Major** · the reader dereferences a null id.<br>Kept by decision\n'
    );
    expect(comment).toContain('\n  `src/a.ts:3`\n');
    expect(comment).toContain(
      'Kept by decision: a security finding (recorded locally).'
    );
    expect(comment).not.toContain('Run /gaia-residue');
    expect(comment).not.toContain('reason 1');
  });
});
