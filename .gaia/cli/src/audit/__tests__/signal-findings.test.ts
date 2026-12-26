import {describe, expect, test} from 'vitest';
import {PATH_CLASSES_FILE} from '../path-classes.js';
import {specialistAuditSignal} from '../signal.js';
import type {Finding} from '../state.js';
import {fakeEffects, ok} from './fake-effects.js';
import {finding, flowContext} from './fix-world.js';
import {SHIPPED_CLASSES, signalFor} from './signal-fixtures.js';

describe('specialistAuditSignal: review findings', () => {
  test('a Critical or Major fires and is named', () => {
    expect(
      signalFor([], {
        findings: [
          finding({id: 'first-review#1', severity: 'Major'}),
          finding({id: 'first-review#2', severity: 'Minor'}),
        ],
      }).reasons
    ).toEqual(['the review left a Major unfixed (open): first-review#1']);
  });

  test.each(['fixed', 'refuted'] as const)(
    'a %s Critical or Major does not fire',
    (outcome) => {
      const signal = signalFor([], {
        findings: [
          finding({id: 'first-review#1', outcome, severity: 'Critical'}),
          finding({id: 'first-review#2', outcome, severity: 'Major'}),
        ],
      });

      expect(signal.isFired).toBe(false);
      expect(signal.findingCounts).toEqual({
        critical: 0,
        major: 0,
        security: 0,
      });
    }
  );

  test.each(['open', 'disputed', 'protected', 'recorded'] as const)(
    'a %s Major fires and is counted',
    (outcome) => {
      const signal = signalFor([], {
        findings: [finding({id: 'first-review#1', outcome, severity: 'Major'})],
      });

      expect(signal.reasons).toEqual([
        `the review left a Major unfixed (${outcome}): first-review#1`,
      ]);
      expect(signal.findingCounts.major).toBe(1);
    }
  );

  test('a Major the brief settled by its stated precedence does not fire', () => {
    const signal = signalFor([], {
      findings: [
        finding({
          isPrecedenceSettled: true,
          outcome: 'disputed',
          refutation: {by: 'Requirements', reason: 'R3: R2 wins'},
          severity: 'Major',
        }),
      ],
    });

    expect(signal.isFired).toBe(false);
  });

  test("a Major the brief settled on a fixer's dispute fires", () => {
    const signal = signalFor([], {
      findings: [
        finding({
          id: 'first-review#1',
          outcome: 'disputed',
          refutation: {by: 'Requirements', reason: 'R3 forbids the repair'},
          severity: 'Major',
        }),
      ],
    });

    expect(signal.reasons).toEqual([
      'the review left a Major unfixed (disputed): first-review#1',
    ]);
  });

  test('a security Major the brief settled by precedence still fires', () => {
    const signal = signalFor([], {
      findings: [
        finding({
          isPrecedenceSettled: true,
          isSecurity: true,
          outcome: 'disputed',
          refutation: {by: 'Requirements', reason: 'R3: R2 wins'},
          severity: 'Major',
        }),
      ],
    });

    expect(signal.reasons).toEqual(['the review raised 1 security finding']);
  });

  test('a security finding fires whether fixed or not', () => {
    const signal = signalFor([], {
      findings: [
        finding({isSecurity: true, outcome: 'fixed', severity: 'Major'}),
        finding({isSecurity: true, outcome: 'open', severity: 'Minor'}),
      ],
    });

    expect(signal.reasons).toEqual(['the review raised 2 security findings']);
  });

  describe('a finding marked security only by its words', () => {
    // A problem a person accepted as security on an earlier head marks it, so
    // no finding of this run is flagged.
    const worded = (overrides: Partial<Finding>): Finding =>
      finding({
        id: 'first-review#1',
        isFlaggedSecurity: false,
        isSecurity: true,
        isSecurityByWords: true,
        ...overrides,
      });

    test.each<[string, Partial<Finding>]>([
      ['a fixed Minor', {outcome: 'fixed', severity: 'Minor'}],
      ['an open Minor', {outcome: 'open', severity: 'Minor'}],
      ['a fixed Major', {outcome: 'fixed', severity: 'Major'}],
      [
        'a Major the brief settled by precedence',
        {isPrecedenceSettled: true, outcome: 'disputed', severity: 'Major'},
      ],
    ])('does not fire as %s', (_kind, overrides) => {
      const signal = signalFor([], {findings: [worded(overrides)]});

      expect(signal.isFired).toBe(false);
      expect(signal.findingCounts.security).toBe(0);
    });

    test('fires as an open Major like any other, without its id', () => {
      const signal = signalFor([], {findings: [worded({severity: 'Major'})]});

      expect(signal.reasons).toEqual([
        'the review left a Major unfixed (open): a security finding',
      ]);
      expect(signal.findingCounts).toEqual({
        critical: 0,
        major: 1,
        security: 0,
      });
    });

    test('fires by the security count in a file that holds a flagged one', () => {
      const signal = signalFor([], {
        findings: [
          worded({severity: 'Minor'}),
          finding({id: 'first-review#2', isSecurity: true, outcome: 'fixed'}),
        ],
      });

      expect(signal.reasons).toEqual(['the review raised 2 security findings']);
    });
  });

  test('a security finding fires by count only, never by detail', () => {
    const signal = signalFor([], {
      findings: [
        finding({id: 'first-review#1', isSecurity: true, severity: 'Major'}),
        finding({id: 'first-review#2', isSecurity: true, severity: 'Minor'}),
      ],
    });

    expect(signal.reasons).toEqual(['the review raised 2 security findings']);
  });

  test.each([
    ['an accepted finding', finding({outcome: 'scope-exceeded'})],
    [
      'a recorded sibling the review marked',
      finding({isSibling: true, outcome: 'recorded', summary: 'elsewhere'}),
    ],
    [
      'a recorded sibling the fixer reported',
      finding({outcome: 'recorded', source: 'sibling', summary: 'elsewhere'}),
    ],
  ])('%s does not fire', (_kind, settled) => {
    const effects = fakeEffects({
      onRun: ({args, command}) =>
        command === 'git' && args.includes('--name-only') ? ok('') : undefined,
    });

    effects.files.set(`/machinery/${PATH_CLASSES_FILE}`, SHIPPED_CLASSES);
    const context = flowContext(effects, async () => {
      throw new Error('the signal never calls a model');
    });

    context.state.everyAccept = [
      {finding: {...finding(), number: 1}, reason: 'by design'},
    ];

    expect(specialistAuditSignal(context, [settled]).reasons).toEqual([]);
  });

  test('an accepted Major the fix left open still fires', () => {
    const effects = fakeEffects({
      onRun: ({args, command}) =>
        command === 'git' && args.includes('--name-only') ? ok('') : undefined,
    });

    effects.files.set(`/machinery/${PATH_CLASSES_FILE}`, SHIPPED_CLASSES);
    const context = flowContext(effects, async () => {
      throw new Error('the signal never calls a model');
    });

    context.state.everyAccept = [
      {finding: {...finding(), number: 1}, reason: 'by design'},
    ];

    expect(specialistAuditSignal(context, [finding()]).isFired).toBe(true);
  });

  test.each([
    ['an earlier head fires', false, true],
    ['this head does not fire', true, false],
  ])(
    'on the default route, a recorded Major whose conflict accept is on %s',
    (_name, isOnThisHead, isFired) => {
      const effects = fakeEffects({
        onRun: ({args, command}) =>
          command === 'git' && args.includes('--name-only') ?
            ok('')
          : undefined,
      });

      effects.files.set(`/machinery/${PATH_CLASSES_FILE}`, SHIPPED_CLASSES);
      const context = flowContext(effects, async () => {
        throw new Error('the signal never calls a model');
      });
      const accept = {
        finding: {...finding(), isConflict: true, number: 1},
        reason: 'R1 is the intended behavior',
      };

      context.state.route = 'default';
      context.state.everyAccept = [accept];
      context.state.headAccepts = isOnThisHead ? [accept] : [];

      expect(
        specialistAuditSignal(context, [finding({outcome: 'recorded'})]).isFired
      ).toBe(isFired);
    }
  );

  test('Minor findings alone do not fire', () => {
    expect(
      signalFor([], {findings: [finding({severity: 'Minor'})]}).isFired
    ).toBe(false);
  });
});
