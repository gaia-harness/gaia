import {describe, expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {
  applyChallengerReply,
  challengeFindings,
  confirmedFindings,
} from '../challenge.js';
import {renderComment} from '../comment.js';
import {acceptableStopping} from '../leftover-settle.js';
import type {CallResult} from '../model.js';
import type {Spec} from './challenge-fixtures.js';
import {
  callResult,
  finding,
  flowContext,
  flush,
  rateLimitedCall,
  replyingCall,
  unruled,
  withPrompts,
} from './challenge-fixtures.js';
import {summary} from './comment-fixtures.js';
import type {FakeEffects} from './fake-effects.js';
import {fail, fakeEffects, ok} from './fake-effects.js';

// Makes src/a.ts a regular 20-line file at HEAD and any other path absent.
const withSourceFile = (effects: FakeEffects): FakeEffects => {
  const inner = effects.run;

  effects.run = (command, args, options) => {
    if (command === 'git' && args.includes('ls-tree')) {
      return args.at(-1) === 'src/a.ts' ?
          ok('100644 blob abc\tsrc/a.ts\n')
        : ok('');
    }

    return (
      command === 'git' && args.includes('cat-file') ?
        args.at(-1) === 'HEAD:src/a.ts' ?
          ok('line\n'.repeat(20))
        : fail('missing', 128)
      : inner(command, args, options)
    );
  };

  return effects;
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

describe('challengeFindings', () => {
  test('calls the refuter with the finding, range and brief, once per open Critical or Major no script settles', async () => {
    const {call, specs} = replyingCall({
      'challenge-review-1-1': 'STANDS: real',
    });
    const context = flowContext(call);
    const findings = [
      finding('review-1#1', 'Critical'),
      finding('review-1#2', 'Minor'),
      finding('review-1#3', 'Major', {outcome: 'refuted'}),
      finding('unread-test#1', 'Major', {source: 'unread-test'}),
    ];

    await challengeFindings(context, findings, unruled);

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

    await challengeFindings(flowContext(call), [target], unruled);

    expect(target).toMatchObject({
      challenger: 'refuted',
      challengerText: 'REFUTED: guard at src/a.ts:9',
      outcome: 'refuted',
      refutation: {by: 'Challenger', reason: 'guard at src/a.ts:9'},
    });
  });

  test('a required citation turns an uncited REFUTED into STANDS and keeps a cited one', async () => {
    const {call} = replyingCall({
      'challenge-r-1': 'REFUTED: that cannot happen',
      'challenge-r-2': 'REFUTED: guard at src/a.ts:9',
    });
    const uncited = finding('r#1', 'Major');
    const cited = finding('r#2', 'Major');

    await challengeFindings(
      flowContext(call, withSourceFile(withPrompts(fakeEffects()))),
      [uncited, cited],
      {...unruled, isCitationRequired: true}
    );

    expect(uncited).toMatchObject({challenger: 'stands', outcome: 'open'});
    expect(cited).toMatchObject({challenger: 'refuted', outcome: 'refuted'});
  });

  test.each([
    'REFUTED: guard at src/missing.ts:9',
    'REFUTED: guard at src/a.ts:500',
    'REFUTED: guard at src/a.ts:21',
    'REFUTED: guard at src/a.ts:0',
    'REFUTED: only talks to redis-host/db:6379',
    'REFUTED: see ~/.claude/hooks/x.sh:5',
  ])(
    'a required citation must resolve to a file and line at HEAD: %s',
    async (reply) => {
      const {call} = replyingCall({'challenge-r-1': reply});
      const target = finding('r#1', 'Major');

      await challengeFindings(
        flowContext(call, withSourceFile(withPrompts(fakeEffects()))),
        [target],
        {...unruled, isCitationRequired: true}
      );

      expect(target).toMatchObject({challenger: 'stands', outcome: 'open'});
    }
  );

  test('a required citation names a file and line, not a time or a port', async () => {
    const {call} = replyingCall({
      'challenge-r-1': 'REFUTED: only runs after 10:30 on localhost:8080',
    });
    const target = finding('r#1', 'Major');

    await challengeFindings(flowContext(call), [target], {
      ...unruled,
      isCitationRequired: true,
    });

    expect(target).toMatchObject({challenger: 'stands', outcome: 'open'});
  });

  test('a required citation does not take an IP:port, a domain:port or a version for a file:line', async () => {
    const {call} = replyingCall({
      'challenge-r-1': 'REFUTED: the hook only talks to 127.0.0.1:8080',
      'challenge-r-2': 'REFUTED: it only calls api.github.com:443',
      'challenge-r-3': 'REFUTED: fixed since v1.2:3',
    });
    const targets = [
      finding('r#1', 'Major'),
      finding('r#2', 'Major'),
      finding('r#3', 'Major'),
    ];

    await challengeFindings(flowContext(call), targets, {
      ...unruled,
      isCitationRequired: true,
    });

    for (const target of targets) {
      expect(target).toMatchObject({challenger: 'stands', outcome: 'open'});
    }
  });

  test('a requirement conflict nothing rules on parks naming the finding', async () => {
    const {call} = replyingCall({
      'challenge-r-1': 'REQUIREMENT-CONFLICT: every repair breaks the brief',
    });
    const target = finding('r#1', 'Major');
    const error: unknown = await challengeFindings(
      flowContext(call),
      [target],
      unruled
    ).catch((error_: unknown) => error_);

    expect(error).toBeInstanceOf(AuditStop);
    expect((error as AuditStop).stopping).toEqual([target]);
  });

  test('DOWNGRADE re-tiers to the named lower tier and notes it', async () => {
    const {call} = replyingCall({'challenge-r-1': '- DOWNGRADE Major: rare'});
    const target = finding('r#1', 'Critical');

    await challengeFindings(flowContext(call), [target], unruled);

    expect(target).toMatchObject({
      challenger: 'downgrade',
      outcome: 'open',
      severity: 'Major',
    });
    expect(target.notes).toEqual([
      'challenger downgraded it from Critical to Major',
    ]);
  });

  test('DOWNGRADE with no tier changes nothing, and an upward one reads as Minor', async () => {
    const {call} = replyingCall({
      'challenge-r-1': 'DOWNGRADE: smaller than claimed',
      'challenge-r-2': 'DOWNGRADE Critical: worse, really',
    });
    const first = finding('r#1', 'Critical');
    const second = finding('r#2', 'Major');

    await challengeFindings(flowContext(call), [first, second], unruled);

    expect(first.severity).toBe('Critical');
    expect(second.severity).toBe('Minor');
  });

  test('STANDS and a reply with no verdict line both read as stands', async () => {
    const {call} = replyingCall({
      'challenge-r-1': '**STANDS: no guard**',
      'challenge-r-2': 'I looked around and found nothing.',
    });
    const first = finding('r#1', 'Major');
    const second = finding('r#2', 'Major');

    await challengeFindings(flowContext(call), [first, second], unruled);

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
    const running = challengeFindings(
      context,
      [conflicted, other],
      unruled
    ).catch((error: unknown) => {
      stop = error;
    });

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
    expect(conflicted.question).toBe('"Q1 x" vs "Q2 not x"');
  });

  test('the summary for a requirement-conflict park lists the question', async () => {
    const context = flowContext(
      replyingCall({
        'challenge-r-1': 'REQUIREMENT-CONFLICT: state which approach wins',
      }).call
    );
    const findings = [finding('r#1', 'Major')];
    const stop = await challengeFindings(context, findings, unruled).then(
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

    expect(text).toContain('<br>Unsettled: state which approach wins.\n');
  });

  test('never has more than the cap of calls in flight', async () => {
    const {call, peak, pending} = deferredCall();
    const findings = Array.from({length: 9}, (_, index) =>
      finding(`r#${index}`, 'Major')
    );
    const running = challengeFindings(flowContext(call), findings, unruled);

    for (let released = 0; released < findings.length; released += 1) {
      await flush();
      pending[released]?.resolve(callResult({result: 'STANDS: yes'}));
    }

    await running;

    expect(pending).toHaveLength(9);
    expect(peak()).toBe(6);
  });

  test("a failed challenger call is retried once and the retry's verdict applies", async () => {
    const specs: Spec[] = [];
    const results = [
      callResult({isOk: false, result: 'partial: REFUTED: src/a.ts:9'}),
      callResult({result: 'STANDS: no guard'}),
    ];

    const call = async (spec: Spec): Promise<CallResult> => {
      specs.push(spec);

      return results.shift() ?? callResult({});
    };

    const target = finding('r#1', 'Major');

    await challengeFindings(flowContext(call), [target], unruled);

    expect(specs.map((spec) => spec.step)).toEqual([
      'challenge-r-1',
      'challenge-r-1-retry',
    ]);
    expect(target).toMatchObject({
      challenger: 'stands',
      challengerText: 'STANDS: no guard',
      outcome: 'open',
    });
  });

  test('challengers running at once are held to one clean tree', async () => {
    const effects = withPrompts(fakeEffects());
    const {run} = effects;
    const seen: (string | undefined)[] = [];
    let status = '';

    effects.run = (command, args, options) => {
      const answer = run(command, args, options);

      return args.includes('--porcelain') ?
          {...answer, stdout: status}
        : answer;
    };

    await challengeFindings(
      flowContext(async ({treeBefore}) => {
        seen.push(treeBefore);
        status = '?? left-by-another\n';

        return callResult({result: 'STANDS'});
      }, effects),
      [finding('r#1', 'Major'), finding('r#2', 'Major')],
      unruled
    );

    expect(seen).toHaveLength(2);
    expect(seen[0]).toBeDefined();
    expect(seen[1]).toBe(seen[0]);
    expect(seen[1]).not.toContain('left-by-another');
  });

  test('a challenger call whose own retry failed too is not tried again', async () => {
    const steps: string[] = [];
    const target = finding('r#1', 'Major');

    await challengeFindings(
      flowContext(async ({step}) => {
        steps.push(step);

        return callResult({isOk: false, isRetried: true, isTimedOut: true});
      }),
      [target],
      unruled
    );

    expect(steps).toEqual(['challenge-r-1']);
    expect(target).toMatchObject({
      challenger: 'not-challenged',
      outcome: 'open',
    });
  });

  test('a challenger call that fails twice leaves the finding open, marked not challenged', async () => {
    const results = [
      callResult({isOk: false, result: 'REFUTED: guard at src/a.ts:9'}),
      callResult({result: ''}),
    ];
    const target = finding('r#1', 'Major');

    await challengeFindings(
      flowContext(async () => results.shift() ?? callResult({})),
      [target],
      unruled
    );

    expect(target).toMatchObject({
      challenger: 'not-challenged',
      challengerText: 'not challenged: the challenger call failed twice',
      outcome: 'open',
    });
    expect(target.isChallenged).toBeUndefined();
    expect(confirmedFindings([target])).toEqual([target]);
  });

  test('a challenger still refused by a rate limit interrupts the audit', async () => {
    await expect(
      challengeFindings(
        flowContext(rateLimitedCall),
        [finding('r#1', 'Major')],
        unruled
      )
    ).rejects.toMatchObject({
      message: 'challenge-r-1 hit a rate limit',
      verdict: 'interrupted',
    });
  });
});

describe('applyChallengerReply', () => {
  test('a requirement conflict on a Minor is recorded as an open question without parking', () => {
    const context = flowContext(replyingCall({}).call);
    const target = finding('r#1', 'Minor');

    applyChallengerReply(context, target, 'REQUIREMENT-CONFLICT: Q1 vs Q2');

    expect(target.outcome).toBe('recorded');
    expect(target.question).toBe('Q1 vs Q2');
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
