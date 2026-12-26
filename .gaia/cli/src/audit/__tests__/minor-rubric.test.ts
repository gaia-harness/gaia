import {describe, expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {
  driverDeferral,
  isLoopAuthoredMinor,
  parkOnAuthoredLeftStanding,
} from '../minor-rubric.js';
import type {RaisedIn} from '../minor-rubric.js';
import type {Finding, LoopContext} from '../state.js';
import {emptyAuditState, PROSE_SOURCE} from '../state.js';
import {finding} from './comment-fixtures.js';

describe('driverDeferral', () => {
  test.each([
    [
      'an open Minor raised in a round still to be fixed',
      'open',
      'round',
      undefined,
    ],
    ['a Minor whose fix reaches a protected path', 'protected', 'round', 3],
    [
      'a Minor whose fix exceeds its scope budget',
      'scope-exceeded',
      'round',
      3,
    ],
    ['reach outranks the last fix review', 'protected', 'last-fix-review', 3],
    ['a Minor raised by the last fix review', 'open', 'last-fix-review', 5],
    ['a Minor raised after the last fix round', 'open', 'after-last-round', 4],
  ] as const)('%s', (_name, outcome, raisedIn: RaisedIn, criterion) => {
    const deferral = driverDeferral(
      finding({outcome, severity: 'Minor'}),
      raisedIn
    );

    expect(deferral?.criterion).toBe(criterion);
    expect(deferral?.by).toBe(criterion === undefined ? undefined : 'driver');
  });
});

const isAuthored = (entry: Finding): boolean => entry.file === 'src/new.ts';

const parks = (overrides: Partial<Finding>): boolean => {
  try {
    parkOnAuthoredLeftStanding(
      {
        state: {
          ...emptyAuditState(),
          findings: [
            finding({file: 'src/hole.ts', isSecurity: true, summary: 'a hole'}),
            finding({file: 'src/new.ts', ...overrides}),
          ],
        },
      },
      isAuthored
    );

    return false;
  } catch (error) {
    if (error instanceof AuditStop) return error.verdict === 'parked';

    throw error;
  }
};

describe('parkOnAuthoredLeftStanding', () => {
  test.each([
    [
      'an authored Minor left recorded',
      {outcome: 'recorded', severity: 'Minor'},
      true,
    ],
    ['an authored Minor left open', {outcome: 'open', severity: 'Minor'}, true],
    [
      'an authored polish finding',
      {outcome: 'polish', severity: 'Minor'},
      true,
    ],
    [
      'an authored Major on a protected path',
      {outcome: 'protected', severity: 'Major'},
      true,
    ],
    ['an authored Minor fixed', {outcome: 'fixed', severity: 'Minor'}, false],
    [
      'an authored Minor refuted',
      {outcome: 'refuted', severity: 'Minor'},
      false,
    ],
    [
      'a pre-existing Minor left recorded',
      {file: 'src/old.ts', outcome: 'recorded', severity: 'Minor'},
      false,
    ],
    [
      'an authored security finding left recorded',
      {isSecurity: true, outcome: 'recorded', severity: 'Minor'},
      false,
    ],
    [
      'an authored Minor that only repeats the words of a security finding',
      {
        isFlaggedSecurity: false,
        isSecurity: true,
        outcome: 'recorded',
        severity: 'Minor',
        summary: 'a hole',
      },
      true,
    ],
  ] as const)('%s', (_name, overrides, expected) => {
    expect(parks(overrides)).toBe(expected);
  });
});

describe('isLoopAuthoredMinor', () => {
  const loop: LoopContext = {
    isAuthored: () => true,
    isUnacceptedAuthored: () => true,
  };

  test.each([
    ['a review Minor on authored lines', 'first-review', true],
    ['a prose-check Minor, which bounds its own fixes', PROSE_SOURCE, false],
  ])('%s', (_name, source, expected) => {
    expect(
      isLoopAuthoredMinor(
        {loop, state: emptyAuditState()},
        finding({severity: 'Minor', source})
      )
    ).toBe(expected);
  });
});
