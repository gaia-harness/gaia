import {describe, expect, test} from 'vitest';
import {matchingAccept} from '../accept.js';
import {
  applyChallengerReply,
  challengeFindings,
  confirmedFindings,
} from '../challenge.js';
import {renderComment} from '../comment.js';
import type {JudgeRuling} from '../judge.js';
import {settleConflicts} from '../judge.js';
import {acceptableStopping} from '../leftover-settle.js';
import type {CallResult} from '../model.js';
import {AuditStop} from '../model.js';
import type {Finding} from '../state.js';
import type {Spec} from './challenge-fixtures.js';
import {
  callResult,
  finding,
  flowContext,
  rateLimitedCall,
  replyingCall,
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

const flush = async (): Promise<void> => {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
};

describe('challengeFindings', () => {
  test('calls the refuter once per open Critical or Major with the finding, range and brief', async () => {
    const {call, specs} = replyingCall({
      'challenge-review-1-1': 'STANDS: real',
    });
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
      {isCitationRequired: true}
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
        {isCitationRequired: true}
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
    const error: unknown = await challengeFindings(flowContext(call), [
      target,
    ]).catch((error_: unknown) => error_);

    expect(error).toBeInstanceOf(AuditStop);
    expect((error as AuditStop).stopping).toEqual([target]);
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
    expect(conflicted.question).toBe('"Q1 x" vs "Q2 not x"');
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

    await challengeFindings(flowContext(call), [target]);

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

  test('a challenger call that fails twice leaves the finding open, marked not challenged', async () => {
    const results = [
      callResult({isOk: false, result: 'REFUTED: guard at src/a.ts:9'}),
      callResult({result: ''}),
    ];
    const target = finding('r#1', 'Major');

    await challengeFindings(
      flowContext(async () => results.shift() ?? callResult({})),
      [target]
    );

    expect(target).toMatchObject({
      challenger: 'not-challenged',
      challengerText: 'not challenged: the challenger call failed twice',
      outcome: 'open',
    });
    expect(target.isChallenged).toBeUndefined();
    expect(confirmedFindings([target])).toEqual([target]);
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

const CONFLICT =
  'REQUIREMENT-CONFLICT: "R1: names are kept as typed" vs "R2: names are trimmed"';
const PRECEDENCE = 'when R1 and R2 disagree, R2 wins';

const brief = (lines: readonly string[]): string =>
  ['# Requirements', '', ...lines, ''].join('\n');

// Challenges `target` with the conflict settlement the flows pass.
const challengeSettling = async (
  context: ReturnType<typeof flowContext>,
  target: Finding
): Promise<unknown> =>
  challengeFindings(context, [target], {settleConflicts}).catch(
    (error: unknown) => error
  );

// A challenger that reports the conflict, a judge that replies `judgeReply`,
// and a brief listing `requirements`.
const conflictContext = (
  requirements: readonly string[],
  judgeReply: object
): {context: ReturnType<typeof flowContext>; specs: Spec[]} => {
  const {call, specs} = replyingCall({
    'challenge-r-1': CONFLICT,
    'judge-r-1': JSON.stringify(judgeReply),
  });
  const effects = withPrompts(fakeEffects());

  effects.files.set('/run/audit/t/brief.md', brief(requirements));

  return {context: flowContext(call, effects), specs};
};

describe('a requirement conflict on a Critical or Major', () => {
  test("goes to the judge, and a refute quoting the brief's precedence settles it with no park", async () => {
    const {context, specs} = conflictContext(
      [
        '- R1 (pr body): names are kept as typed',
        '- R2 (pr body): names are trimmed',
        `- R3 (pr body): ${PRECEDENCE}`,
      ],
      {
        approach: '',
        decision: 'refute',
        evidence: `R3 says: ${PRECEDENCE}`,
        reasoning: 'R3 states R2 wins, and any repair would break R2.',
      }
    );
    const target = finding('r#1', 'Major');

    expect(await challengeSettling(context, target)).toBeUndefined();
    expect(specs.map((spec) => spec.step)).toEqual([
      'challenge-r-1',
      'judge-r-1',
    ]);
    expect(specs[1]?.prompt).toContain(CONFLICT);
    expect(target).toMatchObject({
      outcome: 'disputed',
      refutation: {by: 'Requirements', reason: `R3 says: ${PRECEDENCE}`},
    });
  });

  test('a refute whose evidence quotes no line of the brief parks', async () => {
    const {context} = conflictContext(
      [
        '- R1 (pr body): names are kept as typed',
        '- R2 (pr body): names are trimmed',
      ],
      {
        approach: '',
        decision: 'refute',
        evidence: 'trimming plainly matters more',
        reasoning: 'R2 should win.',
      }
    );
    const target = finding('r#1', 'Major');
    const stop = await challengeSettling(context, target);

    expect(stop).toBeInstanceOf(AuditStop);
    expect((stop as AuditStop).stopping).toEqual([target]);
  });

  test.each([
    ['a heading of the brief', '# Requirements says R2 wins'],
    ['one of the two requirements that conflict', 'names are trimmed'],
    [
      'a third requirement that states no precedence',
      'the change leaves the rule file alone',
    ],
  ])('a refute quoting %s parks', async (_name, evidence) => {
    const {context} = conflictContext(
      [
        '- R1 (pr body): names are kept as typed',
        '- R2 (pr body): names are trimmed',
        '- R4 (pr body): the change leaves the rule file alone',
      ],
      {approach: '', decision: 'refute', evidence, reasoning: 'R2 wins.'}
    );
    const target = finding('r#1', 'Major');

    expect(await challengeSettling(context, target)).toBeInstanceOf(AuditStop);
    expect(target.outcome).toBe('open');
  });

  test.each([
    ['names are trimmed', 'parks'],
    [PRECEDENCE, 'settles'],
  ])(
    'with sides named only by id, a refute quoting %s %s',
    async (evidence, result) => {
      const {call} = replyingCall({
        'challenge-r-1': 'REQUIREMENT-CONFLICT: R1 vs R2',
        'judge-r-1': JSON.stringify({
          approach: '',
          decision: 'refute',
          evidence,
          reasoning: 'R2 wins.',
        }),
      });
      const effects = withPrompts(fakeEffects());

      effects.files.set(
        '/run/audit/t/brief.md',
        brief([
          '- R1 (pr body): names are kept as typed',
          '- R2 (pr body): names are trimmed',
          `- R3 (pr body): ${PRECEDENCE}`,
        ])
      );

      const target = finding('r#1', 'Major');
      const stop = await challengeSettling(flowContext(call, effects), target);

      expect(stop instanceof AuditStop ? 'parks' : 'settles').toBe(result);
    }
  );

  test('a requirement whose text sits inside a quoted side is not a side, so quoting the paraphrased side parks', async () => {
    const {call} = replyingCall({
      'challenge-r-1':
        'REQUIREMENT-CONFLICT: "names are trimmed on save" vs the keep-as-typed rule',
      'judge-r-1': JSON.stringify({
        approach: '',
        decision: 'refute',
        evidence: 'names are kept exactly as the user typed them',
        reasoning: 'Q1 wins.',
      }),
    });
    const effects = withPrompts(fakeEffects());

    effects.files.set(
      '/run/audit/t/brief.md',
      brief([
        '- Q1 (pr body): names are kept exactly as the user typed them',
        '- Q2 (pr body): names are trimmed',
        '- Q5 (pr body): names are trimmed on save',
      ])
    );

    const target = finding('r#1', 'Major');

    expect(
      await challengeSettling(flowContext(call, effects), target)
    ).toBeInstanceOf(AuditStop);
    expect(target.outcome).toBe('open');
  });

  test.each([
    ['the whole side', 'names are trimmed on save'],
    ['part of the side', 'Q5: names are trimmed'],
  ])(
    'a refute quoting %s parks, though a shorter requirement sits inside that side',
    async (_name, evidence) => {
      const {call} = replyingCall({
        'challenge-r-1':
          'REQUIREMENT-CONFLICT: - Q1 (pr body): names are kept exactly as the user typed them vs - Q5 (pr body): names are trimmed on save',
        'judge-r-1': JSON.stringify({
          approach: '',
          decision: 'refute',
          evidence,
          reasoning: 'Q5 wins.',
        }),
      });
      const effects = withPrompts(fakeEffects());

      effects.files.set(
        '/run/audit/t/brief.md',
        brief([
          '- Q1 (pr body): names are kept exactly as the user typed them',
          '- Q2 (pr body): names are trimmed',
          '- Q5 (pr body): names are trimmed on save',
        ])
      );

      const target = finding('r#1', 'Major');

      expect(
        await challengeSettling(flowContext(call, effects), target)
      ).toBeInstanceOf(AuditStop);
      expect(target.outcome).toBe('open');
    }
  );

  test('rules on one conflict at a time', async () => {
    let inFlight = 0;
    let peak = 0;

    const judge = async (): Promise<JudgeRuling> => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await flush();
      inFlight -= 1;

      return {
        approach: '',
        asked: 'park',
        decision: 'park',
        evidence: '',
        reasoning: '',
      };
    };
    const conflicts = ['r#1', 'r#2', 'r#3'].map((id) =>
      finding(id, 'Major', {challenger: 'requirement-conflict'})
    );

    const parking = await settleConflicts(
      flowContext(replyingCall({}).call),
      conflicts,
      {judge}
    );

    expect(parking).toEqual(conflicts);
    expect(peak).toBe(1);
  });

  test.each([
    [PRECEDENCE, 'trim the name before saving it', 'fix'],
    ['', undefined, 'park'],
  ])(
    'a redirect quoting "%s" sets direction %s and ends in %s',
    async (evidence, direction, result) => {
      const {context} = conflictContext(
        [
          '- R1 (pr body): names are kept as typed',
          '- R2 (pr body): names are trimmed',
          `- R3 (pr body): ${PRECEDENCE}`,
        ],
        {
          approach: 'trim the name before saving it',
          decision: 'redirect',
          evidence,
          reasoning: 'R2 wins and the finding rests on R2.',
        }
      );
      const target = finding('r#1', 'Major');
      const stop = await challengeSettling(context, target);

      expect(stop instanceof AuditStop ? 'park' : 'fix').toBe(result);
      expect(target.outcome).toBe('open');
      expect(target.direction).toBe(direction);
    }
  );

  test('an accepted conflict stays settled when another challenger is interrupted', async () => {
    const conflicting = replyingCall({'challenge-r-1': CONFLICT});
    const call = async (spec: Spec): Promise<CallResult> =>
      spec.step === 'challenge-r-1' ?
        conflicting.call(spec)
      : rateLimitedCall();
    const effects = withPrompts(fakeEffects());
    const context = flowContext(call, effects);
    const accepted = finding('r#1', 'Major');

    context.state.everyAccept = [
      {finding: {...accepted, number: 1}, reason: 'intended'},
    ];

    const running = challengeFindings(
      context,
      [accepted, finding('r#2', 'Major', {summary: 'another defect'})],
      {settleConflicts}
    ).catch((error: unknown) => error);

    await flush();
    effects.advance(60_000);

    expect(await running).toMatchObject({verdict: 'interrupted'});
    expect(accepted.outcome).toBe('recorded');
  });

  test('an accepted security conflict still parks', async () => {
    const {call} = replyingCall({'challenge-security-1': CONFLICT});
    const context = flowContext(call);
    const target = finding('r#1', 'Major', {isSecurity: true});

    context.state.findings.push(target);
    context.state.everyAccept = [
      {finding: {...target, number: 1}, reason: 'intended'},
    ];

    const stop = await challengeSettling(context, target);

    expect(stop).toBeInstanceOf(AuditStop);
    expect((stop as AuditStop).stopping).toEqual([target]);
    expect(target.outcome).toBe('open');
  });

  test.each(['Critical', 'Major'] as const)(
    'a security conflict a matching accept names parks unruled: %s',
    async (severity) => {
      const {call, specs} = replyingCall({'challenge-security-1': CONFLICT});
      const context = flowContext(call);
      const target = finding('r#1', severity, {isSecurity: true});

      context.state.findings.push(target);
      context.state.everyAccept = [
        {finding: {...target, number: 1}, reason: 'intended'},
      ];

      expect(matchingAccept(context.state.everyAccept, target)).toBeDefined();

      const stop = await challengeSettling(context, target);

      expect(stop).toBeInstanceOf(AuditStop);
      expect(stop).toMatchObject({verdict: 'parked'});
      expect((stop as AuditStop).stopping).toEqual([target]);
      expect(target.outcome).toBe('open');
      expect(specs.map((spec) => spec.step)).toEqual(['challenge-security-1']);
    }
  );

  test('a conflict park offers only its conflicts to accept, not a standing finding no fix tried', async () => {
    const {call} = replyingCall({
      'challenge-r-1': CONFLICT,
      'challenge-r-2': 'STANDS: real',
    });
    const context = flowContext(call);
    const conflicted = finding('r#1', 'Major');
    const standing = finding('r#2', 'Critical');
    const findings = [conflicted, standing];
    const stop = await challengeFindings(context, findings).catch(
      (error: unknown) => error
    );

    expect(acceptableStopping((stop as AuditStop).stopping, findings)).toEqual([
      conflicted,
    ]);
  });

  test('with no stated precedence it parks on a numbered stopping entry an accept clears on the same head', async () => {
    const requirements = [
      '- R1 (pr body): names are kept as typed',
      '- R2 (pr body): names are trimmed',
    ];
    const park = {
      approach: '',
      decision: 'park',
      evidence: '',
      reasoning: 'Nothing says which wins.',
    };
    const parked = conflictContext(requirements, park);
    const target = finding('r#1', 'Major');
    const stop = await challengeSettling(parked.context, target);

    expect(stop).toBeInstanceOf(AuditStop);
    expect(stop).toMatchObject({verdict: 'parked'});

    const [stopping] = acceptableStopping((stop as AuditStop).stopping, [
      target,
    ]);

    expect(stopping).toBe(target);

    const rerun = conflictContext(requirements, park);
    const again = finding('r#1', 'Major');

    rerun.context.state.everyAccept = [
      {
        finding: {...target, number: 1},
        reason: 'R1 is the intended behavior',
      },
    ];

    expect(await challengeSettling(rerun.context, again)).toBeUndefined();
    expect(again.outcome).toBe('recorded');
    expect(rerun.specs.map((spec) => spec.step)).toEqual(['challenge-r-1']);
  });

  test('on a security finding it parks with no ruling', async () => {
    const {call, specs} = replyingCall({'challenge-security-1': CONFLICT});
    const context = flowContext(call);
    const target = finding('r#1', 'Major', {isSecurity: true});

    context.state.findings.push(target);

    const stop = await challengeSettling(context, target);

    expect(stop).toBeInstanceOf(AuditStop);
    expect((stop as AuditStop).stopping).toEqual([target]);
    expect(specs.map((spec) => spec.step)).toEqual(['challenge-security-1']);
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
