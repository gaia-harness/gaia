import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {judgeFinding} from '../judge.js';
import type {CallResult, CallSpec} from '../model.js';
import type {Finding, FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import {fakeEffects} from './fake-effects.js';
import {withFilesAtHead} from './head-files.js';

export type Spec = Omit<CallSpec, 'deadlineSeconds'>;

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

export const finding = (overrides: Partial<Finding> = {}): Finding => ({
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

export const judge = async (
  result: Partial<CallResult>,
  setup: (context: FlowContext) => void = () => {},
  target: Finding = finding()
): Promise<{
  context: FlowContext;
  ruling: Awaited<ReturnType<typeof judgeFinding>>;
  specs: Spec[];
}> => {
  const specs: Spec[] = [];
  const effects = withFilesAtHead(fakeEffects(), [
    'Makefile',
    'src/a.test.ts',
    'src/b.ts',
  ]);

  effects.files.set(`${MACHINERY}/.gaia/audit/prompts/judge.md`, JUDGE_PROMPT);

  const context: FlowContext = {
    auditFolder: '/run/audit/t',
    base: 'base123',
    branch: 'feat/x',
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
    temporaryRoot: '/tmp-root',
  };

  setup(context);

  const ruling = await judgeFinding(
    context,
    target,
    'standing after fix review 2'
  );

  return {context, ruling, specs};
};

export const ruled = (
  decision: string,
  fields: object = {}
): Partial<CallResult> => ({
  structured: {
    approach: '',
    decision,
    evidence: '',
    reasoning: 'because',
    ...fields,
  },
});
