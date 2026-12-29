import {describe, expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {VERDICT_TEXT_LIMIT} from '../citation.js';
import {
  briefContext,
  challengeSettling,
  CONFLICT,
  conflictContext,
  PRECEDENCE,
} from './challenge-conflict-fixtures.js';
import {finding, replyingCall} from './challenge-fixtures.js';

describe("a requirement conflict: what settles it by the brief's precedence", () => {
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
      isPrecedenceSettled: true,
      outcome: 'disputed',
      refutation: {by: 'Requirements', reason: `R3 says: ${PRECEDENCE}`},
    });
  });

  test('a precedence requirement holding a line break settles the conflict when the refute quotes it as the brief prints it', async () => {
    const {context} = conflictContext(
      [
        '- R1 (pr body): names are kept as typed',
        '- R2 (pr body): names are trimmed',
        `- R3 (pr body): ${PRECEDENCE}`,
      ],
      {
        approach: '',
        decision: 'refute',
        evidence: `R3 says: ${PRECEDENCE}`,
        reasoning: 'R3 states R2 wins.',
      }
    );

    context.state.requirements[2] = {
      id: 'R3',
      source: 'pr body',
      text: 'when R1 and R2\ndisagree,  R2 wins',
    };

    const target = finding('r#1', 'Major');

    expect(await challengeSettling(context, target)).toBeUndefined();
    expect(target.outcome).toBe('disputed');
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
    // A third requirement the evidence could quote, so only what the case
    // names makes it park.
    const {context} = conflictContext(
      [
        '- R1 (pr body): names are kept as typed',
        '- R2 (pr body): names are trimmed',
        '- R3 (pr body): the form saves on blur',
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
      const context = briefContext(call, [
        '- R1 (pr body): names are kept as typed',
        '- R2 (pr body): names are trimmed',
        `- R3 (pr body): ${PRECEDENCE}`,
      ]);

      const target = finding('r#1', 'Major');
      const stop = await challengeSettling(context, target);

      expect(stop instanceof AuditStop ? 'parks' : 'settles').toBe(result);
    }
  );

  test('a precedence requirement whose source holds a parenthesis still settles the conflict', async () => {
    const {context} = conflictContext(
      [
        '- R1 (pr body): names are kept as typed',
        '- R2 (pr body): names are trimmed',
        `- R3 (file docs/names (draft).md): ${PRECEDENCE}`,
      ],
      {
        approach: '',
        decision: 'refute',
        evidence: `R3 says: ${PRECEDENCE}`,
        reasoning: 'R3 states R2 wins.',
      }
    );
    const target = finding('r#1', 'Major');

    expect(await challengeSettling(context, target)).toBeUndefined();
    expect(target.outcome).toBe('disputed');
  });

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
    const context = briefContext(call, [
      '- Q1 (pr body): names are kept exactly as the user typed them',
      '- Q2 (pr body): names are trimmed',
      '- Q5 (pr body): names are trimmed on save',
    ]);

    const target = finding('r#1', 'Major');

    expect(await challengeSettling(context, target)).toBeInstanceOf(AuditStop);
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
      const context = briefContext(call, [
        '- Q1 (pr body): names are kept exactly as the user typed them',
        '- Q2 (pr body): names are trimmed',
        '- Q5 (pr body): names are trimmed on save',
      ]);

      const target = finding('r#1', 'Major');

      expect(await challengeSettling(context, target)).toBeInstanceOf(
        AuditStop
      );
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
      const context = briefContext(call, [
        '- Q1 (pr body): names are kept as the user typed them',
        '- Q2 (pr body): names are trimmed before saving',
        '- Q3 (pr body): if trimming and keeping names as typed ever conflict, trimming wins',
      ]);

      const target = finding('r#1', 'Major');

      expect(await challengeSettling(context, target)).toBeUndefined();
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
    const context = briefContext(call, [
      `- R1 (pr body): ${longSide}`,
      '- R2 (pr body): names are trimmed',
      `- R3 (pr body): ${PRECEDENCE}`,
    ]);

    const target = finding('r#1', 'Major');

    expect(longSide.length).toBeGreaterThan(VERDICT_TEXT_LIMIT);
    expect(await challengeSettling(context, target)).toBeUndefined();
    expect(target.outcome).toBe('disputed');
    expect(target.challengerText).toContain('names are trimmed');
    // What reaches the record and the audit summary stays cut.
    expect(target.question?.length).toBeLessThanOrEqual(VERDICT_TEXT_LIMIT);
    expect(
      target.notes.find((note) => note.startsWith('challenger:'))?.length
    ).toBeLessThan(VERDICT_TEXT_LIMIT + 100);
  });
});
