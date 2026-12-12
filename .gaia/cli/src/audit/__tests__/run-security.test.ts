import {describe, expect, test} from 'vitest';
import type {AuditSummary} from '../comment.js';
import {judgeFinding} from '../judge.js';
import {publishVerdict} from '../publish.js';
import {addFindings} from '../review.js';
import type {Finding, FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {fakeEffects, ok} from './fake-effects.js';
import {
  newWorld,
  scriptedCalls,
  flowContext as worldContext,
  worldEffects,
} from './fix-world.js';
import {contextFor, FOLDER, HEAD, isGh, summary} from './publish-world.js';

const RECORDS = '/main/.gaia/local/protected/audit';
const SEEN = `${RECORDS}/security-seen-12`;

const flowContext = (): FlowContext & {effects: FakeEffects} => {
  const effects = fakeEffects({onRun: () => ok(`${HEAD}\n`)});

  return {
    auditFolder: FOLDER,
    base: 'b'.repeat(40),
    briefFile: `${FOLDER}/brief.md`,
    call: async () => {
      throw new Error('no model call');
    },
    effects,
    hasRequirements: false,
    isMaintainerRepo: false,
    isUnattendedAutonomy: false,
    machineryRoot: '/machinery',
    mainRoot: '/main',
    pr: 12,
    preAuditHead: HEAD,
    root: '/tree',
    runFolder: '/main/.gaia/local/runs/feat/x',
    state: emptyAuditState(),
  };
};

// Every source a stage adds findings under: the code review, a fix review,
// the PR review, CI, the final gate, the prose check and a held-out security
// test.
const STAGES = [
  'review',
  'first-review',
  'fix-review-1',
  'pr-review',
  'ci',
  'final-gate',
  'prose-check',
  'security-test-1',
];

describe('a finding in a file holding this run security finding is security', () => {
  test.each(STAGES)(
    'the %s stage marks it whatever the reviewer flag said',
    (stage) => {
      const context = flowContext();

      addFindings(context, 'review', [
        {file: 'src/a.ts', security: true, summary: 'first'},
      ]);

      const [added] = addFindings(context, stage, [
        {file: 'src/a.ts', summary: 'the same issue, reported again'},
      ]);

      expect(added?.isSecurity).toBe(true);
    }
  );

  test('a finding in another file keeps its own flag', () => {
    const context = flowContext();

    addFindings(context, 'review', [
      {file: 'src/a.ts', security: true, summary: 'first'},
    ]);

    const [added] = addFindings(context, 'pr-review', [
      {file: 'src/b.ts', summary: 'unrelated'},
    ]);

    expect(added?.isSecurity).toBe(false);
  });

  test('a refuted security finding marks nothing', () => {
    const context = flowContext();

    addFindings(context, 'review', [
      {file: 'src/a.ts', security: true, summary: 'first'},
    ]);

    for (const raised of context.state.findings) raised.outcome = 'refuted';

    const [added] = addFindings(context, 'pr-review', [
      {file: 'src/a.ts', summary: 'again'},
    ]);

    expect(added?.isSecurity).toBe(false);
  });

  test('a security finding that names no file makes every finding security', () => {
    const context = flowContext();

    addFindings(context, 'review', [{security: true, summary: 'no file'}]);

    const [added] = addFindings(context, 'ci', [
      {file: 'src/z.ts', summary: 'anything'},
    ]);

    expect(added?.isSecurity).toBe(true);
  });

  test('two findings of one answer that share a file agree', () => {
    const context = flowContext();
    const added = addFindings(context, 'review', [
      {file: 'src/a.ts', summary: 'plain'},
      {file: 'src/a.ts', security: true, summary: 'flagged'},
    ]);

    expect(added.map((finding) => finding.isSecurity)).toEqual([true, true]);
  });
});

describe('a security finding added after one in the same file', () => {
  test('keeps the earlier finding out of the judge ruling', async () => {
    const context = worldContext(
      worldEffects(newWorld()),
      scriptedCalls([
        () => ({structured: {decision: 'park', reasoning: 'the open hole'}}),
      ]).call
    );
    const [earlier] = addFindings(context, 'review', [
      {file: 'src/a.ts', line: 12, summary: 'the earlier plain report'},
    ]);

    expect(earlier?.isSecurity).toBe(false);
    addFindings(context, 'fix-review-1', [
      {file: 'src/a.ts', security: true, summary: 'flagged'},
    ]);
    expect(earlier?.isSecurity).toBe(true);

    await judgeFinding(context, earlier!, 'still standing');

    expect(context.state.rulings).toEqual([
      'Judge on a security finding: park.',
    ]);
  });

  test.each(STAGES)(
    'raised by the %s stage, keeps the earlier findings out of the judge ruling',
    async (stage) => {
      const reasoning = 'the open hole';
      const context = worldContext(
        worldEffects(newWorld()),
        scriptedCalls([
          () => ({structured: {decision: 'park', reasoning}}),
          () => ({structured: {decision: 'park', reasoning}}),
        ]).call
      );
      const earlier = [
        ...addFindings(context, 'review', [
          {file: 'src/a.ts', line: 12, summary: 'the earlier plain report'},
        ]),
        ...addFindings(context, 'ci', [
          {file: 'src/a.ts', line: 40, summary: 'a second plain report'},
        ]),
      ];

      expect(earlier.map((finding) => finding.isSecurity)).toEqual([
        false,
        false,
      ]);
      addFindings(context, stage, [
        {file: 'src/a.ts', security: true, summary: 'flagged'},
      ]);
      expect(earlier.map((finding) => finding.isSecurity)).toEqual([
        true,
        true,
      ]);

      for (const finding of earlier) {
        await judgeFinding(context, finding, 'still standing');
      }

      expect(context.state.rulings).toEqual([
        'Judge on a security finding: park.',
        'Judge on a security finding: park.',
      ]);
    }
  );
});

describe('the pull request security marker', () => {
  test('a raised security finding writes it before anything publishes', () => {
    const context = flowContext();

    expect(context.effects.files.has(SEEN)).toBe(false);
    addFindings(context, 'review', [
      {file: 'src/a.ts', security: true, summary: 'first'},
    ]);

    expect(context.effects.files.has(SEEN)).toBe(true);
  });

  test('a run with no security finding writes none', () => {
    const context = flowContext();

    addFindings(context, 'review', [{file: 'src/a.ts', summary: 'plain'}]);

    expect(context.effects.files.has(SEEN)).toBe(false);
  });
});

const finding = (overrides: Partial<Finding>): Finding => ({
  category: 'defect',
  failureScenario: 'a failure',
  file: 'src/a.ts',
  id: 'review#1',
  isSecurity: false,
  line: 3,
  notes: [],
  outcome: 'recorded',
  severity: 'Minor',
  source: 'review',
  summary: 'a summary',
  ...overrides,
});

const github = (call: RunCall): ReturnType<typeof ok> | undefined => {
  if (isGh(call, 'repo', 'view')) return ok('o/r\n');

  if (isGh(call, 'pr', 'view')) return ok(`${HEAD}\n`);

  return undefined;
};

const published = (overrides: Partial<AuditSummary>): FakeEffects => {
  const effects = fakeEffects({onRun: github});

  publishVerdict(contextFor(effects), summary(overrides));

  return effects;
};

describe('the publish backstop keeps findings marked security out of the public summary', () => {
  test('a finding added before a security finding in its file is kept local', () => {
    const effects = published({
      findings: [
        finding({id: 'pr-review#1', summary: 'the earlier plain report'}),
        finding({id: 'review#2', isSecurity: true, summary: 'the flagged one'}),
      ],
      reason: 'a park',
      verdict: 'parked',
    });

    expect(effects.files.get(`${FOLDER}/pr-comment.md`)).not.toContain(
      'the earlier plain report'
    );
    expect(effects.files.get(`${RECORDS}/security-12.json`)).toContain(
      'the earlier plain report'
    );
  });

  test('with a security finding that names no file, no finding is published', () => {
    const effects = published({
      findings: [
        finding({file: 'src/b.ts', id: 'ci#1', summary: 'a plain CI note'}),
        finding({file: '', id: 'review#2', isSecurity: true}),
      ],
      reason: 'a park',
      verdict: 'parked',
    });

    expect(effects.files.get(`${FOLDER}/pr-comment.md`)).not.toContain(
      'a plain CI note'
    );
  });
});
