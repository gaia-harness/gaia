/**
 * A zero-cost dry run: the bound with every real step module over a scripted
 * repository and a scripted model, so no child, network call or token is
 * spent. Each scenario walks the whole flow from route to leftovers.
 */
import {describe, expect, test} from 'vitest';
import {explainedPark} from '../audit-stop.js';
import {finalTierSteps} from '../gate.js';
import {runFlow} from '../run.js';
import type {FakeEffects} from './fake-effects.js';
import type {ScriptedCall} from './fix-world.js';
import {
  fixer,
  flowContext,
  idle,
  newWorld,
  ranGateSteps,
  SCRATCH,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

const SHELL_ITEM = 'A bats assertion that cannot fail';

/** A review answer: prose, then its findings as a fenced JSON array. */
const reviewSays =
  (findings: object[]): ScriptedCall =>
  () => ({
    result: `Reviewed.\n\n\`\`\`json\n${JSON.stringify(findings)}\n\`\`\`\n`,
  });

const challengerSays =
  (verdict: string): ScriptedCall =>
  () => ({result: `${verdict}\n`});

/** The PR reviewer writes its array to the output file its prompt names. */
const prReviewerWrites =
  (effects: FakeEffects, findings: object[]): ScriptedCall =>
  () => {
    effects.files.set(`${SCRATCH}/pr-review.json`, JSON.stringify(findings));

    return undefined;
  };

/** A prose check answer: its findings as structured output. */
const proseSays =
  (findings: object[]): ScriptedCall =>
  () => ({structured: {findings}});

const testElement = (route: string): object => ({
  artifact: null,
  file: 'src/a.test.ts',
  firstLine: 4,
  fullName: 'reads a',
  route,
  signal: 'test',
});

const major = {
  failure_scenario: 'a null id crashes the reader',
  file: 'src/a.ts',
  line: 3,
  severity: 'Major',
  summary: 'the reader dereferences a null id',
};

const minor = {
  failure_scenario: 'a reader misreads the name',
  file: 'src/a.ts',
  line: 9,
  severity: 'Minor',
  summary: 'a vague name',
};

const proseFixer = (
  world: ReturnType<typeof newWorld>,
  effects: ReturnType<typeof worldEffects>,
  findingClass: string
): ScriptedCall =>
  fixer(world, effects, {
    changes: ['apps/web/app/a.tsx'],
    entries: [
      {
        changed_paths: ['apps/web/app/a.tsx'],
        disposition: 'fixed',
        finding_class: findingClass,
      },
    ],
  });

const untrue = {
  criterion: 'truthful',
  file: 'apps/web/app/a.tsx',
  fix: 'Reads the id once.',
  line: 2,
  text: 'Reads the id twice.',
};

// A Major on the web app file the prose findings cite, fixed and reviewed
// clean, so the driver has committed prose for the check to read; the check beside that
// review finds none of it wrong.
const fixedMajor = (
  world: ReturnType<typeof newWorld>,
  effects: ReturnType<typeof worldEffects>
): ScriptedCall[] => [
  reviewSays([{...major, file: 'apps/web/app/a.tsx'}]),
  prReviewerWrites(effects, []),
  challengerSays('STANDS: the null id is reachable from the form'),
  fixer(world, effects, {changes: ['apps/web/app/a.tsx']}),
  reviewSays([]),
  proseSays([]),
];

describe('the audit flow, dry run', () => {
  test('specialist route: a Major is challenged, fixed and re-reviewed, a Minor recorded; the rest of the flow runs once', async () => {
    const world = newWorld({
      auditChanged: ['src/a.ts', 'scripts/b.sh'],
      fixChanged: ['src/a.ts'],
      route: 'full\tthe branch touches a shell script',
      worthinessRoutes: [
        [testElement('evaluate')],
        [testElement('delete')],
        [testElement('delete')],
      ],
    });
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      idle,
      reviewSays([major, minor]),
      prReviewerWrites(effects, []),
      challengerSays('STANDS: the null id is reachable from the form'),
      fixer(world, effects, {
        entries: [{disposition: 'fixed', finding_class: 'defect/review#1'}],
      }),
      reviewSays([]),
    ]);
    const context = flowContext(effects, call);

    await runFlow(context);

    expect(specs.map((spec) => spec.step)).toEqual([
      'test-judge',
      'review',
      'pr-review-1',
      'challenge-review-1',
      'fixer-1-1',
      'fix-review-1',
    ]);
    expect(specs[1]?.prompt).toMatch(
      /^\/code-review high --max-findings all base\.\.\.HEAD/
    );
    expect(specs[1]?.prompt).toContain(SHELL_ITEM);
    // This world cannot tell whether the fixed file is protected, so the fix
    // review reads the whole branch.
    expect(specs[5]?.prompt).toMatch(
      /^\/code-review high --max-findings all base\.\.\.HEAD/
    );
    expect(context.state.route).toBe('specialist');
    expect(
      context.state.findings.map(({id, outcome}) => [id, outcome])
    ).toEqual([
      ['review#1', 'fixed'],
      ['review#2', 'recorded'],
    ]);
    expect(context.state.fixes.map((fix) => fix.outcome)).toEqual([
      'committed',
    ]);
    // The suite runs once, beside the fix review and not before the commit.
    expect(ranGateSteps(world)).toEqual([
      'lint',
      'value-sets',
      'typecheck',
      'knip',
      'unit',
      ...finalTierSteps.map((step) => step.name),
    ]);
    expect(
      world.runs.findIndex((argv) => argv.includes('test:ci'))
    ).toBeGreaterThan(world.runs.findIndex((argv) => argv.includes('push')));
    expect(context.state.leftovers).toEqual([
      {
        class: 'worthiness/delete',
        line: 4,
        path: 'src/a.test.ts',
        raisedAt: 'head-2',
        summary: 'reads a: delete',
        test: {fullName: 'reads a', signal: 'test'},
      },
      {
        class: 'audit-recorded',
        impact: 'a reader misreads the name',
        line: 9,
        path: 'src/a.ts',
        severity: 'Minor',
        summary: 'a vague name',
        tag: 'Out of scope: needs its own issue',
      },
    ]);
    expect(effects.spawned).toEqual([]);
  });

  test('light route: one review, its Minor recorded with no fix, and CI green ends it', async () => {
    const world = newWorld({
      auditChanged: ['apps/web/app/a.tsx'],
      route: 'light\tsmall web app change',
    });
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      reviewSays([{...minor, file: 'apps/web/app/a.tsx'}]),
    ]);
    const context = flowContext(effects, call);

    await runFlow(context);

    expect(specs.map((spec) => spec.step)).toEqual(['review']);
    expect(context.state.route).toBe('light');
    expect(context.state.findings.map(({outcome}) => outcome)).toEqual([
      'recorded',
    ]);
  });

  test('prose the driver wrote is fixed and rechecked until a check finds nothing', async () => {
    const world = newWorld({auditChanged: ['apps/web/app/a.tsx']});
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      ...fixedMajor(world, effects),
      proseSays([untrue]),
      proseFixer(world, effects, 'defect/prose-check#1'),
      proseSays([]),
      reviewSays([]),
    ]);
    const context = flowContext(effects, call, {isWordingAsked: true});

    await runFlow(context);

    expect(specs.map((spec) => spec.step)).toEqual([
      'review',
      'pr-review-1',
      'challenge-review-1',
      'fixer-1-1',
      'fix-review-1',
      'fix-review-1-wording',
      'prose-check-head-1',
      'fixer-2-1',
      'prose-check-head-1-recheck-1',
      'prose-fix-review',
    ]);
    expect(context.state.leftovers).toEqual([]);
  });

  test('prose still wrong after the last round is recorded, not parked', async () => {
    const world = newWorld({auditChanged: ['apps/web/app/a.tsx']});
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      ...fixedMajor(world, effects),
      proseSays([untrue]),
      proseFixer(world, effects, 'defect/prose-check#1'),
      proseSays([{...untrue, line: 3, text: 'Reads it once, always.'}]),
      proseFixer(world, effects, 'defect/prose-check#2'),
      proseSays([{...untrue, line: 4, text: 'Reads it never.'}]),
      reviewSays([]),
    ]);
    const context = flowContext(effects, call, {isWordingAsked: true});

    await runFlow(context);

    expect(context.state.leftovers).toContainEqual(
      expect.objectContaining({
        class: 'audit-recorded',
        line: 4,
        summary: expect.stringContaining('Reads it never.'),
      })
    );
  });

  test('a Critical still standing after both fix reviews goes to the judge, whose park stops the flow before the last round', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const critical = {...major, severity: 'Critical'};
    const fixes = (findingClass: string): ScriptedCall =>
      fixer(world, effects, {
        entries: [{disposition: 'fixed', finding_class: findingClass}],
      });
    const {call, specs} = scriptedCalls([
      reviewSays([critical]),
      prReviewerWrites(effects, []),
      challengerSays('STANDS'),
      fixes('defect/review#1'),
      reviewSays([critical]),
      proseSays([]),
      challengerSays('STANDS'),
      fixes('defect/fix-review-1#1'),
      reviewSays([critical]),
      proseSays([]),
      challengerSays('STANDS'),
      () => ({
        structured: {
          approach: '',
          decision: 'park',
          evidence: '',
          reasoning: 'every repair breaks the documented contract',
        },
      }),
    ]);

    await expect(
      runFlow(flowContext(effects, call, {isWordingAsked: true}))
    ).rejects.toEqual(
      explainedPark(
        'the judge parked fix-review-2#1: every repair breaks the documented contract',
        [expect.objectContaining({id: 'fix-review-2#1'})]
      )
    );
    expect(specs.map((spec) => spec.step)).toEqual([
      'review',
      'pr-review-1',
      'challenge-review-1',
      'fixer-1-1',
      'fix-review-1',
      'fix-review-1-wording',
      'challenge-fix-review-1-1',
      'fixer-2-1',
      'fix-review-2',
      'fix-review-2-wording',
      'challenge-fix-review-2-1',
      'judge-fix-review-2-1',
    ]);
  });
});
