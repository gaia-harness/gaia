import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {CallResult, CallSpec} from '../model.js';
import type {Finding, FlowContext, Severity} from '../state.js';
import {emptyAuditState} from '../state.js';
import type {FakeEffects} from './fake-effects.js';
import {fakeEffects} from './fake-effects.js';

export type Spec = Omit<CallSpec, 'deadlineSeconds'>;

const MACHINERY = '/machinery';
const PROMPTS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../audit/prompts'
);

export const withPrompts = (effects: FakeEffects): FakeEffects => {
  for (const name of [
    'already-repaired',
    'challenger',
    'direction-check',
    'dispute',
    'judge',
  ]) {
    effects.files.set(
      `${MACHINERY}/.gaia/audit/prompts/${name}.md`,
      readFileSync(path.join(PROMPTS, `${name}.md`), 'utf8')
    );
  }

  return effects;
};

export const callResult = (overrides: Partial<CallResult>): CallResult => ({
  isOk: true,
  isRateLimited: false,
  record: {
    cliCostUsd: 0,
    exitCode: 0,
    kind: 'challenger',
    label: 'Test',
    model: 'agent:audit-refuter',
    sessionId: 's',
    step: 'challenge',
    usageByModel: {},
    wallSeconds: 1,
  },
  result: '',
  structured: undefined,
  ...overrides,
});

export const finding = (
  id: string,
  severity: Severity,
  overrides: Partial<Finding> = {}
): Finding => ({
  category: 'defect',
  failureScenario: 'a null reaches it',
  file: 'src/a.ts',
  id,
  isSecurity: false,
  line: 12,
  notes: [],
  outcome: 'open',
  severity,
  source: 'review-1',
  summary: 'crashes on null',
  ...overrides,
});

export const flowContext = (
  call: (spec: Spec) => Promise<CallResult>,
  effects: FakeEffects = withPrompts(fakeEffects())
): FlowContext => ({
  auditFolder: '/run/audit/t',
  base: 'base123',
  branch: 'feat/x',
  briefFile: '/run/audit/t/brief.md',
  call,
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
});

/** Answers each call by the step it names. */
export const replyingCall = (replies: Record<string, string>) => {
  const specs: Spec[] = [];

  const call = async (spec: Spec): Promise<CallResult> => {
    specs.push(spec);

    return callResult({result: replies[spec.step] ?? ''});
  };

  return {call, specs};
};

export const rateLimitedCall = async (): Promise<CallResult> =>
  callResult({isOk: false, isRateLimited: true});

/** Lets every queued promise callback run. */
export const flush = async (): Promise<void> => {
  // eslint-disable-next-line no-await-in-loop -- each await yields one microtask turn, and the turns must run in order
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
};

/** Challenge options whose conflict settlement rules on none, so every conflict parks. */
export const unruled = {
  settleConflicts: async (
    _context: FlowContext,
    conflicts: readonly Finding[]
  ): Promise<Finding[]> => [...conflicts],
};
