import {describe, expect, test} from 'vitest';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {judgeMinors} from '../judge-minors.js';
import type {CallResult} from '../model.js';
import type {FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import {fakeEffects} from './fake-effects.js';
import {finding} from './fix-world.js';
import {withFilesAtHead} from './head-files.js';

const MACHINERY = '/machinery';
const PROMPT = readFileSync(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../../audit/prompts/judge-minors.md'
  ),
  'utf8'
);

const MINORS = [
  finding({id: 'review#1', severity: 'Minor'}),
  finding({id: 'review#2', severity: 'Minor'}),
];

const ruleOn = async (
  reply: Partial<CallResult>
): Promise<{context: FlowContext; ruled: Record<string, string>}> => {
  const effects = withFilesAtHead(fakeEffects(), ['src/a.ts']);

  effects.files.set(`${MACHINERY}/.gaia/audit/prompts/judge-minors.md`, PROMPT);

  const context: FlowContext = {
    auditFolder: '/run/audit/t',
    base: 'base123',
    briefFile: '/run/audit/t/brief.md',
    call: async () => ({
      isOk: true,
      isRateLimited: false,
      record: {
        cliCostUsd: 0,
        exitCode: 0,
        kind: 'judge',
        label: 'Test',
        model: 'opus',
        sessionId: 'j',
        step: 'judge-minors',
        usageByModel: {},
        wallSeconds: 1,
      },
      result: '',
      structured: undefined,
      ...reply,
    }),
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
  const rulings = await judgeMinors(context, MINORS);

  return {
    context,
    ruled: Object.fromEntries(
      rulings.map(({decision, finding: {id}}) => [id, decision])
    ),
  };
};

const ruling = (
  id: string,
  decision: string,
  {approach = '', evidence = ''} = {}
) => ({
  approach,
  decision,
  evidence,
  id,
  reasoning: 'because.',
});

describe('judgeMinors', () => {
  test('rules on each finding it names, in one call, and records each ruling', async () => {
    const {context, ruled} = await ruleOn({
      structured: {
        rulings: [
          ruling('review#1', 'defer-edge'),
          ruling('review#2', 'redirect', {approach: 'another way'}),
          ruling('review#9', 'defer-design'),
        ],
      },
    });

    expect(ruled).toEqual({'review#1': 'defer-edge', 'review#2': 'redirect'});
    expect(context.state.rulings.map(({findingId}) => findingId)).toEqual([
      'review#1',
      'review#2',
    ]);
  });

  test('an out-of-model ruling with no file:line the driver can resolve is no ruling', async () => {
    const {ruled} = await ruleOn({
      structured: {
        rulings: [
          ruling('review#1', 'out-of-model', {evidence: 'nowhere.ts:3'}),
          ruling('review#2', 'out-of-model'),
        ],
      },
    });

    expect(ruled).toEqual({});
  });

  test('a redirect with no approach is no ruling', async () => {
    const {ruled} = await ruleOn({
      structured: {
        rulings: [
          ruling('review#1', 'redirect'),
          ruling('review#2', 'redirect', {approach: ' '}),
        ],
      },
    });

    expect(ruled).toEqual({});
  });

  test('a failed call rules on none, whatever it returned', async () => {
    const {ruled} = await ruleOn({
      isOk: false,
      structured: {rulings: [ruling('review#1', 'defer-edge')]},
    });

    expect(ruled).toEqual({});
  });
});
