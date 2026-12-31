import {beforeEach, expect, test, vi} from 'vitest';
import {auditFlow} from '../audit-flow.js';
import {carryBreaksOnce} from '../follow-up-run.js';
import type {FollowUp} from '../follow-up.js';
import {emptyAuditState} from '../state.js';
import {fakeEffects, ok} from './fake-effects.js';
import {finding} from './fix-world.js';
import {ownFixRun, recordAt} from './own-fix-world.js';
import {FOLDER, HEAD, isGh} from './publish-world.js';

const CLEAN = 'a'.repeat(40);
const script = vi.hoisted(
  (): {
    isSettled: boolean;
    kind: 'review' | 'settled';
    stages: string[];
  } => ({isSettled: true, kind: 'settled', stages: []})
);

vi.mock(import('../follow-up.js'), () => ({
  planFollowUp: () => ({
    followUp: {
      cleanHead: CLEAN,
      kind: script.kind,
      paths: [],
      seed: {route: 'default'},
    } as unknown as FollowUp,
    ok: true as const,
  }),
}));

vi.mock(import('../follow-up-flow.js'), async (importOriginal) => ({
  ...(await importOriginal()),
  settleByFollowUp: async ({briefFile, state}) => {
    script.stages.push(`check ${state.tier?.tier} brief:${briefFile !== ''}`);
    state.tier = undefined;

    return script.isSettled;
  },
}));

vi.mock(import('../suite.js'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireOwedSuite: async () => {
    script.stages.push('owed suite');
  },
}));

beforeEach(() => {
  script.stages = [];
});

const runAudit = async (): Promise<string> => {
  // An empty PR description and no captures, so no distiller call runs.
  const effects = fakeEffects({
    onRun: (call) =>
      isGh(call, 'pr', 'view') ?
        ok(JSON.stringify({body: '', closingIssuesReferences: []}))
      : undefined,
  });

  effects.files.set(
    '/machinery/.gaia/audit/prompts/review-brief.md',
    'Brief the review.'
  );

  try {
    await auditFlow({
      call: () => {
        throw new Error('no model call');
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
      state: emptyAuditState(),
    } as unknown as Parameters<typeof auditFlow>[0]);
    script.stages.push('ended');
  } catch (error) {
    // The normal rerun stops at a prompt no machinery here holds.
    script.stages.push(error instanceof Error ? error.message : 'unknown');
  }

  return effects.files.get(`${FOLDER}/events.jsonl`) ?? '';
};

test('a run settled without a review builds no brief and still owes the full suite', async () => {
  Object.assign(script, {isSettled: true, kind: 'settled'});

  const events = await runAudit();

  expect(script.stages).toEqual([
    'check settled brief:false',
    'owed suite',
    'ended',
  ]);
  expect(events).toContain('"stage":"tier","tier":"settled"');
  expect(events).not.toContain('brief-sources');
});

test('one review comes after the brief', async () => {
  Object.assign(script, {isSettled: true, kind: 'review'});
  await runAudit();

  expect(script.stages).toEqual([
    'check delta brief:true',
    'owed suite',
    'ended',
  ]);
});

test.each(['review', 'settled'] as const)(
  'a %s check that cannot settle the run hands it to the normal rerun once',
  async (kind) => {
    Object.assign(script, {isSettled: false, kind});

    const events = await runAudit();

    expect(script.stages).toHaveLength(2);
    expect(script.stages[1]).toContain('cannot read the review prompt');
    expect(events).toContain('"stage":"tier","tier":"full"');
    expect(events.split('brief-sources')).toHaveLength(2);
  }
);

test('the breaks an earlier fix left are carried in once, beside a CI failure the check left', () => {
  const run = ownFixRun({findings: []});
  const {context} = run;
  const carried = (): string[] =>
    context.state.findings.map(
      ({id, isCarriedIn = false}) => `${id} ${isCarriedIn}`
    );

  recordAt(run, context.preAuditHead);
  context.state.findings.push(finding({id: 'ci#1', source: 'ci'}));
  carryBreaksOnce(context);

  const once = ['ci#1 false', 'own-fix-review-1#1 true'];

  expect(carried()).toEqual(once);
  context.state.findings.push(finding({id: 'ci#2', source: 'ci'}));
  carryBreaksOnce(context);
  expect(carried()).toEqual([...once, 'ci#2 false']);
});
