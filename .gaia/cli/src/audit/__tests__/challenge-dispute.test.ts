import {describe, expect, test} from 'vitest';
import {settleDispute} from '../brief-dispute.js';
import {applyChallengerReply} from '../challenge.js';
import type {Finding, FlowContext} from '../state.js';
import type {Spec} from './challenge-fixtures.js';
import {
  callResult,
  finding,
  flowContext,
  rateLimitedCall,
  replyingCall,
} from './challenge-fixtures.js';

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
    expect(specs[0]?.prompt).toContain(
      'Why it is asked: the fixer declined to repair it: out of scope'
    );
    expect(specs[0]?.prompt).toContain('/run/audit/t/brief.md');
  });

  test('BRIEF-REQUIRES reopens with the quoted requirement as direction', async () => {
    const target = finding('r#1', 'Minor', {outcome: 'disputed'});

    await dispute('BRIEF-REQUIRES: "Q2: reject empty names"', target);

    expect(target.outcome).toBe('open');
    expect(target.direction).toBe('"Q2: reject empty names"');
    expect(target.notes[0]).toContain('dispute: out of scope; brief:');
  });

  test.each([
    ['\nFIX-FILES: ["src/b.ts"]', ['src/b.ts']],
    ['\n- `FIX-FILES: ["src/b.ts"]`', ['src/b.ts']],
    ['', undefined],
    ['\nFIX-FILES: src/b.ts', undefined],
    [
      '\nFIX-FILES: ["<path>", "<path>"]\nFIX-FILES: ["src/b.ts"]',
      ['src/b.ts'],
    ],
    ['\n**FIX-FILES**: ["src/b.ts"]', ['src/b.ts']],
    ['\n`FIX-FILES`: ["src/b.ts"]', ['src/b.ts']],
    [
      '\n**FIX-FILES:** [\n  "app/[id].ts",\n  "src/b.ts"\n]',
      ['app/[id].ts', 'src/b.ts'],
    ],
  ])(
    'BRIEF-REQUIRES replaces the listed files with its own: %j',
    async (line, fixFiles) => {
      const target = finding('r#1', 'Minor', {fixFiles: ['src/old.ts']});

      await dispute(`BRIEF-REQUIRES: "Q2: reject empty names"${line}`, target);

      expect(target.direction).toBe('"Q2: reject empty names"');
      expect(target.fixFiles).toEqual(fixFiles);
    }
  );

  test('BRIEF-SILENT keeps the files the reviewer listed', async () => {
    const target = finding('r#1', 'Major', {
      challenger: 'stands',
      fixFiles: ['src/old.ts'],
    });

    await dispute('BRIEF-SILENT: needs a rule', target);

    expect(target.fixFiles).toEqual(['src/old.ts']);
  });

  test('a bare verdict keyword, or a dispute with no verdict line, leaves no question or reason', async () => {
    const silent = finding('r#1', 'Minor');
    const conflicted = finding('r#2', 'Minor');
    const refuted = finding('r#3', 'Major');
    const {context} = await dispute('no idea', silent);

    applyChallengerReply(context, conflicted, 'REQUIREMENT-CONFLICT:');
    applyChallengerReply(context, refuted, 'REFUTED:');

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
    expect(target.isPrecedenceSettled).toBeUndefined();
  });

  test("BRIEF-CONTRADICTS leaves open a conflict the judge redirected by the brief's precedence", async () => {
    const target = finding('r#1', 'Major', {
      challenger: 'requirement-conflict',
      direction: 'trim the name before saving it',
      isJudgeRedirected: true,
    });

    await dispute('BRIEF-CONTRADICTS: "R1: names are kept as typed"', target);

    expect(target.outcome).toBe('open');
    expect(target.refutation).toBeUndefined();
    expect(target.direction).toBe('trim the name before saving it');
  });

  test('BRIEF-CONTRADICTS disputes a conflict whose direction an earlier dispute set, not the judge', async () => {
    const target = finding('r#1', 'Major', {
      challenger: 'requirement-conflict',
    });

    await dispute('BRIEF-REQUIRES: "R2: trim names"', target);
    await dispute('BRIEF-CONTRADICTS: "R1: names are kept as typed"', target);

    expect(target.outcome).toBe('disputed');
    expect(target.refutation?.by).toBe('Requirements');
  });

  test('BRIEF-SILENT on a challenger-confirmed Major leaves it open for the judge', async () => {
    const target = finding('r#1', 'Major', {challenger: 'stands'});

    await dispute('BRIEF-SILENT: needs a rule', target);

    expect(target.outcome).toBe('open');
    expect(target.question).toBeUndefined();
  });

  test.each(['not-challenged', 'requirement-conflict'] as const)(
    'BRIEF-SILENT on a %s Major leaves it open',
    async (challenger) => {
      const target = finding('r#1', 'Major', {challenger});

      await dispute('BRIEF-SILENT: needs a rule', target);

      expect(target.outcome).toBe('open');
    }
  );

  test('BRIEF-SILENT on a challenger-downgraded Major leaves it open for the judge', async () => {
    const target = finding('r#1', 'Major', {challenger: 'downgrade'});

    await dispute('BRIEF-SILENT: needs a rule', target);

    expect(target.outcome).toBe('open');
  });

  test('BRIEF-SILENT on a Minor, or no verdict line, records the open question', async () => {
    const minor = finding('r#1', 'Minor');

    await dispute('BRIEF-SILENT: needs a rule', minor);

    expect(minor.outcome).toBe('recorded');
    expect(minor.question).toContain('needs a rule');

    const unchallenged = finding('r#1', 'Major');

    await dispute('no idea', unchallenged);

    expect(unchallenged.outcome).toBe('recorded');
  });

  test.each([
    ['says so', 'I have to pick the verdict line.BRIEF-SILENT: no rule'],
    ['gives no verdict', 'no idea'],
    ['fails', ''],
  ])(
    'a claimed requirement is taken back when the dispute %s',
    async (_name, reply) => {
      const target = finding('r#1', 'Minor', {
        requirement: {id: 'Q2', text: 'Reject empty names.'},
      });

      await dispute(reply, target);

      expect(target.outcome).toBe('recorded');
      expect(target.requirement).toBeUndefined();
    }
  );

  test('a requirement an earlier check admitted survives a dispute with no verdict', async () => {
    const requirement = {id: 'Q2', text: 'Reject empty names.'};
    const target = finding('r#1', 'Minor', {
      admittedAs: 'requirement',
      requirement,
    });

    await dispute('no idea', target);

    expect(target.requirement).toEqual(requirement);
  });

  test.each([
    {isKept: true, isRequirementUnchecked: false, state: 'confirmed'},
    {isKept: false, isRequirementUnchecked: true, state: 'never answered'},
  ])(
    "a break's claim that a check $state is kept after a dispute with no verdict: $isKept",
    async ({isKept, isRequirementUnchecked}) => {
      const requirement = {id: 'Q2', text: 'Reject empty names.'};
      const target = finding('r#1', 'Minor', {
        admittedAs: 'fix-break',
        isRequirementUnchecked,
        requirement,
      });

      await dispute('no idea', target);

      expect(target.requirement).toEqual(isKept ? requirement : undefined);
      expect(target.isRequirementRejected).toBe(isKept ? undefined : true);
    }
  );

  test("a break an audit's own fix made stays marked when the brief is silent on it", async () => {
    const target = finding('r#1', 'Minor', {admittedAs: 'fix-break'});

    await dispute('BRIEF-SILENT', target);

    expect(target.outcome).toBe('recorded');
    expect(target.admittedAs).toBe('fix-break');
  });

  test('a rate limit interrupts', async () => {
    const running = settleDispute(
      flowContext(rateLimitedCall),
      finding('r#1', 'Major'),
      'why'
    );

    await expect(running).rejects.toMatchObject({verdict: 'interrupted'});
  });

  test('a dispute call that fails once is retried and its second verdict applies', async () => {
    const results = [
      callResult({isOk: false, result: 'BRIEF-CONTRADICTS: "allow it"'}),
      callResult({result: 'BRIEF-SILENT: needs a rule'}),
    ];
    const target = finding('r#1', 'Major', {
      challenger: 'stands',
      outcome: 'disputed',
    });

    await settleDispute(
      flowContext(async () => results.shift() ?? callResult({})),
      target,
      'out of scope'
    );

    expect(target.outcome).toBe('open');
    expect(target.refutation).toBeUndefined();
  });

  test.each([
    ['Major', 'open'],
    ['Minor', 'recorded'],
  ] as const)(
    'a dispute call that fails twice is no verdict: a %s is left %s and marked not settled',
    async (severity, outcome) => {
      const results = [
        callResult({isOk: false, result: 'BRIEF-CONTRADICTS: "allow it"'}),
        callResult({result: ''}),
      ];
      const target = finding('r#1', severity, {outcome: 'disputed'});

      await settleDispute(
        flowContext(async () => results.shift() ?? callResult({})),
        target,
        'out of scope'
      );

      expect(target.outcome).toBe(outcome);
      expect(target.refutation).toBeUndefined();
      expect(target.question).toBeUndefined();
      expect(target.notes).toEqual([
        'dispute: out of scope; brief: not settled: the dispute call failed twice',
      ]);
    }
  );

  const REPAIRED_CLAIM = 'already-repaired: src/a.ts:9 rejects it';

  test.each(['Minor', 'Major'] as const)(
    'a %s the fixer calls already repaired ends fixed once a second model confirms it in the code',
    async (severity) => {
      const {call, specs} = replyingCall({
        'dispute-r-1': 'BRIEF-REQUIRES: "Q2: reject empty names"',
        'repaired-r-1': 'REPAIRED: src/a.ts:9 returns before the null is read',
      });
      const target = finding('r#1', severity, {challenger: 'stands'});

      await settleDispute(flowContext(call), target, REPAIRED_CLAIM);

      expect(target.outcome).toBe('fixed');
      expect(specs.map(({step}) => step)).toEqual(['repaired-r-1']);
      expect(specs[0]?.prompt).toContain('a null reaches it');
    }
  );

  test.each([
    ['rejects it', 'STILL-POSSIBLE: src/a.ts:12 still reads it'],
    ['cites no line', 'REPAIRED: it looks fine now'],
    ['gives no verdict', 'no idea'],
    ['fails twice', ''],
  ])(
    'a Major the fixer calls already repaired is settled against the brief when the check %s',
    async (_name, reply) => {
      const {call, specs} = replyingCall({
        'dispute-r-1': 'BRIEF-REQUIRES: "Q2: reject empty names"',
        'repaired-r-1': reply,
      });
      const target = finding('r#1', 'Major', {challenger: 'stands'});

      await settleDispute(flowContext(call), target, REPAIRED_CLAIM);

      expect(target.outcome).toBe('open');
      // A call that fails is asked once more, as a `-retry` step.
      expect(
        specs.map(({step}) => step).filter((step) => !step.endsWith('-retry'))
      ).toEqual(['repaired-r-1', 'dispute-r-1']);
    }
  );

  test('a merge base with no already-repaired prompt keeps the question to the brief', async () => {
    const {call, specs} = replyingCall({
      'dispute-r-1': 'BRIEF-REQUIRES: "Q2: reject empty names"',
    });
    const context = flowContext(call);

    const {effects} = context;

    context.effects = {
      ...effects,
      readFile: (file) =>
        file.endsWith('already-repaired.md') ? undefined : (
          effects.readFile(file)
        ),
    };
    await settleDispute(context, finding('r#1', 'Major'), REPAIRED_CLAIM);

    expect(specs.map(({step}) => step)).toEqual(['dispute-r-1']);
  });
});
