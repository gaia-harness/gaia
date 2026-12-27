/** The check of the audit's own wording beside each fix review, and where what it finds is fixed. */
import {describe, expect, test} from 'vitest';
import {FixAbandoned} from '../fix-abandoned.js';
import type {ProseAnswer} from '../prose-check.js';
import {
  recordLeft,
  recordLeftAfterReview,
  recordProse,
} from '../prose-check.js';
import {runFlow} from '../run.js';
import type {Finding, FlowContext} from '../state.js';
import {deferred} from './deferred.js';
import type {FakeEffects} from './fake-effects.js';
import {fakeEffects, ok} from './fake-effects.js';
import {flowContext} from './fix-world.js';
import {answerHead, atCap, harness, MAJOR, MINOR} from './run-harness.js';
import type {Harness} from './run-harness.js';

const HEAD = 'a'.repeat(40);

const untrue = {
  criterion: 'truthful',
  file: 'src/a.ts',
  fix: 'Reads the id once.',
  line: 3,
  text: 'Reads the id twice.',
} as const;

type Reported = ProseAnswer['reported'];

/** `reported` is what the check beside each review step finds; the log names each range it read. */
const wordingHarness = (
  script: Parameters<typeof harness>[0],
  reported: Record<string, Reported> = {}
): Harness & {fixed: [string, string[]][]} => {
  const run = harness(script);
  run.context.isWordingAsked = true;
  const {runFix} = run.steps;
  const fixed: [string, string[]][] = [];

  answerHead(run.context.effects as FakeEffects, () => HEAD);

  run.steps.readProse = async (_context, {range, step}) => {
    run.log.push(`${step} ${range}`);

    return {
      neighboursFile: '',
      range,
      reported: reported[step.replace(/-wording$/u, '')] ?? [],
      step,
    };
  };

  run.steps.runFix = async (context, label, ...rest) => {
    fixed.push([label, rest[0].map(({id}) => id)]);

    return runFix(context, label, ...rest);
  };

  return {...run, fixed};
};

const checksOf = ({log}: Harness): string[] =>
  log.filter((line) => line.includes('-wording '));

const outcomes = ({context}: Harness): [string, string][] =>
  context.state.findings.map(({id, outcome}) => [id, outcome]);

describe('the wording check beside a fix review', () => {
  test('both run at once', async () => {
    const run = wordingHarness({reviews: {review: [MAJOR]}});
    const checkStart = deferred();
    const reviewStart = deferred();
    const {readProse, runReview} = run.steps;

    // Each answers only once the other has started, so one after the other hangs.
    run.steps.readProse = async (...args) => {
      checkStart.resolve(undefined);
      await reviewStart.promise;

      return readProse(...args);
    };

    run.steps.runReview = async (...args) => {
      if (args[1].step === 'fix-review-1') {
        reviewStart.resolve(undefined);
        await checkStart.promise;
      }

      return runReview(...args);
    };

    await runFlow(run.context, run.steps);

    expect(checksOf(run)).toEqual(['fix-review-1-wording head-1..c1']);
  });

  test('with no suite due, both check the tree against how it stood before either started', async () => {
    const run = wordingHarness({reviews: {review: [MAJOR]}});
    const effects = run.context.effects as FakeEffects;
    const {run: runCommand} = effects;
    const {readProse, runReview} = run.steps;
    const trees: (string | undefined)[] = [];
    let status = '';

    effects.run = (command, args, options) =>
      args.includes('--porcelain') ?
        ok(status)
      : runCommand(command, args, options);

    run.steps.readProse = async (...args) => {
      trees.push(args[0].beside?.treeBefore);
      status = '?? stray';

      return readProse(...args);
    };

    run.steps.runReview = async (...args) => {
      if (args[1].step === 'fix-review-1') {
        trees.push(args[0].beside?.treeBefore);
        status = '?? stray';
      }

      return runReview(...args);
    };

    await runFlow(run.context, run.steps);

    expect(trees).toHaveLength(2);
    expect(trees[0]).toBeDefined();
    expect(trees[1]).toBe(trees[0]);
    expect(trees[0]).not.toContain('stray');
  });

  test('its finding is fixed with what the review found, and the next check reads only the new commit', async () => {
    const run = wordingHarness(
      {reviews: {'fix-review-1': [{...MAJOR, line: 40}], review: [MAJOR]}},
      {'fix-review-1': [untrue]}
    );

    await runFlow(run.context, run.steps);

    expect(run.fixed).toEqual([
      ['review', ['review#1']],
      ['fix-review-1', ['fix-review-1#1', 'prose-check#1']],
    ]);
    expect(checksOf(run)).toEqual([
      'fix-review-1-wording head-1..c1',
      'fix-review-2-wording c1..c2',
    ]);
  });

  test('alone, its finding waits for the one last round, whose review has no check beside it', async () => {
    const run = wordingHarness(
      {reviews: {review: [MAJOR]}},
      {'fix-review-1': [untrue]}
    );

    await runFlow(run.context, run.steps);

    expect(run.fixed).toEqual([
      ['review', ['review#1']],
      ['last-round', ['prose-check#1']],
    ]);
    expect(checksOf(run)).toHaveLength(1);
    expect(run.log).toContain('review last-round-fix-review c1...c2');
  });

  test('on the line of a review finding, both keep their own entry and share the fix', async () => {
    const run = wordingHarness(
      {
        reviews: {
          'fix-review-1': [
            {...MAJOR, file: 'src/a.ts', line: 3, raisedAt: HEAD},
          ],
          review: [MAJOR],
        },
      },
      {'fix-review-1': [untrue]}
    );

    await runFlow(run.context, run.steps);

    expect(run.fixed).toEqual([
      ['review', ['review#1']],
      ['fix-review-1', ['fix-review-1#1', 'prose-check#1']],
    ]);
    expect(outcomes(run)).toEqual([
      ['review#1', 'fixed'],
      ['fix-review-1#1', 'fixed'],
      ['prose-check#1', 'fixed'],
    ]);
    expect(run.context.state.findings[1]?.direction).toBeUndefined();
  });

  test('a Minor that shares the last round with the check’s finding is fixed even when the fix of that finding is abandoned', async () => {
    const run = wordingHarness(
      {
        reviews: {
          'fix-review-1': [MAJOR],
          'fix-review-2': [{...MINOR, line: 40}],
          review: [MAJOR],
        },
      },
      {'fix-review-2': [untrue]}
    );
    const {runFix} = run.steps;

    run.context.isUnacceptedAuthored = () => true;

    run.steps.runFix = async (...args) => {
      const outcome = await runFix(...args);

      if (args[1] !== 'last-round') return outcome;

      for (const finding of args[2]) {
        finding.outcome = 'open';
        finding.notes.push('fix 4 failed: the gate failed');
      }

      return {
        ...outcome,
        abandoned: new FixAbandoned('the gate failed', 'the gate failed'),
        isCommitted: false,
      };
    };

    await runFlow(run.context, run.steps);

    expect(run.fixed.slice(-2)).toEqual([
      ['last-round', ['fix-review-2#1', 'prose-check#1']],
      ['last-round-retry-1', ['fix-review-2#1']],
    ]);
    expect(outcomes(run)).toContainEqual(['fix-review-2#1', 'fixed']);
  });

  test('Minors whose shared fix was abandoned are each fixed alone in the last round', async () => {
    const run = wordingHarness({
      reviews: {review: [MINOR, {...MINOR, line: 40}]},
    });
    const {runFix} = run.steps;

    run.context.isUnacceptedAuthored = () => true;

    run.steps.runFix = async (...args) => {
      const outcome = await runFix(...args);

      if (args[1] !== 'review') return outcome;

      for (const finding of args[2]) {
        finding.outcome = 'open';
        finding.notes.push('fix 1 failed: the gate failed');
      }

      return {
        ...outcome,
        abandoned: new FixAbandoned('the gate failed', 'the gate failed'),
        isCommitted: false,
      };
    };

    await runFlow(run.context, run.steps);

    expect(run.fixed.slice(1)).toEqual([
      ['last-round-retry-1', ['review#1']],
      ['last-round-retry-2', ['review#2']],
    ]);
    expect(outcomes(run)).toEqual([
      ['review#1', 'fixed'],
      ['review#2', 'fixed'],
    ]);
  });

  test('a check that gives no answer stops the run, with the review’s finding kept', async () => {
    const run = wordingHarness({
      reviews: {'fix-review-1': [MAJOR], review: [MAJOR]},
    });

    run.steps.readProse = async () => {
      throw new Error('no answer');
    };

    await expect(runFlow(run.context, run.steps)).rejects.toThrow('no answer');
    expect(outcomes(run)).toEqual([
      ['review#1', 'fixed'],
      ['fix-review-1#1', 'open'],
    ]);
  });

  test('a run nobody asked to check wording starts none', async () => {
    const run = wordingHarness({reviews: {review: [MAJOR]}});

    run.context.isWordingAsked = false;
    await runFlow(run.context, run.steps);

    expect(run.log.some((line) => line.includes('fix-review-1'))).toBe(true);
    expect(checksOf(run)).toEqual([]);
  });

  test('a review that fails keeps what the check found', async () => {
    const run = wordingHarness(
      {reviews: {review: [MAJOR]}},
      {'fix-review-1': [untrue]}
    );
    const {runReview} = run.steps;

    run.steps.runReview = async (...args) => {
      if (args[1].step === 'fix-review-1') throw new Error('no findings list');

      return runReview(...args);
    };

    await expect(runFlow(run.context, run.steps)).rejects.toThrow(
      'no findings list'
    );
    expect(outcomes(run)).toContainEqual(['prose-check#1', 'open']);
  });

  test('its limit is its own: once spent, reviews go on without it and the final check has all of its rounds', async () => {
    const redirect = {decision: 'redirect'} as const;
    const run = wordingHarness({
      judge: {'fix-review-2#1': redirect, 'fix-review-2#2': redirect},
      reviews: {...atCap, 'fix-review-2': [MAJOR, {...MAJOR, line: 40}]},
    });
    const final: [string, number | undefined][] = [];

    run.steps.runProseCheck = async (context, since) => {
      final.push([since, context.proseBudget?.checksLeft]);

      return undefined;
    };
    await runFlow(run.context, run.steps);

    expect(
      run.log.filter((line) => /^review .*fix-review/u.test(line))
    ).toHaveLength(4);
    expect(checksOf(run)).toHaveLength(3);
    expect(final).toEqual([['head-1', 3]]);
  });

  test('a finding its fix left is recorded and gets no second fix', async () => {
    const run = wordingHarness(
      {reviews: {'fix-review-1': [MAJOR], review: [MAJOR]}},
      {'fix-review-1': [untrue]}
    );
    const {runFix} = run.steps;

    run.steps.runFix = async (context, label, findings, options) => {
      const outcome = await runFix(context, label, findings, options);

      for (const finding of findings) {
        if (finding.source === 'prose-check') finding.outcome = 'open';
      }

      return outcome;
    };
    await runFlow(run.context, run.steps);

    expect(outcomes(run)).toContainEqual(['prose-check#1', 'recorded']);
    expect(run.fixed.flatMap(([, ids]) => ids)).toEqual([
      'review#1',
      'fix-review-1#1',
      'prose-check#1',
    ]);
  });
});

describe('a later check that quotes a finding again', () => {
  const answer = (overrides: Partial<Reported[number]> = {}): ProseAnswer => ({
    neighboursFile: '',
    range: 'c0..c1',
    reported: [{...untrue, ...overrides}],
    step: 'prose-check-c0',
  });

  const contextWithFound = (): {context: FlowContext; found: Finding[]} => {
    const context = flowContext(
      fakeEffects({
        onRun: ({args}) =>
          args.includes('rev-parse') ? ok(`${HEAD}\n`) : undefined,
      }),
      async () => {
        throw new Error('no call');
      }
    );

    return {context, found: recordProse(context, answer())};
  };

  test.each<[string, number, Partial<Reported[number]>]>([
    ['as it was', 1, {}],
    ['with another repair', 1, {criterion: 'brief', fix: 'Cut it.'}],
    ['on another line', 2, {line: 9}],
    ['with other text', 2, {text: 'Never reads it.'}],
  ])('one its fix left, %s, gives %d entries', (_name, entries, overrides) => {
    const {context, found} = contextWithFound();

    recordLeft(context, found, 'its fix left it');

    expect(recordProse(context, answer(overrides))).toHaveLength(entries - 1);
    expect(context.state.findings).toHaveLength(entries);
  });

  test('one quoting text that wraps over two lines is still a repeat', () => {
    const {context} = contextWithFound();
    const wrapped = answer({line: 9, text: 'It reads the file\nonce.'});
    const found = recordProse(context, wrapped);

    recordLeft(context, found, 'its fix left it');

    expect(recordProse(context, wrapped)).toEqual([]);
  });

  test('one no fix landed on gives way to the one raised again, left to fix', () => {
    const {context, found} = contextWithFound();

    recordLeft(context, found, 'no fix of it landed');

    const raised = recordProse(context, answer());

    expect(raised.map(({outcome}) => outcome)).toEqual(['open']);
    expect(context.state.findings).toEqual(raised);
    expect(raised[0]?.id).not.toBe(found[0]?.id);
  });

  test.each<[string, string[], number]>([
    ['its fix review reopened', ['re-reported after its fix'], 0],
    ['no fix was committed for', [], 1],
  ])(
    'one %s, then raised again, gives %d new entries to fix',
    (_name, notes, open) => {
      const {context, found} = contextWithFound();

      for (const finding of found) finding.notes.push(...notes);
      recordLeftAfterReview(context, found);

      expect(recordProse(context, answer())).toHaveLength(open);
    }
  );

  test('one its fix claimed to settle is a new entry', () => {
    const {context, found} = contextWithFound();

    for (const finding of found) finding.outcome = 'fixed';

    expect(recordProse(context, answer())).toHaveLength(1);
  });
});
