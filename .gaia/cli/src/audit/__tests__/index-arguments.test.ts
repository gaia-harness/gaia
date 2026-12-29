import {describe, expect, test} from 'vitest';
import {parseAuditArguments} from '../arguments.js';
import {offerLine} from '../closing-lines.js';
import type {AuditState} from '../state.js';
import {emptyAuditState} from '../state.js';

describe('parseAuditArguments', () => {
  test.each<[string[], string]>([
    [['review'], 'expected `run`'],
    [['run'], '--pr needs a PR number'],
    [['run', '--pr', '5', '--loop'], 'unknown flag: --loop'],
    [['run', '--pr', '0'], '--pr needs a PR number'],
    [
      ['run', '--pr', '5', '--root', 'relative'],
      '--root needs an absolute path',
    ],
  ])('%j is refused', (argv, message) => {
    expect(parseAuditArguments(argv, '/x')).toEqual({message, ok: false});
  });

  test('takes the PR, root and base', () => {
    expect(
      parseAuditArguments(
        ['run', '--pr', '5', '--root', '/tree', '--base', 'dev'],
        '/x'
      )
    ).toEqual({
      ok: true,
      value: {
        baseBranch: 'dev',
        isAfterStop: false,
        isKeepTemp: false,
        isProgress: false,
        isSpecialist: false,
        isWordingAsked: false,
        pr: 5,
        root: '/tree',
      },
    });
  });

  test('--specialist asks for the specialist audit instead of the default one', () => {
    expect(
      parseAuditArguments(
        ['run', '--specialist', '--pr', '5', '--root', '/t'],
        '/x'
      )
    ).toEqual({
      ok: true,
      value: {
        isAfterStop: false,
        isKeepTemp: false,
        isProgress: false,
        isSpecialist: true,
        isWordingAsked: false,
        pr: 5,
        root: '/t',
      },
    });
  });

  test('--after-stop says that a person wants the audits to go on', () => {
    expect(
      parseAuditArguments(
        ['run', '--pr', '5', '--after-stop', '--root', '/t'],
        '/x'
      )
    ).toMatchObject({ok: true, value: {isAfterStop: true, pr: 5}});
  });

  test('--progress asks for stage lines on stderr', () => {
    expect(
      parseAuditArguments(
        ['run', '--pr', '5', '--progress', '--root', '/t'],
        '/x'
      )
    ).toEqual({
      ok: true,
      value: {
        isAfterStop: false,
        isKeepTemp: false,
        isProgress: true,
        isSpecialist: false,
        isWordingAsked: false,
        pr: 5,
        root: '/t',
      },
    });
  });

  test('--keep-temp asks to keep the run temp root', () => {
    expect(
      parseAuditArguments(
        ['run', '--keep-temp', '--pr', '5', '--root', '/t'],
        '/x'
      )
    ).toMatchObject({ok: true, value: {isKeepTemp: true}});
  });

  test.each([[[]], [['--specialist']]])(
    '--wording asks for the wording check beside %j',
    (audit) => {
      expect(
        parseAuditArguments(
          ['run', ...audit, '--wording', '--pr', '5', '--root', '/t'],
          '/x'
        )
      ).toMatchObject({ok: true, value: {isWordingAsked: true}});
    }
  );
});

const state = (overrides: Partial<AuditState>): AuditState => ({
  ...emptyAuditState(),
  ...overrides,
});

const NO_COUNTS = {
  findingCounts: {critical: 0, major: 0, security: 0},
  firedPaths: [],
};

describe('offerLine', () => {
  test('an audit names what fired, or that nothing did', () => {
    expect(
      offerLine(
        state({
          route: 'default',
          specialistAuditSignal: {
            ...NO_COUNTS,
            isFired: true,
            reasons: ['a changed', 'b changed'],
          },
        })
      )
    ).toBe('specialist audit offered: a changed; b changed');
    expect(
      offerLine(
        state({
          route: 'default',
          specialistAuditSignal: {...NO_COUNTS, isFired: false, reasons: []},
        })
      )
    ).toBe('specialist audit not offered');
  });

  test('an escalated or specialist audit, or one stopped before the signal, prints no offer', () => {
    expect(
      offerLine(
        state({
          route: 'specialist',
          specialistAuditSignal: {...NO_COUNTS, isFired: true, reasons: ['x']},
        })
      )
    ).toBeUndefined();
    expect(offerLine(state({route: 'default'}))).toBeUndefined();
  });
});
