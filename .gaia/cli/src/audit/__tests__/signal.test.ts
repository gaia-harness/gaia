import {describe, expect, test} from 'vitest';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {THREAT_MODEL_PAGE} from '../machinery.js';
import {PATH_CLASS_KEYS, PATH_CLASSES_FILE} from '../path-classes.js';
import {specialistAuditSignal} from '../signal.js';
import type {Finding} from '../state.js';
import {fail, fakeEffects, ok} from './fake-effects.js';
import {finding, flowContext} from './fix-world.js';

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../..'
);
const SHIPPED_CLASSES = readFileSync(
  path.join(REPO_ROOT, PATH_CLASSES_FILE),
  'utf8'
);
const LEGACY_SIGNAL = JSON.stringify({
  paths: ['pnpm-lock.yaml'],
  schema: 1,
});

const signalFor = (
  changed: 'unreadable' | string[],
  options: {
    enforcement?: string[];
    findings?: Finding[];
    signalFile?: null | string;
  } = {}
): ReturnType<typeof specialistAuditSignal> => {
  const effects = fakeEffects({
    onRun: ({args, command}) =>
      command === 'git' && args.includes('--name-only') ?
        changed === 'unreadable' ?
          fail('bad revision')
        : ok(`${changed.join('\0')}\0`)
      : command === 'bash' && args.includes('enforcement-paths') ?
        ok((options.enforcement ?? []).join('\n'))
      : undefined,
  });
  const signalFile =
    options.signalFile === undefined ? SHIPPED_CLASSES : options.signalFile;

  if (signalFile !== null) {
    effects.files.set(`/machinery/${PATH_CLASSES_FILE}`, signalFile);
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

  test.each([
    '.gaia/audit/specialist-audit-signal.json',
    '.gaia/audit/full-audit-signal.json',
  ])('a merge base older than the path classes still fires on %s', (legacy) => {
    const effects = fakeEffects({
      onRun: ({args, command}) =>
        command === 'git' && args.includes('--name-only') ?
          ok('pnpm-lock.yaml\0')
        : undefined,
    });

    effects.files.set(`/machinery/${legacy}`, LEGACY_SIGNAL);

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
    PATH_CLASSES_FILE,
    '.gaia/audit/specialist-audit-signal.json',
    '.gaia/audit/full-audit-signal.json',
    THREAT_MODEL_PAGE,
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

  test('the class file without its maintainer-only keys, as shipped, is valid', () => {
    const shipped = JSON.parse(SHIPPED_CLASSES) as Record<string, unknown>;

    for (const key of Object.keys(shipped)) {
      if (key.startsWith('maintainer')) delete shipped[key];
    }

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

  test('no class file at the merge base leaves only the machinery', () => {
    expect(
      signalFor(['.github/workflows/ci.yml'], {signalFile: null}).isFired
    ).toBe(false);
  });

  test('the config is read from the merge base, so an adopter glob applies', () => {
    expect(
      signalFor(['src/billing/charge.ts'], {
        signalFile: JSON.stringify({schema: 1, specialist: ['src/billing/**']}),
      }).isFired
    ).toBe(true);
  });

  test.each(['{not json', JSON.stringify({specialist: ['a/**']})])(
    'an invalid class file is a driver error: %s',
    (signalFile) => {
      expect(() => signalFor(['a/b.ts'], {signalFile})).toThrow(
        `${PATH_CLASSES_FILE} at the merge base is not valid`
      );
    }
  );

  test.each([
    [{audtied: ['a/**']}, 'audtied'],
    [{audited: ['b/**'], releaseSkip: ['a/**']}, 'releaseSkip: a/**'],
  ])(
    'a class the file would silently ignore is a driver error: %j',
    (classes, detail) => {
      const signalFile = JSON.stringify({...classes, schema: 1});

      expect(() => signalFor(['a/b.ts'], {signalFile})).toThrow(detail);
    }
  );

  test('a class the shell reader would refuse is a driver error too', () => {
    const signalFile = JSON.stringify({audited: '**/*.sh', schema: 1});

    expect(() => signalFor(['a/b.ts'], {signalFile})).toThrow(
      `${PATH_CLASSES_FILE} at the merge base is not valid (audited: `
    );
  });

  test.each([{instruction: ['docs/?.md']}, {audited: ['src/[ab].ts']}])(
    'a glob holding ? or [ is a driver error: %j',
    (classes) => {
      const signalFile = JSON.stringify({...classes, schema: 1});

      expect(() => signalFor(['a/b.ts'], {signalFile})).toThrow('holds ? or [');
    }
  );

  test('a null class the shell reader takes as empty is accepted', () => {
    const signalFile = JSON.stringify({lightHardFull: null, schema: 1});

    expect(signalFor(['a/b.ts'], {signalFile}).isFired).toBe(false);
  });

  test("an adopter's $comment or _ key is a note, not a misspelled class", () => {
    const signalFile = JSON.stringify({
      $comment: 'tuned for a monorepo',
      _owner: 'platform',
      schema: 1,
      specialist: ['a/**'],
    });

    expect(signalFor(['a/b.ts'], {signalFile}).isFired).toBe(true);
  });

  test('any other $ key is a misspelled class, not a note', () => {
    const signalFile = JSON.stringify({$specialist: ['a/**'], schema: 1});

    expect(() => signalFor(['a/b.ts'], {signalFile})).toThrow('$specialist');
  });

  test.each([null, false])(
    'a %s class the shell reader takes as empty is accepted by both readers',
    (value) => {
      const signalFile = JSON.stringify({lightHardFull: value, schema: 1});
      const directory = mkdtempSync(path.join(tmpdir(), 'path-classes-'));
      const file = path.join(directory, 'path-classes.json');

      writeFileSync(file, signalFile);

      const shell = spawnSync(
        'bash',
        [
          '-c',
          'source "$1/.claude/hooks/lib/audit-scope.sh" && audit_scope_init "$1" "$2"',
          'bash',
          REPO_ROOT,
          file,
        ],
        {encoding: 'utf8'}
      );

      rmSync(directory, {force: true, recursive: true});

      expect(shell.status).toBe(0);
      expect(signalFor(['a/b.ts'], {signalFile}).isFired).toBe(false);
    }
  );

  test.each(PATH_CLASS_KEYS.filter((key) => key !== 'schema'))(
    'the class key %s is accepted by both readers',
    (key) => {
      const signalFile = JSON.stringify({[key]: [], schema: 1});
      const directory = mkdtempSync(path.join(tmpdir(), 'path-classes-'));
      const file = path.join(directory, 'path-classes.json');

      writeFileSync(file, signalFile);

      const shell = spawnSync(
        'bash',
        [
          '-c',
          'source "$1/.claude/hooks/lib/audit-scope.sh" && audit_scope_init "$1" "$2"',
          'bash',
          REPO_ROOT,
          file,
        ],
        {encoding: 'utf8'}
      );

      rmSync(directory, {force: true, recursive: true});

      expect(shell.status).toBe(0);
      expect(() => signalFor(['a/b.ts'], {signalFile})).not.toThrow();
    }
  );

  test.each(['Audited', 'specalist'])(
    'a misspelled class key %s is refused by both readers',
    (key) => {
      const signalFile = JSON.stringify({[key]: ['a/**'], schema: 1});
      const directory = mkdtempSync(path.join(tmpdir(), 'path-classes-'));
      const file = path.join(directory, 'path-classes.json');

      writeFileSync(file, signalFile);

      const shell = spawnSync(
        'bash',
        [
          '-c',
          'source "$1/.claude/hooks/lib/audit-scope.sh" && audit_scope_init "$1" "$2"',
          'bash',
          REPO_ROOT,
          file,
        ],
        {encoding: 'utf8'}
      );

      rmSync(directory, {force: true, recursive: true});

      expect(shell.status).toBe(1);
      expect(shell.stderr).toContain(`is not a class (${key})`);
      expect(() => signalFor(['a/b.ts'], {signalFile})).toThrow(key);
    }
  );

  test('an enforcement path fires whatever the classes say', () => {
    const file = '.claude/hooks/autonomy-gate.sh';

    expect(
      signalFor([file], {enforcement: [file], signalFile: null}).firedPaths
    ).toEqual([file]);
  });
});

describe('specialistAuditSignal: an unreadable enforcement list', () => {
  test('fires the offer', () => {
    const effects = fakeEffects({
      onRun: ({args, command}) =>
        command === 'git' && args.includes('--name-only') ? ok('a/b.ts\0')
        : command === 'bash' && args.includes('enforcement-paths') ?
          fail('syntax error')
        : undefined,
    });

    effects.files.set(`/machinery/${PATH_CLASSES_FILE}`, SHIPPED_CLASSES);

    const signal = specialistAuditSignal(
      flowContext(effects, async () => {
        throw new Error('the signal never calls a model');
      }),
      []
    );

    expect(signal.isFired).toBe(true);
    expect(signal.reasons).toEqual(['the enforcement list could not be read']);
  });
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
