/** Which findings the next attempt at an abandoned fix round takes. */
import {describe, expect, test} from 'vitest';
import {FixAbandoned} from '../fix-abandoned.js';
import {nextRerun} from '../fix-rerun.js';
import type {RerunReason} from '../fix-rerun.js';
import type {Finding} from '../state.js';
import {finding} from './fix-world.js';

describe('the next attempt at an abandoned round', () => {
  const major = finding();
  const minor = finding({id: 'review#3', severity: 'Minor'});
  const overran = finding({id: 'review#2', outcome: 'scope-exceeded'});
  const failed = new FixAbandoned('why', 'why');
  const next = (
    targets: Finding[],
    {
      error = failed,
      isMinorsOnly = false,
      used = [],
    }: {
      error?: FixAbandoned;
      isMinorsOnly?: boolean;
      used?: RerunReason[];
    } = {}
  ) => nextRerun({isMinorsOnly}, error, {targets, used: new Set(used)});

  test('leaves out what overran, then everything below Major, each once', () => {
    const targets = [major, overran, minor];

    expect(next(targets)).toEqual({
      reason: 'over-budget',
      targets: [major, minor],
    });
    expect(next(targets, {used: ['over-budget']})).toEqual({
      reason: 'without-minors',
      targets: [major],
    });
    expect(
      next(targets, {used: ['over-budget', 'without-minors']})
    ).toBeUndefined();
  });

  test('is none for a round of one kind that overran nothing', () => {
    expect(next([major])).toBeUndefined();
    expect(next([minor])).toBeUndefined();
  });

  test('takes every other severity again after an undo that abandoned the round, once', () => {
    const otherMajor = finding({id: 'review#4'});
    const error = new FixAbandoned('why', 'why', {
      findingIds: [major.id],
      kind: 'undone-fix',
    });

    expect(next([major, otherMajor], {error})).toEqual({
      reason: 'without-undone',
      targets: [otherMajor],
    });
    expect(next([major, otherMajor, minor], {error})).toEqual({
      reason: 'without-undone',
      targets: [otherMajor, minor],
    });
    expect(
      next([major, otherMajor, minor], {error, used: ['without-undone']})
    ).toEqual({reason: 'without-minors', targets: [otherMajor]});
    // With no other Major left, the undone one is tried without the Minors.
    expect(next([major, minor], {error, used: ['without-undone']})).toEqual({
      reason: 'without-minors',
      targets: [major],
    });
    // Criticals and Majors alone: leaving the undone one out is still new.
    expect(
      next([major, otherMajor], {error, used: ['without-undone']})
    ).toEqual({reason: 'without-minors', targets: [otherMajor]});
    expect(next([major], {error})).toBeUndefined();
  });

  test('leaves what a repair already undid out of the rerun without the undone one', () => {
    const otherMajor = finding({id: 'review#4'});
    const error = new FixAbandoned('why', 'why', {
      findingIds: [otherMajor.id],
      kind: 'undone-fix',
    });
    const session = {isMinorsOnly: false, undoneIds: new Set([major.id])};

    expect(
      nextRerun(session, error, {
        targets: [major, otherMajor, minor],
        used: new Set(),
      })
    ).toEqual({reason: 'without-undone', targets: [minor]});
  });

  test('takes back an undone finding after an overrun only when nothing else is left', () => {
    const otherMajor = finding({id: 'review#4'});
    const error = new FixAbandoned('why', 'why', {
      findingIds: [major.id],
      kind: 'undone-fix',
    });

    expect(next([major, otherMajor, overran], {error})).toEqual({
      reason: 'over-budget',
      targets: [otherMajor],
    });
    expect(next([major, overran], {error})).toEqual({
      reason: 'over-budget',
      targets: [major],
    });
  });

  test.each([
    {kind: 'approved-wording' as const, lines: ['a line']},
    {kind: 'unoffered-machinery' as const, publicDetail: 'a path'},
  ])(
    'after a failure of kind $kind drops only the Minors, unless the fix is of Minors alone',
    (guard) => {
      const error = new FixAbandoned('why', 'why', guard);

      expect(next([major, minor], {error})).toEqual({
        reason: 'without-minors',
        targets: [major],
      });
      expect(next([major, overran], {error})).toBeUndefined();
      expect(next([minor, overran], {error, isMinorsOnly: true})).toEqual({
        reason: 'over-budget',
        targets: [minor],
      });
    }
  );
});
