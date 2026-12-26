/** Two findings on one line, one from each review of a head: each keeps its own entry, and both go to the same fix round. */
import {describe, expect, test} from 'vitest';
import {acceptKey, numberStopping} from '../accept.js';
import type {Acceptance} from '../accept.js';
import {isSameLine} from '../re-raised-minors.js';
import {carriedFields} from '../re-report.js';
import {addFindings} from '../review.js';
import {runFlow} from '../run.js';
import {commits, finding} from './fix-world.js';
import {byId} from './loop-harness.js';
import {MAJOR, MINOR, stopOf} from './run-harness.js';
import {entry, onOneLine, withRealFix} from './same-line-world.js';

const accept = (): Acceptance => {
  const [parked] = numberStopping([
    finding({outcome: 'scope-exceeded', summary: 'the accepted defect'}),
  ]);

  if (parked === undefined) throw new Error('nothing to accept');

  return {finding: parked, reason: 'by design'};
};

describe('an accepted defect one review repeats as a Minor, on the line of a new Major the other raises', () => {
  const repeated = onOneLine({
    ...MINOR,
    id: acceptKey(accept()),
    summary: 'the accepted defect in other words',
  });
  const raised = onOneLine({...MAJOR, summary: 'a new defect'});

  test.each([
    ['the first review repeats it', [repeated], [raised], 'pr-review#1'],
    ['the PR review repeats it', [raised], [repeated], 'review#1'],
  ])(
    'the accept never settles the new Major: %s',
    async (_name, review, prReview, id) => {
      // The driver asks an idle fixer once more.
      const declined = {changes: [], entries: [entry(id, 'cannot_fix')]};
      const run = withRealFix(
        {judge: {[id]: {decision: 'park'}}, prReview, reviews: {review}},
        [declined, declined]
      );

      run.context.state.everyAccept = [accept()];

      await expect(stopOf(run)).resolves.toMatchObject({verdict: 'parked'});
      expect(run.fixerCalls()).toBe(2);
      expect(byId(run.context, id)).toMatchObject({
        outcome: 'open',
        summary: 'a new defect',
      });
    }
  );
});

describe('one defect both reviews raise and one change repairs', () => {
  test.each([
    ['two Majors', MAJOR, MAJOR],
    ['two Minors', MINOR, MINOR],
  ])('%s settle in one fix', async (_name, first, second) => {
    const run = withRealFix(
      {
        prReview: [onOneLine(second)],
        reviews: {review: [onOneLine(first)]},
      },
      [
        {
          entries: [entry('review#1', 'fixed'), entry('pr-review#1', 'fixed')],
        },
      ]
    );

    await runFlow(run.context, run.steps);

    expect(
      run.context.state.findings.map(({id, outcome}) => [id, outcome])
    ).toEqual([
      ['review#1', 'fixed'],
      ['pr-review#1', 'fixed'],
    ]);
    expect(run.fixerCalls()).toBe(1);
    expect(commits(run.world)).toHaveLength(1);
  });
});

test('a finding on line 0 cites the same place as one with no line', () => {
  const {context} = withRealFix({}, []);
  const fileLevel = {file: 'src/a.ts', severity: 'Minor', summary: 'a defect'};

  addFindings(context, 'review', [fileLevel]);
  addFindings(context, 'pr-review', [{...fileLevel, line: 0}]);

  const {findings} = context.state;

  expect(findings).toHaveLength(2);
  expect(
    findings.flatMap((earlier) =>
      findings.map((raised) => isSameLine(context, earlier, raised))
    )
  ).toEqual([true, true, true, true]);
});

test('a record’s line 0 is read in as no line', () => {
  const carried = carriedFields({
    file: 'src/a.ts',
    id: 'review#1',
    line: 0,
    severity: 'Minor',
    summary: 'a defect',
  } as unknown as Parameters<typeof carriedFields>[0]);

  expect(carried.line).toBeUndefined();
});

test('both reviews that echo one accept’s key hold one entry, never two under it', () => {
  const run = withRealFix({}, []);
  const {context} = run;
  const echoed = {
    file: 'src/a.ts',
    id: acceptKey(accept()),
    line: 3,
    severity: 'Minor',
    summary: 'the accepted defect in other words',
  };

  context.state.everyAccept = [accept()];
  addFindings(context, 'review', [echoed, {...echoed, line: 9}]);
  addFindings(context, 'pr-review', [echoed]);

  expect(context.state.findings.map(({id}) => id)).toEqual([
    echoed.id,
    'review#1',
  ]);
});
