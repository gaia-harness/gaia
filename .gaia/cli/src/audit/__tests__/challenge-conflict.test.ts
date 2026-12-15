import {describe, expect, test} from 'vitest';
import {matchingAccept} from '../accept.js';
import {challengeFindings} from '../challenge.js';
import type {JudgeRuling} from '../judge.js';
import {settleConflicts} from '../judge.js';
import {acceptableStopping} from '../leftover-settle.js';
import type {CallResult} from '../model.js';
import {AuditStop} from '../model.js';
import type {Finding} from '../state.js';
import type {Spec} from './challenge-fixtures.js';
import {
  finding,
  flowContext,
  flush,
  rateLimitedCall,
  replyingCall,
  withPrompts,
} from './challenge-fixtures.js';
import {fakeEffects} from './fake-effects.js';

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
  ])('a refute quoting %s parks', async (_name, evidence) => {
    const {context} = conflictContext(
      [
        '- R1 (pr body): names are kept as typed',
        '- R2 (pr body): names are trimmed',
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

  test.each([
    ['refute', 'disputed', undefined],
    ['redirect', 'open', 'trim the name before saving it'],
  ])(
    'a %s quoting a distilled precedence line that repeats neither side settles the conflict',
    async (decision, outcome, direction) => {
      const {call} = replyingCall({
        'challenge-r-1':
          'REQUIREMENT-CONFLICT: - Q1 (pr body): names are kept as the user typed them vs - Q2 (pr body): names are trimmed before saving',
        'judge-r-1': JSON.stringify({
          approach: direction ?? '',
          decision,
          evidence:
            'if trimming and keeping names as typed ever conflict, trimming wins',
          reasoning: 'Q3 settles it.',
        }),
      });
      const effects = withPrompts(fakeEffects());

      effects.files.set(
        '/run/audit/t/brief.md',
        brief([
          '- Q1 (pr body): names are kept as the user typed them',
          '- Q2 (pr body): names are trimmed before saving',
          '- Q3 (pr body): if trimming and keeping names as typed ever conflict, trimming wins',
        ])
      );

      const target = finding('r#1', 'Major');

      expect(
        await challengeSettling(flowContext(call, effects), target)
      ).toBeUndefined();
      expect(target.outcome).toBe(outcome);
      expect(target.direction).toBe(direction);
    }
  );

  test('a conflict line past the verdict text limit keeps both sides, so a precedence refute still settles', async () => {
    const longSide =
      `names are kept as the user typed them ${'and nothing else is done to them '.repeat(20)}`.trim();
    const {call} = replyingCall({
      'challenge-r-1': `REQUIREMENT-CONFLICT: - R1 (pr body): ${longSide} vs - R2 (pr body): names are trimmed`,
      'judge-r-1': JSON.stringify({
        approach: '',
        decision: 'refute',
        evidence: PRECEDENCE,
        reasoning: 'R3 says R2 wins.',
      }),
    });
    const effects = withPrompts(fakeEffects());

    effects.files.set(
      '/run/audit/t/brief.md',
      brief([
        `- R1 (pr body): ${longSide}`,
        '- R2 (pr body): names are trimmed',
        `- R3 (pr body): ${PRECEDENCE}`,
      ])
    );

    const target = finding('r#1', 'Major');

    expect(longSide.length).toBeGreaterThan(600);
    expect(
      await challengeSettling(flowContext(call, effects), target)
    ).toBeUndefined();
    expect(target.outcome).toBe('disputed');
  });

  test('a ruling the rate limit interrupts parks that conflict and every one after it unruled', async () => {
    const asked: string[] = [];

    const judge = async (
      _context: unknown,
      conflict: Finding
    ): Promise<JudgeRuling> => {
      asked.push(conflict.id);

      throw new AuditStop('interrupted', 'judge hit a rate limit');
    };
    const conflicts = ['r#1', 'r#2'].map((id) =>
      finding(id, 'Major', {challenger: 'requirement-conflict'})
    );

    const parking = await settleConflicts(
      flowContext(replyingCall({}).call),
      conflicts,
      {judge}
    );

    expect(parking).toEqual(conflicts);
    expect(asked).toEqual(['r#1']);
  });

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

  test.each(['Critical', 'Major'] as const)(
    'a security conflict a matching accept names is settled with no ruling: %s',
    async (severity) => {
      const {call, specs} = replyingCall({'challenge-security-1': CONFLICT});
      const context = flowContext(call);
      const target = finding('r#1', severity, {isSecurity: true});

      context.state.findings.push(target);
      context.state.everyAccept = [
        {finding: {...target, number: 1}, reason: 'intended'},
      ];

      expect(matchingAccept(context.state.everyAccept, target)).toBeDefined();
      expect(await challengeSettling(context, target)).toBeUndefined();
      expect(target.outcome).toBe('recorded');
      expect(specs.map((spec) => spec.step)).toEqual(['challenge-security-1']);
    }
  );

  test('a conflict park offers only its conflicts to accept', async () => {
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

    expect(
      acceptableStopping((stop as AuditStop).stopping, findings, {
        isConflictPark: context.state.isConflictPark,
      })
    ).toEqual([conflicted]);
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
