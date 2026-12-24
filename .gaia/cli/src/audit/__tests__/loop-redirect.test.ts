/** The full loop's one fix of the Minors its judge redirects. */
import {describe, expect, test} from 'vitest';
import {checkDirection} from '../direction-check.js';
import {FixAbandoned} from '../fix-abandoned.js';
import type {FixOutcome} from '../fix.js';
import {runLoopFlow} from '../loop-flow.js';
import type {Finding, FlowContext} from '../state.js';
import {callResult, withPrompts} from './challenge-fixtures.js';
import type {FakeEffects} from './fake-effects.js';
import {finding} from './fix-world.js';
import {byId, harness, MINOR} from './loop-harness.js';
import type {Harness} from './loop-harness.js';

// The rule, not a path, as the check may name it.
const LISTED_RULE = {
  barred: 'the list of files no fixer may edit',
  is_on_enforcement_list: true,
};

// A redirected Minor whose direction the check bars, and how its fix ends.
const redirectBarred = (
  bar: typeof LISTED_RULE & {step?: string},
  endFix: (entry: Finding, context: FlowContext) => Partial<FixOutcome>
): Harness => {
  const run = harness({
    fixLeaves: {'review#1': 'recorded'},
    judgeMinors: {'review#1': 'redirect'},
    reviews: {review: [MINOR]},
  });
  const firstFix = run.steps.runFix;

  const effects = run.context.effects as FakeEffects;
  const runCommand = effects.run;

  withPrompts(effects);
  // The fix verifier's enforcement list, read by the check.
  effects.run = (command, args, options) =>
    args[2] === 'enforcement-paths' ?
      {
        ...runCommand(command, args, options),
        stdout: '.claude/hooks/guard.sh\n',
      }
    : runCommand(command, args, options);
  run.context.call = async () =>
    callResult({
      structured: {
        answer: 'infeasible',
        requirement: '',
        requirement_id: '',
        step: 'also edit the guard',
        ...bar,
      },
    });
  run.steps.checkDirection = checkDirection;

  run.steps.runFix = async (context, label, findings, options) => {
    const outcome = await firstFix(context, label, findings, options);

    if (label !== 'judge-redirect-minors') return outcome;

    const [entry] = findings;

    return {...outcome, isCommitted: false, ...endFix(entry!, context)};
  };

  return run;
};

const declining = (entry: Finding): Partial<FixOutcome> => {
  entry.outcome = 'recorded';
  entry.notes.push('cannot_fix: the repair edits the guard');

  return {};
};

const abandoning = (entry: Finding): Partial<FixOutcome> => {
  entry.outcome = 'open';

  return {abandoned: new FixAbandoned('refused', 'a check refused it')};
};

// The security test a redirect's fix leaves failing.
const failingTest = (marks: Partial<Finding>): Finding =>
  finding({
    id: 'security-test-1#1',
    isSecurity: true,
    source: 'security-test-1',
    ...marks,
  });

describe('a Minor the judge redirects in the full loop', () => {
  test("the judge's redirect parks before its fix when its direction cannot land", async () => {
    const run = harness({
      fixLeaves: {'review#1': 'recorded'},
      judgeMinors: {'review#1': 'redirect'},
      reviews: {review: [MINOR]},
    });

    run.steps.checkDirection = async (_context, {id}) => ({
      reason: `${id} cannot land`,
      stopping: [],
    });

    await expect(runLoopFlow(run.context, run.steps)).rejects.toThrow(
      'review#1 cannot land'
    );
    expect(run.log.join('\n')).not.toContain('fix judge-redirect-minors');
  });

  test.each([
    ['its fixer declines it', LISTED_RULE, declining],
    ['its fix is abandoned', LISTED_RULE, abandoning],
    [
      'the check names a listed path and leaves the list unmarked',
      {barred: '.claude/hooks/guard.sh', is_on_enforcement_list: false},
      declining,
    ],
    [
      'only the step names a listed path',
      {
        barred: 'files the fixer may never edit',
        is_on_enforcement_list: false,
        step: 'also edit .claude/hooks/guard.sh',
      },
      declining,
    ],
  ])(
    'a redirected Minor that needs an enforcement path is deferred when %s',
    async (_name, bar, endFix) => {
      const run = redirectBarred(bar, endFix);

      await runLoopFlow(run.context, run.steps);

      expect(run.log).toContain('fix judge-redirect-minors review#1');
      expect(byId(run.context, 'review#1')).toMatchObject({
        deferral: {criterion: 3},
        outcome: 'deferred',
      });
    }
  );

  test('a redirected Minor barred by another rule parks when its fixer declines it', async () => {
    const run = redirectBarred(
      {barred: 'another rule', is_on_enforcement_list: false},
      declining
    );

    await expect(runLoopFlow(run.context, run.steps)).rejects.toThrow(
      'neither fixed nor deferred with a row in the summary comment: review#1'
    );
  });

  test.each<
    [string, (entry: Finding) => Finding, typeof abandoning, string, string[]]
  >([
    [
      'discards it',
      ({id}) => failingTest({discardedTestTargets: [id], outcome: 'recorded'}),
      abandoning,
      'an abandoned fix discarded a failing security test',
      [],
    ],
    [
      'commits nothing and holds it out',
      () => failingTest({outcome: 'open'}),
      declining,
      'a confirmed Major was left open',
      ['security-test-1#1'],
    ],
    [
      'commits its repair and holds it out',
      () => failingTest({outcome: 'open'}),
      () => ({isCommitted: true}),
      'a confirmed Major was left open',
      ['security-test-1#1'],
    ],
  ])(
    'a failing security test parks before the final gate when the redirect %s',
    async (_name, raise, endFix, reason, offered) => {
      const run = redirectBarred(LISTED_RULE, (entry, context) => {
        const failing = raise(entry);

        context.state.findings.push(failing);

        return {
          ...endFix(entry),
          heldOut: failing.outcome === 'open' ? [failing] : [],
        };
      });

      await expect(runLoopFlow(run.context, run.steps)).rejects.toMatchObject({
        message: expect.stringContaining(reason) as string,
        stopping: offered.map((id) => ({id})),
      });
      expect(run.log).not.toContain('final gate');
      // An accept of this park still owes the stages it cut short.
      expect(run.context.state.isEveryStageRun).not.toBe(true);
    }
  );

  test('a discarded security test offers no accept, though another Major stands', async () => {
    const run = redirectBarred(LISTED_RULE, (entry, context) => {
      context.state.findings.push(
        finding({id: 'pr-review#1', outcome: 'scope-exceeded'}),
        failingTest({discardedTestTargets: [entry.id], outcome: 'recorded'})
      );

      return abandoning(entry);
    });

    await expect(runLoopFlow(run.context, run.steps)).rejects.toMatchObject({
      message: expect.stringContaining(
        'an abandoned fix discarded a failing security test'
      ) as string,
      stopping: [],
    });
  });

  test("the judge's redirect buys one more fix of it", async () => {
    const run = harness({
      fixLeaves: {'review#1': 'recorded'},
      judgeMinors: {'review#1': 'redirect'},
      reviews: {review: [MINOR]},
    });

    await runLoopFlow(run.context, run.steps);

    expect(run.log).toContain('fix judge-redirect-minors review#1');
    expect(byId(run.context, 'review#1')).toMatchObject({
      direction: 'another way',
      outcome: 'fixed',
    });
  });
});
