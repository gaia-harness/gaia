/** The check of a judge's direction before a fixer follows it: the call itself, then each redirect path. */
import {describe, expect, test} from 'vitest';
import type {ProcessResult} from '../../util/run-process.js';
import {applyChallengerReply} from '../challenge.js';
import {VERDICT_TEXT_LIMIT} from '../citation.js';
import {checkDirection} from '../direction-check.js';
import {runFix} from '../fix.js';
import {settleConflicts} from '../judge.js';
import type {judgeConflict, JudgeRuling} from '../judge.js';
import type {CallSpec} from '../model.js';
import {fixAndHold} from '../run-repair.js';
import type {Finding, FlowContext} from '../state.js';
import {withPrompts} from './challenge-fixtures.js';
import {fail, fakeEffects, ok} from './fake-effects.js';
import {
  AUDIT,
  finding,
  fixer,
  flowContext,
  idle,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

type RunFixOptions = NonNullable<Parameters<typeof runFix>[3]>;

const directed = (overrides: Partial<Finding> = {}): Finding =>
  finding({
    direction: 'Route section 6 through the merge question.',
    isDirectionUnchecked: true,
    ...overrides,
  });

const checking = (
  answer: Record<string, string>,
  {
    globs = ok(),
    hasPrompt = true,
    isOk = true,
  }: {globs?: ProcessResult; hasPrompt?: boolean; isOk?: boolean} = {}
): {
  context: FlowContext;
  events: () => string;
  specs: Omit<CallSpec, 'deadlineSeconds'>[];
} => {
  const specs: Omit<CallSpec, 'deadlineSeconds'>[] = [];
  const world = fakeEffects({
    onRun: ({args}) => (args.includes('protected-globs') ? globs : ok()),
  });
  const effects = hasPrompt ? withPrompts(world) : world;
  const context = flowContext(effects, async (spec) => {
    specs.push(spec);

    return {
      isOk,
      isRateLimited: false,
      result: '',
      structured: {
        barred: '',
        requirement: '',
        requirement_id: '',
        step: '',
        ...answer,
      },
    } as Awaited<ReturnType<FlowContext['call']>>;
  });

  context.state.requirements = [
    {id: 'Q2', source: 'prompt', text: 'A report names its run.'},
    {id: 'Q27', source: 'prompt', text: 'An unattended run never asks.'},
  ];

  return {
    context,
    events: () => effects.files.get(`${AUDIT}/events.jsonl`) ?? '',
    specs,
  };
};

const CONFLICT = {
  answer: 'conflicts',
  requirement: 'An unattended run never asks.',
  requirement_id: 'Q27',
  step: 'route section 6\nthrough that question',
};
const INFEASIBLE = {
  answer: 'infeasible',
  barred: 'CHANGELOG.md outside its Unreleased section',
  step: 'correct the 2.3.0 entry',
};

describe('the direction check', () => {
  test.each([
    [
      'a conflict names the requirement and the step',
      CONFLICT,
      "the judge's direction for review#1 conflicts with Q27: route section 6 through that question",
      false,
    ],
    [
      'an infeasible step names what bars it',
      INFEASIBLE,
      "the judge's direction for review#1 needs an edit the fixer may not make (CHANGELOG.md outside its Unreleased section): correct the 2.3.0 entry",
      true,
    ],
    [
      'a consistent direction goes ahead',
      {answer: 'consistent'},
      undefined,
      undefined,
    ],
    [
      'a conflict naming its requirement with the source is read by its id',
      {...CONFLICT, requirement_id: 'Q27 (issue #4302)'},
      "the judge's direction for review#1 conflicts with Q27: route section 6 through that question",
      false,
    ],
    [
      'a conflict with two requirements names each the brief holds',
      {...CONFLICT, requirement_id: 'Q2, Q27, Q99'},
      "the judge's direction for review#1 conflicts with Q2 and Q27: route section 6 through that question",
      false,
    ],
    [
      'a conflict with a requirement the brief does not hold goes ahead',
      {...CONFLICT, requirement_id: 'Q99'},
      undefined,
      undefined,
    ],
    [
      'an answer that names no step goes ahead',
      {...INFEASIBLE, step: ' '},
      undefined,
      undefined,
    ],
    [
      'an infeasible answer that names nothing barred goes ahead',
      {...INFEASIBLE, barred: ''},
      undefined,
      undefined,
    ],
  ])('%s', async (_name, answer, reason, isOffered) => {
    const {context, specs} = checking(answer);

    const target = directed();
    const bad = await checkDirection(context, target);

    expect(bad?.reason).toBe(reason);
    expect(bad?.stopping.includes(target)).toBe(isOffered);
    expect(specs).toMatchObject([{model: 'opus', shape: 'readOnly'}]);
    expect(specs[0]?.prompt).toContain('Route section 6 through');
    expect(specs[0]?.prompt).not.toContain('{{');
  });

  test('a redirected conflict tells the check both requirements the judge ruled between, however long', async () => {
    const {context, specs} = checking({answer: 'consistent'});
    const conflict = directed({isJudgeRedirected: true});
    const verdict = `REQUIREMENT-CONFLICT: Q1 ${'a'.repeat(VERDICT_TEXT_LIMIT)} or Q2?`;

    applyChallengerReply(context, conflict, verdict);
    await checkDirection(context, conflict);

    expect(specs[0]?.prompt).toContain(`"settled_conflict": "${verdict}"`);
  });

  test.each([
    [
      'holds the paths the fixer may not edit',
      ok('.claude/hooks/**\n.gaia/audit/**\n'),
      '.claude/hooks/**, .gaia/audit/**',
    ],
    [
      'names the file of protected paths it could not read',
      fail('no jq'),
      '/machinery/.gaia/autonomy-protected-paths.json',
    ],
  ])('the check in an unattended run %s', async (_name, globs, barred) => {
    const {context, specs} = checking({answer: 'consistent'}, {globs});

    context.isUnattendedAutonomy = true;
    await checkDirection(context, directed());

    expect(specs[0]?.prompt).toContain(barred);
  });

  test.each([
    ['Major', true],
    ['Critical', false],
  ] as const)(
    'the check of an unattended %s holds the protected paths: %s',
    async (severity, isHeld) => {
      const {context, specs} = checking(
        {answer: 'consistent'},
        {globs: ok('.claude/hooks/**\n')}
      );

      context.isUnattendedAutonomy = true;
      await checkDirection(context, directed({severity}));

      expect(specs[0]?.prompt.includes('.claude/hooks/**')).toBe(isHeld);
    }
  );

  test('the check in an attended run, whose fixer may edit a protected path, holds none', async () => {
    const {context, specs} = checking(
      {answer: 'consistent'},
      {globs: ok('.claude/hooks/**\n')}
    );

    await checkDirection(context, directed());

    expect(specs[0]?.prompt).not.toContain('.claude/hooks/**');
  });

  // The design choices bind only a Minor's fix, and no limit parks a Minor.
  test('tells the check the approved wording, never the design choices', async () => {
    const {context, specs} = checking({answer: 'consistent'});

    context.approvedFile = `${AUDIT}/approved.md`;
    context.designChoicesFile = `${AUDIT}/design-choices.md`;
    await checkDirection(context, directed());

    expect(specs[0]?.prompt).toContain(`${AUDIT}/approved.md`);
    expect(specs[0]?.prompt).not.toContain(`${AUDIT}/design-choices.md`);
  });

  test('a failed call goes ahead, whatever it returned, and is logged', async () => {
    const {context, events} = checking(CONFLICT, {isOk: false});

    await expect(checkDirection(context, directed())).resolves.toBeUndefined();
    expect(events()).toContain('"answer":"none"');
  });

  test('a merge base with no prompt for it goes ahead, with no call', async () => {
    const {context, events, specs} = checking(CONFLICT, {hasPrompt: false});

    await expect(checkDirection(context, directed())).resolves.toBeUndefined();
    expect(specs).toEqual([]);
    expect(events()).toContain('direction-check-skipped');
  });

  test('a security finding’s direction is not checked', async () => {
    const {context, specs} = checking(CONFLICT);

    await expect(
      checkDirection(context, directed({isSecurity: true}))
    ).resolves.toBeUndefined();
    expect(specs).toEqual([]);
  });
});

const isAuthored = (): boolean => true;

const OVER_BUDGET = {
  answer: 'over-budget',
  barred: 'src/caller.ts',
  requirement: '',
  requirement_id: '',
  step: 'also edit its caller in src/caller.ts',
};
const ENFORCEMENT = {
  ...OVER_BUDGET,
  answer: 'infeasible',
  barred: '.claude/hooks/guard.sh',
  step: 'also edit the guard',
};

// The check's answer, then a fixer that refuses the entry for `reason`.
const fixRefusing = async (
  target: Finding,
  check: Record<string, string>,
  reason: string
): Promise<string[]> => {
  const world = newWorld();
  const effects = worldEffects(world);
  const {call, specs} = scriptedCalls([
    () => ({structured: check}),
    fixer(world, effects, {
      changes: [],
      entries: [{disposition: 'cannot_fix', reason}],
    }),
    idle,
  ]);
  const context = flowContext(effects, call, {
    loop: {isAuthored, isUnacceptedAuthored: isAuthored},
  });

  context.state.findings.push(target);

  await fixAndHold(
    {context, heldOut: [], steps: {checkDirection, runFix}},
    'judge-redirect',
    [target]
  );

  return specs.map(({kind}) => kind);
};

describe('a direction that needs an edit the fixer may not make', () => {
  test.each([
    [
      'past its scope budget',
      OVER_BUDGET,
      'scope: src/caller.ts must change too',
      'scope-exceeded',
    ],
    [
      'on an enforcement path',
      ENFORCEMENT,
      'the repair edits .claude/hooks/guard.sh',
      'recorded',
    ],
  ])(
    'a Minor whose direction is %s goes to its fixer, not parked by the check',
    async (_name, check, reason, outcome) => {
      const target = directed({severity: 'Minor'});

      await expect(fixRefusing(target, check, reason)).resolves.toContain(
        'fixer'
      );
      expect(target.outcome).toBe(outcome);
    }
  );

  test('a Major whose direction is past its scope budget parks with the finding to accept', async () => {
    const target = directed();

    await expect(
      fixRefusing(target, OVER_BUDGET, 'scope: src/caller.ts must change too')
    ).rejects.toMatchObject({stopping: [target], verdict: 'parked'});
    expect(target.outcome).toBe('scope-exceeded');
  });

  test.each(['Major', 'Critical'] as const)(
    'a %s whose direction is on an enforcement path parks before its fix, with the finding to accept',
    async (severity) => {
      const target = directed({severity});

      await expect(
        fixRefusing(target, ENFORCEMENT, 'no fixer may run')
      ).rejects.toMatchObject({
        message: expect.stringContaining('.claude/hooks/guard.sh') as string,
        stopping: [target],
      });
      expect(target.outcome).toBe('open');
      expect(target.notes).toEqual([]);
    }
  );
});

describe('a fix of a redirected finding', () => {
  test('checks its direction once, however many fixes it takes', async () => {
    const checked: string[] = [];
    const target = directed();
    const flow = {
      context: checking({}).context,
      heldOut: [],
      steps: {
        checkDirection: async (_context: FlowContext, {id}: Finding) => {
          checked.push(id);

          return undefined;
        },
        runFix: async (
          _context: FlowContext,
          _label: string,
          findings: readonly Finding[],
          {beforeFixer}: RunFixOptions = {}
        ) => {
          await beforeFixer?.(findings);

          return {after: 'h', before: 'h', heldOut: [], isCommitted: false};
        },
      },
    };

    await fixAndHold(flow, 'review', [target]);
    await fixAndHold(flow, 'fix-review-1', [target]);

    expect(checked).toEqual(['review#1']);
  });

  test('a conflict the judge redirects is checked before its fix', async () => {
    const conflict = finding({challenger: 'requirement-conflict'});
    const {context} = checking({});
    const ruling: JudgeRuling = {
      approach: 'keep the question',
      asked: 'redirect',
      decision: 'redirect',
      evidence: 'the brief',
      reasoning: 'the brief says so',
    };
    const judge: typeof judgeConflict = async () => ruling;

    await settleConflicts(context, [conflict], {judge});

    await expect(
      fixAndHold(
        {
          context,
          heldOut: [],
          steps: {
            checkDirection: async (_context, {direction}) => ({
              reason: `cannot land: ${direction}`,
              stopping: [],
            }),
            runFix: async (_context, _label, findings, {beforeFixer} = {}) => {
              await beforeFixer?.(findings);

              throw new Error('the fixer must not run');
            },
          },
        },
        'review',
        [conflict]
      )
    ).rejects.toThrow('cannot land: keep the question');
  });

  test('only a finding a fixer will get has its direction checked, and before that fixer runs', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const order: string[] = [];
    const fixing = fixer(world, effects, {changes: ['src/a.ts']});
    const {call} = scriptedCalls([
      (spec) => {
        order.push('fixer');

        return fixing(spec);
      },
    ]);
    const context = flowContext(effects, call);
    const target = directed();
    const skipped = [
      directed({file: 'PR body', id: 'review#2'}),
      directed({file: '/elsewhere/a.ts', id: 'review#3'}),
    ];

    await fixAndHold(
      {
        context,
        heldOut: [],
        steps: {
          checkDirection: async (_context, {id}) => {
            order.push(id);

            return undefined;
          },
          runFix,
        },
      },
      'review',
      [target, ...skipped]
    );

    expect(order).toEqual(['review#1', 'fixer']);
    expect(
      skipped.map(({isDirectionUnchecked}) => isDirectionUnchecked)
    ).toEqual([true, true]);
  });
});
