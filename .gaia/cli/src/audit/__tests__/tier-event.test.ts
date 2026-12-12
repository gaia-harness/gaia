import {expect, test, vi} from 'vitest';
import {auditFlow} from '../audit-flow.js';
import {emptyAuditState} from '../state.js';
import type {TierPlan} from '../tier.js';
import {fakeEffects, ok} from './fake-effects.js';
import {FOLDER, HEAD, isGh} from './publish-world.js';

const ANCESTOR = 'd'.repeat(40);

vi.mock(import('../tier.js'), async (importOriginal) => ({
  ...(await importOriginal()),
  planTier: (): TierPlan => ({
    ancestor: ANCESTOR,
    isSpecialistSeed: false,
    paths: ['src/a.ts'],
    priorFindings: [],
    reason: `changes since ${ANCESTOR.slice(0, 9)}`,
    tier: 'delta',
  }),
}));

test('a narrow run records its tier, reason and ancestor on the tier stage event', async () => {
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

  // The run ends at the review prompt, which no machinery here holds; the
  // event is written before the review starts.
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
      state: emptyAuditState(),
    } as unknown as Parameters<typeof auditFlow>[0])
  ).rejects.toThrow('cannot read the review prompt');

  expect(effects.files.get(`${FOLDER}/events.jsonl`)).toContain(
    `"reason":"changes since ${ANCESTOR.slice(0, 9)}","stage":"tier","tier":"delta","ancestor":"${ANCESTOR}"`
  );
});
