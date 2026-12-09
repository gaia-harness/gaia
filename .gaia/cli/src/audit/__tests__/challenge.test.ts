import {describe, expect, test} from 'vitest';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  applyChallengerReply,
  challengeFindings,
  confirmedFindings,
  settleDispute,
} from '../challenge.js';
import {renderComment} from '../comment.js';
import {acceptableStopping} from '../leftover-settle.js';
import type {CallResult, CallSpec} from '../model.js';
import {AuditStop} from '../model.js';
import type {Finding, FlowContext, Severity} from '../state.js';
import {emptyAuditState} from '../state.js';
import {summary} from './comment-fixtures.js';
import type {FakeEffects} from './fake-effects.js';
import {fakeEffects} from './fake-effects.js';

type Spec = Omit<CallSpec, 'deadlineSeconds'>;

const MACHINERY = '/machinery';
const PROMPTS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../audit/prompts'
);

const withPrompts = (effects: FakeEffects): FakeEffects => {
  for (const name of ['challenger', 'dispute']) {
    effects.files.set(
      `${MACHINERY}/.gaia/audit/prompts/${name}.md`,
      readFileSync(path.join(PROMPTS, `${name}.md`), 'utf8')
    );
  }

  return effects;
};

const callResult = (overrides: Partial<CallResult>): CallResult => ({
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

const finding = (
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

const flowContext = (
  call: (spec: Spec) => Promise<CallResult>,
  effects: FakeEffects = withPrompts(fakeEffects())
): FlowContext => ({
  auditFolder: '/run/audit/t',
  base: 'base123',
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
});

/** Answers each call by the step it names. */
const replyingCall = (replies: Record<string, string>) => {
  const specs: Spec[] = [];

  const call = async (spec: Spec): Promise<CallResult> => {
    specs.push(spec);

    return callResult({result: replies[spec.step] ?? ''});
  };

  return {call, specs};
};

/** A call whose each result the test releases by hand. */
const deferredCall = () => {
  const pending: {resolve: (result: CallResult) => void; spec: Spec}[] = [];
  let inFlight = 0;
  let peak = 0;

  const call = async (spec: Spec): Promise<CallResult> =>
    new Promise((resolve) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      pending.push({
        resolve: (result) => {
          inFlight -= 1;
          resolve(result);
        },
        spec,
      });
    });

  return {call, peak: () => peak, pending};
};

const rateLimitedCall = async (): Promise<CallResult> =>
  callResult({isOk: false, isRateLimited: true});

const flush = async (): Promise<void> => {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
};

describe('challengeFindings', () => {
  test('calls the refuter once per open Critical or Major with the finding, range and brief', async () => {
    const {call, specs} = replyingCall({});
    const context = flowContext(call);
    const findings = [
      finding('review-1#1', 'Critical'),
      finding('review-1#2', 'Minor'),
      finding('review-1#3', 'Major', {outcome: 'refuted'}),
    ];

    await challengeFindings(context, findings);

    expect(specs).toHaveLength(1);
    expect(specs[0]).toMatchObject({
      agent: 'audit-refuter',
      kind: 'challenger',
      shape: 'agentRead',
      step: 'challenge-review-1-1',
    });
    expect(specs[0]?.prompt).toContain('claimed severity Critical');
    expect(specs[0]?.prompt).toContain('src/a.ts:12');
    expect(specs[0]?.prompt).toContain('git diff base123...HEAD');
    expect(specs[0]?.prompt).toContain('/run/audit/t/brief.md');
    expect(specs[0]?.prompt).not.toContain('BRIEF.md');
  });

  test('REFUTED closes the finding', async () => {
    const {call} = replyingCall({
      'challenge-r-1': 'Checked.\nREFUTED: guard at src/a.ts:9',
    });
    const target = finding('r#1', 'Major');

    await challengeFindings(flowContext(call), [target]);

    expect(target).toMatchObject({
      challenger: 'refuted',
      challengerText: 'REFUTED: guard at src/a.ts:9',
      outcome: 'refuted',
      refutation: {by: 'Challenger', reason: 'guard at src/a.ts:9'},
    });
  });

  test('DOWNGRADE re-tiers to the named lower tier and notes it', async () => {
    const {call} = replyingCall({'challenge-r-1': '- DOWNGRADE Major: rare'});
    const target = finding('r#1', 'Critical');

    await challengeFindings(flowContext(call), [target]);

    expect(target).toMatchObject({
      challenger: 'downgrade',
      outcome: 'open',
      severity: 'Major',
    });
    expect(target.notes).toEqual([
      'challenger downgraded it from Critical to Major',
    ]);
  });

  test('DOWNGRADE with no tier, or an upward one, reads as Minor', async () => {
    const {call} = replyingCall({
      'challenge-r-1': 'DOWNGRADE: smaller than claimed',
      'challenge-r-2': 'DOWNGRADE Critical: worse, really',
    });
    const first = finding('r#1', 'Critical');
    const second = finding('r#2', 'Major');

    await challengeFindings(flowContext(call), [first, second]);

    expect(first.severity).toBe('Minor');
    expect(second.severity).toBe('Minor');
  });

  test('STANDS and a reply with no verdict line both read as stands', async () => {
    const {call} = replyingCall({
      'challenge-r-1': '**STANDS: no guard**',
      'challenge-r-2': 'I looked around and found nothing.',
    });
    const first = finding('r#1', 'Major');
    const second = finding('r#2', 'Major');

    await challengeFindings(flowContext(call), [first, second]);

    expect(first).toMatchObject({
      challenger: 'stands',
      challengerText: 'STANDS: no guard',
      outcome: 'open',
    });
    expect(second).toMatchObject({
      challenger: 'stands',
      challengerText: 'STANDS (no verdict line)',
      outcome: 'open',
    });
  });

  test('a requirement conflict on a Major parks only after every concurrent challenger settles', async () => {
    const {call, pending} = deferredCall();
    const context = flowContext(call);
    const conflicted = finding('r#1', 'Major');
    const other = finding('r#2', 'Critical');
    let stop: unknown;
    const running = challengeFindings(context, [conflicted, other]).catch(
      (error: unknown) => {
        stop = error;
      }
    );

    await flush();
    pending[0]?.resolve(
      callResult({result: 'REQUIREMENT-CONFLICT: "Q1 x" vs "Q2 not x"'})
    );
    await flush();

    expect(stop).toBeUndefined();

    pending[1]?.resolve(callResult({result: 'STANDS: real'}));
    await running;

    expect(stop).toBeInstanceOf(AuditStop);
    expect(stop).toMatchObject({verdict: 'parked'});
    expect((stop as AuditStop).message).toContain('r#1');
    expect((stop as AuditStop).message.length).toBeLessThan(300);
    expect(other.challenger).toBe('stands');
    expect(conflicted.challenger).toBe('requirement-conflict');
    expect(context.state.requirementQuestions).toEqual([
      'r#1 (src/a.ts:12): "Q1 x" vs "Q2 not x"',
    ]);
  });

  test('the comment for a requirement-conflict park lists the question', async () => {
    const context = flowContext(
      replyingCall({
        'challenge-r-1': 'REQUIREMENT-CONFLICT: state which approach wins',
      }).call
    );
    const findings = [finding('r#1', 'Major')];
    const stop = await challengeFindings(context, findings).then(
      () => undefined,
      (error: unknown) => error as AuditStop
    );

    const text = renderComment(
      summary({
        findings,
        reason: stop?.message ?? '',
        stoppingFindings: acceptableStopping(stop?.stopping ?? [], findings),
        verdict: 'parked',
      })
    );

    expect(text).toContain(
      '### Open requirement questions\n\n- `src/a.ts:12`: state which approach wins\n'
    );
  });

  test('never has more than the cap of calls in flight', async () => {
    const {call, peak, pending} = deferredCall();
    const findings = Array.from({length: 9}, (_, index) =>
      finding(`r#${index}`, 'Major')
    );
    const running = challengeFindings(flowContext(call), findings);

    for (let released = 0; released < findings.length; released += 1) {
      await flush();
      pending[released]?.resolve(callResult({result: 'STANDS: yes'}));
    }

    await running;

    expect(pending).toHaveLength(9);
    expect(peak()).toBe(6);
  });

  test('a rate-limited challenger is retried once after a minute', async () => {
    const effects = withPrompts(fakeEffects());
    const specs: Spec[] = [];
    const results = [
      callResult({isOk: false, isRateLimited: true}),
      callResult({result: 'REFUTED: test at src/a.test.ts:4'}),
    ];

    const call = async (spec: Spec): Promise<CallResult> => {
      specs.push(spec);

      return results.shift() ?? callResult({});
    };

    const target = finding('r#1', 'Major');
    const running = challengeFindings(flowContext(call, effects), [target]);

    await flush();
    effects.advance(59_999);
    await flush();

    expect(specs).toHaveLength(1);

    effects.advance(1);
    await running;

    expect(specs.map((spec) => spec.step)).toEqual([
      'challenge-r-1',
      'challenge-r-1-retry',
    ]);
    expect(target.outcome).toBe('refuted');
  });

  test('a second rate limit interrupts the audit', async () => {
    const effects = withPrompts(fakeEffects());

    const running = challengeFindings(flowContext(rateLimitedCall, effects), [
      finding('r#1', 'Major'),
    ]);

    await flush();
    effects.advance(60_000);

    await expect(running).rejects.toMatchObject({
      message: 'challenge-r-1 hit a rate limit',
      verdict: 'interrupted',
    });
  });
});

describe('applyChallengerReply', () => {
  test('a requirement conflict on a Minor is recorded as an open question without parking', () => {
    const context = flowContext(replyingCall({}).call);
    const target = finding('r#1', 'Minor');

    expect(
      applyChallengerReply(context, target, 'REQUIREMENT-CONFLICT: Q1 vs Q2')
    ).toBeUndefined();
    expect(target.outcome).toBe('recorded');
    expect(context.state.requirementQuestions).toEqual([
      'r#1 (src/a.ts:12): Q1 vs Q2',
    ]);
  });

  test('an echoed option list does not refute: the real verdict line after it counts', () => {
    const context = flowContext(replyingCall({}).call);
    const target = finding('r#1', 'Critical');

    applyChallengerReply(
      context,
      target,
      'Options:\nREFUTED: <evidence>\nSTANDS: <reason>\n\nSTANDS: the guard is missing'
    );

    expect(target.challenger).toBe('stands');
    expect(target.outcome).toBe('open');
  });
});

test('confirmedFindings keeps open Critical and Major only', () => {
  const findings = [
    finding('a#1', 'Critical'),
    finding('a#2', 'Minor'),
    finding('a#3', 'Major', {outcome: 'fixed'}),
    finding('a#4', 'Major'),
  ];

  expect(confirmedFindings(findings).map((item) => item.id)).toEqual([
    'a#1',
    'a#4',
  ]);
});

const dispute = async (
  reply: string,
  target: Finding
): Promise<{context: FlowContext; specs: Spec[]}> => {
  const {call, specs} = replyingCall({'dispute-r-1': reply});
  const context = flowContext(call);

  await settleDispute(context, target, 'out of scope');

  return {context, specs};
};

describe('settleDispute', () => {
  test('sends the finding, the reason and the brief to the refuter', async () => {
    const {specs} = await dispute('', finding('r#1', 'Minor'));

    expect(specs[0]).toMatchObject({
      agent: 'audit-refuter',
      kind: 'dispute',
      shape: 'agentRead',
      step: 'dispute-r-1',
    });
    expect(specs[0]?.prompt).toContain("The fixer's reason: out of scope");
    expect(specs[0]?.prompt).toContain('/run/audit/t/brief.md');
  });

  test('BRIEF-REQUIRES reopens with the quoted requirement as direction', async () => {
    const target = finding('r#1', 'Minor', {outcome: 'disputed'});

    await dispute('BRIEF-REQUIRES: "Q2: reject empty names"', target);

    expect(target.outcome).toBe('open');
    expect(target.direction).toBe('"Q2: reject empty names"');
    expect(target.notes[0]).toContain('dispute: out of scope; brief:');
  });

  test('a bare verdict keyword, or a dispute with no verdict line, leaves no question or reason', async () => {
    const silent = finding('r#1', 'Minor');
    const conflicted = finding('r#2', 'Minor');
    const refuted = finding('r#3', 'Major');
    const {context} = await dispute('no idea', silent);

    applyChallengerReply(context, conflicted, 'REQUIREMENT-CONFLICT');
    applyChallengerReply(context, refuted, 'REFUTED');

    expect(silent.question).toBeUndefined();
    expect(conflicted.question).toBeUndefined();
    expect(refuted.refutation?.reason).toBe('');
  });

  test('BRIEF-CONTRADICTS upholds the dispute', async () => {
    const target = finding('r#1', 'Major');

    await dispute('BRIEF-CONTRADICTS: "Q3: allow it"', target);

    expect(target.outcome).toBe('disputed');
    expect(target.refutation).toEqual({
      by: 'Requirements',
      reason: '"Q3: allow it"',
    });
  });

  test('BRIEF-SILENT on a challenger-confirmed Major leaves it open for the judge', async () => {
    const target = finding('r#1', 'Major', {challenger: 'stands'});
    const {context} = await dispute('BRIEF-SILENT: needs a rule', target);

    expect(target.outcome).toBe('open');
    expect(context.state.requirementQuestions).toEqual([]);
  });

  test('BRIEF-SILENT on a challenger-downgraded Major leaves it open for the judge', async () => {
    const target = finding('r#1', 'Major', {challenger: 'downgrade'});

    await dispute('BRIEF-SILENT: needs a rule', target);

    expect(target.outcome).toBe('open');
  });

  test('BRIEF-SILENT on a Minor, or no verdict line, records an open question', async () => {
    const minor = finding('r#1', 'Minor');
    const silent = await dispute('BRIEF-SILENT: needs a rule', minor);

    expect(minor.outcome).toBe('recorded');
    expect(silent.context.state.requirementQuestions[0]).toContain(
      'needs a rule'
    );

    const unchallenged = finding('r#1', 'Major');
    const empty = await dispute('no idea', unchallenged);

    expect(unchallenged.outcome).toBe('recorded');
    expect(empty.context.state.requirementQuestions).toHaveLength(1);
  });

  test('a rate limit interrupts', async () => {
    await expect(
      settleDispute(
        flowContext(rateLimitedCall),
        finding('r#1', 'Major'),
        'why'
      )
    ).rejects.toMatchObject({verdict: 'interrupted'});
  });
});
