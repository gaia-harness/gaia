import {describe, expect, test} from 'vitest';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {judgeFinding} from '../judge.js';
import type {CallResult, CallSpec} from '../model.js';
import type {Finding, FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import {fakeEffects} from './fake-effects.js';

type Spec = Omit<CallSpec, 'deadlineSeconds'>;

const MACHINERY = '/machinery';
const JUDGE_PROMPT = readFileSync(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../../audit/prompts/judge.md'
  ),
  'utf8'
);

const callResult = (overrides: Partial<CallResult>): CallResult => ({
  isOk: true,
  isRateLimited: false,
  record: {
    cliCostUsd: 0,
    exitCode: 0,
    kind: 'judge',
    label: 'Test',
    model: 'opus',
    sessionId: 'j',
    step: 'judge',
    usageByModel: {},
    wallSeconds: 1,
  },
  result: '',
  structured: undefined,
  ...overrides,
});

const finding = (overrides: Partial<Finding> = {}): Finding => ({
  category: 'defect',
  challenger: 'stands',
  challengerText: 'STANDS: no guard',
  failureScenario: 'a null reaches it',
  file: 'src/a.ts',
  id: 'review-1#1',
  isSecurity: false,
  line: 12,
  notes: ['fixer: cannot_fix'],
  outcome: 'open',
  severity: 'Major',
  source: 'review-1',
  summary: 'crashes on null',
  ...overrides,
});

const judge = async (
  result: Partial<CallResult>,
  setup: (context: FlowContext) => void = () => {}
): Promise<{
  context: FlowContext;
  ruling: Awaited<ReturnType<typeof judgeFinding>>;
  specs: Spec[];
}> => {
  const specs: Spec[] = [];
  const effects = fakeEffects();

  effects.files.set(`${MACHINERY}/.gaia/audit/prompts/judge.md`, JUDGE_PROMPT);

  const context: FlowContext = {
    auditFolder: '/run/audit/t',
    base: 'base123',
    briefFile: '/run/audit/t/brief.md',
    call: async (spec) => {
      specs.push(spec);

      return callResult(result);
    },
    effects,
    hasRequirements: true,
    isMaintainerRepo: false,
    isUnattendedAutonomy: false,
    machineryRoot: MACHINERY,
    mainRoot: '/main',
    pr: 7,
    preAuditHead: 'head0',
    root: '/tree',
    runFolder: '/run',
    state: emptyAuditState(),
  };

  setup(context);

  const ruling = await judgeFinding(
    context,
    finding(),
    'standing after fix review 2'
  );

  return {context, ruling, specs};
};

const ruled = (decision: string, fields: object = {}): Partial<CallResult> => ({
  structured: {
    approach: '',
    decision,
    evidence: '',
    reasoning: 'because',
    ...fields,
  },
});

describe('judgeFinding', () => {
  test('makes one read-only Opus call with the finding, fixes, challenger, reviews and brief', async () => {
    const {specs} = await judge(ruled('park'), (context) => {
      context.state.fixes.push(
        {
          after: 'b2',
          before: 'b1',
          isCommitted: true,
          label: 'fix-1',
          outcome: 'committed',
          round: 1,
        },
        {
          after: 'b2',
          before: 'b2',
          isCommitted: false,
          label: 'fix-2',
          outcome: 'abandoned',
          round: 2,
        }
      );
      context.state.findings.push(
        finding({
          id: 'fix-review-1#1',
          source: 'fix-review-1',
          summary: 'new leak',
        }),
        finding({
          id: 'judge-redirect-F1-fix-review#1',
          source: 'judge-redirect-F1-fix-review',
          summary: 'redirected',
        }),
        finding({id: 'review-1#9', summary: 'round one only'})
      );
    });
    const [spec] = specs;

    expect(specs).toHaveLength(1);
    expect(spec).toMatchObject({
      kind: 'judge',
      model: 'opus',
      shape: 'readOnly',
      step: 'judge-review-1-1',
    });
    expect(spec?.jsonSchema).toMatchObject({
      properties: {decision: {enum: ['park', 'redirect', 'refute']}},
    });
    expect(spec?.prompt).toContain('standing after fix review 2');
    expect(spec?.prompt).toContain('"failure_scenario": "a null reaches it"');
    expect(spec?.prompt).toContain('b1..b2 (fix-1)');
    expect(spec?.prompt).not.toContain('fix-2');
    expect(spec?.prompt).toContain('STANDS: no guard');
    expect(spec?.prompt).toContain('new leak');
    expect(spec?.prompt).toContain('redirected');
    expect(spec?.prompt).not.toContain('round one only');
    expect(spec?.prompt).toContain('/run/audit/t/brief.md');
  });

  test('says none committed when no fix landed', async () => {
    const {specs} = await judge(ruled('park'));

    expect(specs[0]?.prompt).toContain('none committed');
  });

  test('refute with a file:line stands and is recorded', async () => {
    const {context, ruling} = await judge(
      ruled('refute', {evidence: 'guard at src/b.ts:40'})
    );

    expect(ruling).toMatchObject({asked: 'refute', decision: 'refute'});
    expect(context.state.rulings).toEqual([
      'Judge on review-1#1 (src/a.ts:12): refute (asked refute). because',
    ]);
  });

  test('refute citing a file with no extension stands', async () => {
    const {context, ruling} = await judge(
      ruled('refute', {evidence: 'guard at Makefile:12'})
    );

    expect(ruling).toMatchObject({asked: 'refute', decision: 'refute'});
    expect(context.state.rulings).toHaveLength(1);
  });

  test('refute without a file:line reads as park', async () => {
    const {context, ruling} = await judge(
      ruled('refute', {evidence: 'it is guarded somewhere'})
    );

    expect(ruling).toMatchObject({asked: 'refute', decision: 'park'});
    expect(context.state.rulings[0]).toContain(': park (asked refute).');
  });

  test('redirect with an approach stands; without one it reads as park', async () => {
    const kept = await judge(
      ruled('redirect', {approach: 'validate in the parser'})
    );
    const empty = await judge(ruled('redirect', {approach: '  '}));

    expect(kept.ruling).toMatchObject({
      approach: 'validate in the parser',
      decision: 'redirect',
    });
    expect(empty.ruling).toMatchObject({asked: 'redirect', decision: 'park'});
  });

  test('park stands', async () => {
    const {ruling} = await judge(ruled('park'));

    expect(ruling).toMatchObject({asked: 'park', decision: 'park'});
  });

  test('an unknown decision or unparseable output reads as park', async () => {
    const unknown = await judge(ruled('accept'));
    const garbled = await judge({result: 'I think it is fine.'});

    expect(unknown.ruling).toMatchObject({asked: 'accept', decision: 'park'});
    expect(garbled.ruling).toMatchObject({asked: 'none', decision: 'park'});
  });

  test('reads the ruling from the text when structured output is missing', async () => {
    const {ruling} = await judge({
      result:
        'Ruling: {"decision": "refute", "evidence": "test at src/a.test.ts:8", "reasoning": "covered"}',
    });

    expect(ruling).toMatchObject({decision: 'refute', reasoning: 'covered'});
  });

  test('cuts the reasoning in the ruling line', async () => {
    const {context} = await judge(ruled('park', {reasoning: 'x'.repeat(900)}));

    expect(context.state.rulings[0]).toMatch(/\(asked park\)\. x{600}$/);
  });

  test('a rate limit interrupts', async () => {
    await expect(
      judge({isOk: false, isRateLimited: true})
    ).rejects.toMatchObject({verdict: 'interrupted'});
  });
});
