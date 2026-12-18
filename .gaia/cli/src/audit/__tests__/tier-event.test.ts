import {expect, test, vi} from 'vitest';
import {auditFlow} from '../audit-flow.js';
import type {FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import type {TierPlan} from '../tier.js';
import {fakeEffects, ok} from './fake-effects.js';
import {finding} from './fix-world.js';
import {FOLDER, HEAD, isGh} from './publish-world.js';

const ANCESTOR = 'd'.repeat(40);
const planned = vi.hoisted((): {context?: FlowContext} => ({}));

vi.mock(import('../tier.js'), async (importOriginal) => ({
  ...(await importOriginal()),
  planTier: (context: FlowContext): TierPlan => {
    planned.context = context;

    return {
      ancestor: ANCESTOR,
      isSpecialistSeed: false,
      paths: ['src/a.ts'],
      priorFindings: [],
      reason: `changes since ${ANCESTOR.slice(0, 9)}`,
      tier: 'delta',
    };
  },
}));

const runToReview = async () => {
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

  return effects;
};

test('a narrow run records its tier, reason and ancestor on the tier stage event', async () => {
  const effects = await runToReview();

  expect(effects.files.get(`${FOLDER}/events.jsonl`)).toContain(
    `"reason":"changes since ${ANCESTOR.slice(0, 9)}","stage":"tier","tier":"delta","ancestor":"${ANCESTOR}"`
  );
});

test("every flow's context carries the stated design choices and the pull request's authorship", async () => {
  await runToReview();

  expect(planned.context?.designChoicesFile).toBe(
    `${FOLDER}/design-choices.md`
  );
  // A finding naming no file is authored, unless it is a final-gate repair.
  expect(planned.context?.isUnacceptedAuthored?.(finding({file: ''}))).toBe(
    true
  );
  expect(
    planned.context?.isUnacceptedAuthored?.(
      finding({file: '', source: 'final-gate'})
    )
  ).toBe(false);
});

test('the run log keeps what the brief was built from, which the comment no longer lists', async () => {
  const effects = await runToReview();
  const row = (effects.files.get(`${FOLDER}/events.jsonl`) ?? '')
    .split('\n')
    .filter((line) => line.includes('"kind":"brief-sources"'));

  expect(row).toHaveLength(1);
  expect(JSON.parse(row[0] ?? '{}')).toMatchObject({
    captureRows: 0,
    contextOnlyIssues: [],
    droppedRows: 0,
    issues: [],
    usedPrDescription: false,
  });
});
