import {describe, expect, test} from 'vitest';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {SIGNAL_FILE, specialistAuditSignal} from '../signal.js';
import type {Finding} from '../state.js';
import {fail, fakeEffects, ok} from './fake-effects.js';
import {finding, flowContext} from './fix-world.js';

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../..'
);
const SHIPPED_SIGNAL = readFileSync(path.join(REPO_ROOT, SIGNAL_FILE), 'utf8');

const signalFor = (
  changed: 'unreadable' | string[],
  options: {findings?: Finding[]; signalFile?: null | string} = {}
): ReturnType<typeof specialistAuditSignal> => {
  const effects = fakeEffects({
    onRun: ({args, command}) =>
      command === 'git' && args.includes('--name-only') ?
        changed === 'unreadable' ?
          fail('bad revision')
        : ok(`${changed.join('\0')}\0`)
      : undefined,
  });
  const signalFile =
    options.signalFile === undefined ? SHIPPED_SIGNAL : options.signalFile;

  if (signalFile !== null) {
    effects.files.set(`/machinery/${SIGNAL_FILE}`, signalFile);
  }

  return specialistAuditSignal(
    flowContext(effects, async () => {
      throw new Error('the signal never calls a model');
    }),
    options.findings ?? []
  );
};

describe('specialistAuditSignal: changed paths', () => {
  test('nothing fires on an ordinary change', () => {
    expect(signalFor(['apps/web/app/components/button.tsx'])).toEqual({
      findingCounts: {critical: 0, major: 0, security: 0},
      firedPaths: [],
      isFired: false,
      reasons: [],
    });
  });

  test.each([
    '.github/workflows/ci.yml',
    'apps/web/package.json',
    'pnpm-lock.yaml',
    'apps/api/auth/session.ts',
    'apps/web/app/middleware/guard.ts',
    'apps/web/app/sessions.server/store.ts',
  ])('the shipped config fires on %s', (file) => {
    expect(signalFor([file])).toEqual({
      findingCounts: {critical: 0, major: 0, security: 0},
      firedPaths: [file],
      isFired: true,
      reasons: [`${file} changed`],
    });
  });

  test('a merge base older than the rename still fires on the signal file under its previous name', () => {
    const effects = fakeEffects({
      onRun: ({args, command}) =>
        command === 'git' && args.includes('--name-only') ?
          ok('pnpm-lock.yaml\0')
        : undefined,
    });

    effects.files.set(
      '/machinery/.gaia/audit/full-audit-signal.json',
      SHIPPED_SIGNAL
    );

    const signal = specialistAuditSignal(
      flowContext(effects, async () => {
        throw new Error('the signal never calls a model');
      }),
      []
    );

    expect(signal.firedPaths).toEqual(['pnpm-lock.yaml']);
    expect(signal.isFired).toBe(true);
  });

  test('a filename containing "session" outside an auth path does not fire', () => {
    expect(signalFor(['.gaia/cli/src/fix-session.ts']).isFired).toBe(false);
  });

  test('hooks and agent files alone do not fire', () => {
    expect(
      signalFor([
        '.claude/hooks/block-pattern-kill.sh',
        '.claude/agents/statusline-setup.md',
      ]).isFired
    ).toBe(false);
  });

  test.each([
    '.gaia/audit/prompts/distiller.md',
    '.gaia/scripts/audit-code-review-child.sh',
    '.gaia/autonomy-protected-paths.json',
    SIGNAL_FILE,
    '.gaia/audit/full-audit-signal.json',
  ])('the audit machinery fires on %s whatever the config says', (file) => {
    expect(signalFor([file], {signalFile: null}).isFired).toBe(true);
  });

  test('the maintainer-only key fires on the audit driver source in this repo', () => {
    expect(signalFor(['.gaia/cli/src/audit/default-flow.ts'])).toEqual({
      findingCounts: {critical: 0, major: 0, security: 0},
      firedPaths: ['.gaia/cli/src/audit/default-flow.ts'],
      isFired: true,
      reasons: ['.gaia/cli/src/audit/default-flow.ts changed'],
    });
  });

  test('a signal file without the maintainer-only key, as shipped, is valid', () => {
    const shipped = JSON.parse(SHIPPED_SIGNAL) as Record<string, unknown>;

    delete shipped.maintainerPaths;

    expect(
      signalFor(['.gaia/cli/src/audit/default-flow.ts', 'pnpm-lock.yaml'], {
        signalFile: JSON.stringify(shipped),
      }).reasons
    ).toEqual(['pnpm-lock.yaml changed']);
  });

  test('a changed path with a non-ASCII byte still matches a signal glob', () => {
    expect(signalFor(['packages/caf\u00E9/package.json']).isFired).toBe(true);
  });

  test('names three paths and counts the rest', () => {
    expect(
      signalFor([
        'pnpm-lock.yaml',
        'a/package.json',
        'b/package.json',
        'c/package.json',
        'd/package.json',
      ]).reasons
    ).toEqual([
      'pnpm-lock.yaml changed',
      'a/package.json changed',
      'b/package.json changed',
      '2 more signal paths changed',
    ]);
  });

  test('an unreadable diff fires rather than passing silently', () => {
    expect(signalFor('unreadable')).toEqual({
      findingCounts: {critical: 0, major: 0, security: 0},
      firedPaths: undefined,
      isFired: true,
      reasons: ['the changed paths could not be read'],
    });
  });

  test('no signal file at the merge base leaves only the machinery', () => {
    expect(
      signalFor(['.github/workflows/ci.yml'], {signalFile: null}).isFired
    ).toBe(false);
  });

  test('the config is read from the merge base, so an adopter glob applies', () => {
    expect(
      signalFor(['src/billing/charge.ts'], {
        signalFile: JSON.stringify({paths: ['src/billing/**'], schema: 1}),
      }).isFired
    ).toBe(true);
  });

  test.each(['{not json', JSON.stringify({paths: ['a/**']})])(
    'an invalid signal file is a driver error: %s',
    (signalFile) => {
      expect(() => signalFor(['a/b.ts'], {signalFile})).toThrow(
        `${SIGNAL_FILE} at the merge base is not a valid signal file`
      );
    }
  );
});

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

  test('a security finding fires whether fixed or not', () => {
    const signal = signalFor([], {
      findings: [
        finding({isSecurity: true, outcome: 'fixed', severity: 'Major'}),
        finding({isSecurity: true, outcome: 'open', severity: 'Minor'}),
      ],
    });

    expect(signal.reasons).toEqual(['the review raised 2 security findings']);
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

  test('Minor findings alone do not fire', () => {
    expect(
      signalFor([], {findings: [finding({severity: 'Minor'})]}).isFired
    ).toBe(false);
  });
});
