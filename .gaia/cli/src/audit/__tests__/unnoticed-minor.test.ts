/** A Minor the review shows no user would notice is listed, not fixed, in this run and in later ones; in any doubt it is fixed. */
import {describe, expect, test} from 'vitest';
import {
  beforeFixReview,
  settleHeldBreaks,
  settleMinorBreaks,
  unnamedRepairs,
} from '../fix-breaks.js';
import {settleLeftovers} from '../leftover-settle.js';
import {authoredOpenMinors} from '../minor-rubric.js';
import {dropReRaised} from '../re-raised-minors.js';
import {heldRunFindings} from '../review-scope.js';
import {addFindings} from '../review.js';
import {PR_BODY_FILE} from '../state.js';
import type {Finding, FlowContext} from '../state.js';
import {fakeEffects, ok} from './fake-effects.js';
import {finding, flowContext} from './fix-world.js';

const BOTH = {
  nearest_requirement: 'none',
  unnoticed_because: 'only a reader of the source sees the name',
};

const raised = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  file: 'src/a.ts',
  line: 3,
  severity: 'Minor',
  summary: 'a helper has a vague name',
  ...overrides,
});

// Every line is the pull request's own, so a fix takes any ordinary Minor.
const newRun = (): FlowContext =>
  flowContext(
    fakeEffects({onRun: () => ok('')}),
    async () => {
      throw new Error('no model call expected');
    },
    {isUnacceptedAuthored: () => true}
  );

// A Minor with both answers, held under a security finding in its file.
const coveredMinor = () => {
  const context = newRun();
  const [cover, minor] = addFindings(context, 'review', [
    raised({security: true, severity: 'Major', summary: 'a token leaks'}),
    raised(BOTH),
  ]);

  if (cover === undefined || minor === undefined) {
    throw new Error('both findings are raised');
  }

  return {context, cover, minor};
};

describe('a Minor a review raises', () => {
  test('with both answers is listed with its own reason, and no fix takes it', () => {
    const context = newRun();
    const added = addFindings(context, 'review', [raised(BOTH)]);

    expect(authoredOpenMinors(context, added)).toEqual([]);

    settleLeftovers(context);

    expect(context.state.leftovers).toMatchObject([
      {summary: 'a helper has a vague name', tag: 'No user would notice'},
    ]);
  });

  test('under a security finding in its file keeps the answers for a hold that ends', () => {
    const {minor} = coveredMinor();

    expect(minor.outcome).toBe('open');
    expect(minor.unnoticedNote).toContain(BOTH.unnoticed_because);
  });

  test.each<[string, string, Partial<Finding>]>([
    ['as the same Minor', 'Minor', {}],
    [
      'as a Major a challenger downgrades',
      'Major',
      {challenger: 'downgrade', severity: 'Minor'},
    ],
  ])(
    'loses the answers when a fix review reports it again %s without them',
    (_name, severity, ruling) => {
      const {context, cover, minor} = coveredMinor();
      const repairs = unnamedRepairs(context, 'c1');
      const earlier = beforeFixReview(context);
      const found = addFindings(context, 'fix-review-1', [
        raised({id: minor.id, severity, worked_before: true}),
      ]);

      expect(minor.severity).toBe(severity);

      Object.assign(minor, ruling);
      settleMinorBreaks(context, {
        earlier,
        found,
        isEachAnswered: true,
        repairs,
      });
      cover.outcome = 'refuted';
      settleHeldBreaks(context);

      expect(minor).toMatchObject({admittedAs: 'fix-break', outcome: 'open'});
      expect(minor.recordedTag).toBeUndefined();
    }
  );

  test('is listed once the hold ends when a fix review reports it again with both answers', () => {
    const {context, cover, minor} = coveredMinor();
    const repairs = unnamedRepairs(context, 'c1');
    const earlier = beforeFixReview(context);
    const found = addFindings(context, 'fix-review-1', [
      raised({...BOTH, id: minor.id, worked_before: true}),
    ]);

    settleMinorBreaks(context, {
      earlier,
      found,
      isEachAnswered: true,
      repairs,
    });
    cover.outcome = 'refuted';
    settleHeldBreaks(context);

    expect(minor).toMatchObject({
      outcome: 'recorded',
      recordedTag: 'No user would notice',
    });
    expect(minor.admittedAs).toBeUndefined();
  });

  test('is repaired once the hold ends when its fix did not hold and it comes back with both answers', () => {
    const {context, cover, minor} = coveredMinor();

    minor.outcome = 'fixed';

    const repairs = unnamedRepairs(context, 'c1');
    const earlier = beforeFixReview(context);
    const found = addFindings(context, 'fix-review-1', [
      raised({...BOTH, id: minor.id, worked_before: true}),
    ]);

    settleMinorBreaks(context, {
      earlier,
      found,
      isEachAnswered: true,
      repairs,
    });
    cover.outcome = 'refuted';
    settleHeldBreaks(context);

    expect(minor).toMatchObject({admittedAs: 'fix-break', outcome: 'open'});
    expect(minor.recordedTag).toBeUndefined();
  });

  test.each<[string, Record<string, unknown>]>([
    ['gives neither answer', {}],
    ['does not say why no user would notice', {unnoticed_because: undefined}],
    ['says so with an empty text', {unnoticed_because: ' '}],
    ['names no nearest requirement', {nearest_requirement: undefined}],
    [
      'breaks a requirement',
      {requirement: {id: 'R9', text: 'not in the brief'}},
    ],
    ['is a security finding', {security: true}],
    ['is security only by its category', {category: 'Security'}],
    ['is a Major', {severity: 'Major'}],
    ['has a severity nobody knows', {severity: 'Low'}],
    ["is on the pull request's description", {file: PR_BODY_FILE}],
  ])('is not listed that way when it %s', (name, overrides) => {
    const context = newRun();
    const answers = name === 'gives neither answer' ? {} : BOTH;
    const [added] = addFindings(context, 'review', [
      raised({...answers, ...overrides}),
    ]);

    expect(added?.outcome).toBe('open');
    expect(added?.recordedTag).toBeUndefined();
  });
});

// A later run over the record of a run that listed one.
const laterRun = (): FlowContext => {
  const earlier = newRun();

  addFindings(earlier, 'review', [raised(BOTH)]);

  const context = newRun();

  context.state.tier = {
    ancestor: 'a'.repeat(40),
    isSpecialistSeed: false,
    paths: ['src/a.ts'],
    priorFindings: heldRunFindings(earlier.state.findings),
    reason: 'delta',
    tier: 'delta',
  };

  return context;
};

describe('a later run', () => {
  test.each<[string, Record<string, unknown>, string]>([
    ['as the same Minor stays listed', {}, 'recorded'],
    ['as a Major is open again', {severity: 'Major'}, 'open'],
    ['as a Critical is open again', {severity: 'Critical'}, 'open'],
    ['as a security finding is open again', {security: true}, 'open'],
    [
      'as security by its category is open again',
      {category: 'security'},
      'open',
    ],
    [
      'as breaking a requirement is open again',
      {requirement: {id: 'R1', text: 'a stated text'}},
      'open',
    ],
  ])('that reports one again by its id %s', (_name, overrides, outcome) => {
    const context = laterRun();

    addFindings(context, 'review', [raised({id: 'review#1', ...overrides})]);

    expect(context.state.findings).toMatchObject([{id: 'review#1', outcome}]);
    expect(context.state.findings[0]?.recordedTag).toBe(
      outcome === 'open' ? undefined : 'No user would notice'
    );
  });

  test.each<[string, Partial<ReturnType<typeof finding>>, string]>([
    ['is folded into the listed one', {}, 'review#1'],
    [
      'is fixed when it breaks a requirement',
      {requirement: {id: 'R1', text: 'a stated text'}},
      'pr-review#1',
    ],
    [
      'is fixed when its category is security',
      {category: 'security'},
      'pr-review#1',
    ],
  ])(
    'that raises one again under a new id, in the same words, %s',
    (_name, overrides, kept) => {
      const context = newRun();

      addFindings(context, 'review', [raised(BOTH)]);

      const listed = context.state.findings.map((held) =>
        Object.assign(held, {raisedAt: 'head-1'})
      );
      const again = finding({
        ...overrides,
        file: 'src/a.ts',
        id: 'pr-review#1',
        line: 3,
        raisedAt: 'head-1',
        severity: 'Minor',
        summary: 'a helper has a vague name',
      });

      context.state.findings.push(again);
      dropReRaised(context, [again], listed);

      expect(context.state.findings.map(({id}) => id).join(',')).toBe(kept);
    }
  );

  test('that names a broken requirement on a line the pull request did not write keeps its claim', () => {
    const context = newRun();

    context.isUnacceptedAuthored = () => false;
    addFindings(context, 'review', [raised(BOTH)]);

    const listed = context.state.findings.map((held) =>
      Object.assign(held, {raisedAt: 'head-1'})
    );
    const again = finding({
      file: 'src/a.ts',
      id: 'pr-review#1',
      line: 3,
      raisedAt: 'head-1',
      requirement: {id: 'R1', text: 'a stated text'},
      severity: 'Minor',
      summary: 'a helper has a vague name',
    });

    context.state.findings.push(again);
    dropReRaised(context, [again], listed);

    expect(context.state.findings.map(({id}) => id)).toEqual(['pr-review#1']);
  });
});
