import {describe, expect, test} from 'vitest';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import type {ProcessResult} from '../../util/run-process.js';
import type {AuditRecord} from '../record.js';
import type {FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import {planTier} from '../tier.js';
import type {TierPlan} from '../tier.js';
import type {RunCall} from './fake-effects.js';
import {fail, fakeEffects, ok} from './fake-effects.js';

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '../../../../..');
const MACHINERY = '/machinery';
const RECORDS = '/main/.gaia/local/protected/audit';
const DRIVER = '/main/.gaia/cli/gaia';
const BASE = 'b'.repeat(40);
const SEED = 'a'.repeat(40);
const READ = 'c'.repeat(40);
const HEAD = 'f'.repeat(40);

type World = {
  /** Paths the branch changed since the seed's reviewed head. */
  changed?: string[];
  enforcement?: string[];
  /** Each file's text at the reviewed head and at HEAD. */
  files?: Record<string, [string, string]>;
  hasDeltaPrompt?: boolean;
  hasMerge?: boolean;
  isListUnreadable?: boolean;
  /** Lines the instruction files hold that mention `wiki/`. */
  mentions?: string;
  notAncestor?: boolean;
  protectedPaths?: string[];
  protectionUnknown?: boolean;
  records?: Partial<AuditRecord>[];
  securityRecord?: string;
  seen?: boolean;
};

const record = (overrides: Partial<AuditRecord> = {}): AuditRecord => ({
  audit_folder: '/f',
  base: BASE,
  driver: DRIVER,
  findings: [{file: 'src/x.ts', severity: 'Minor', summary: 'left standing'}],
  head: SEED,
  pr: 12,
  reason: 'clean',
  reviewed: true,
  reviewed_head: READ,
  route: 'default',
  route_reason: 'one review',
  schema: 1,
  tier: 'full',
  verdict: 'clean',
  written_at: '2026-12-11T00:00:00.000Z',
  ...overrides,
});

const listing = (world: World): ProcessResult => {
  if (world.isListUnreadable === true) return fail();

  return ok(
    [
      ...(world.records ?? [record()]).map(
        (entry) => `record-${entry.head ?? SEED}.json`
      ),
      ...(world.seen === true ? ['security-seen-12'] : []),
      ...(world.securityRecord === undefined ? [] : ['security-12.json']),
    ].join('\n')
  );
};

const bashAnswer = (
  world: World,
  args: readonly string[]
): ProcessResult | undefined => {
  if (args.includes('enforcement-paths')) {
    return ok((world.enforcement ?? []).join('\n'));
  }

  if (!args.includes('confirm-protected-path')) return undefined;

  if (world.protectionUnknown === true) return fail('', 2);

  return (world.protectedPaths ?? []).includes(args.at(-1) ?? '') ?
      ok()
    : fail('', 1);
};

const shown = (world: World, spec = ''): ProcessResult => {
  const [revision = '', file = ''] = spec.split(':');
  const sides = world.files?.[file];

  if (sides === undefined) return fail();

  return ok(revision === 'HEAD' ? sides[1] : sides[0]);
};

const gitAnswer = (
  world: World,
  rest: readonly string[]
): ProcessResult | undefined => {
  const answers: Record<string, () => ProcessResult> = {
    grep: () =>
      world.mentions === undefined ? fail('', 1) : ok(world.mentions),
    'merge-base': () => (world.notAncestor === true ? fail('', 1) : ok()),
    'rev-list': () => ok(world.hasMerge === true ? 'm\n' : ''),
    'rev-parse': () => ok(`${HEAD}\n`),
    show: () => shown(world, rest[1]),
  };
  const verb = answers[rest[0] ?? ''];

  if (verb !== undefined) return verb();

  if (rest.includes('--raw')) return ok('');

  if (rest.includes('--name-only')) {
    return ok((world.changed ?? ['wiki/concepts/A.md']).join('\0'));
  }

  return undefined;
};

const answer =
  (world: World) =>
  ({args, command}: RunCall): ProcessResult | undefined => {
    if (command === 'ls') return listing(world);

    if (command === 'bash') return bashAnswer(world, args);

    return command === 'git' ? gitAnswer(world, args.slice(2)) : undefined;
  };

const plan = (
  world: World = {},
  {isSpecialist = false}: {isSpecialist?: boolean} = {}
): TierPlan => {
  const effects = fakeEffects({onRun: answer(world)});

  effects.files.set(
    `${MACHINERY}/.gaia/audit/path-classes.json`,
    readFileSync(
      path.join(REPOSITORY_ROOT, '.gaia/audit/path-classes.json'),
      'utf8'
    )
  );

  if (world.hasDeltaPrompt !== false) {
    effects.files.set(
      `${MACHINERY}/.gaia/audit/prompts/review-delta.md`,
      'Review only.'
    );
  }

  for (const entry of world.records ?? [record()]) {
    effects.files.set(
      `${RECORDS}/record-${entry.head ?? SEED}.json`,
      JSON.stringify(record(entry))
    );
  }

  if (world.securityRecord !== undefined) {
    effects.files.set(`${RECORDS}/security-12.json`, world.securityRecord);
  }

  const context: FlowContext = {
    auditFolder: '/f',
    base: BASE,
    briefFile: '/f/brief.md',
    call: async () => {
      throw new Error('no model call');
    },
    effects,
    hasRequirements: false,
    isMaintainerRepo: false,
    isUnattendedAutonomy: false,
    machineryRoot: MACHINERY,
    mainRoot: '/main',
    pr: 12,
    preAuditHead: HEAD,
    root: '/tree',
    runFolder: '/run',
    state: emptyAuditState(),
  };

  return planTier(context, {driver: DRIVER, isSpecialist});
};

const PROSE_PAGE: [string, string] = ['Old sentence.\n', 'New sentence.\n'];

describe('a narrow tier is planned', () => {
  test('prose only, for a reworded non-instruction page after a clean record', () => {
    expect(plan({files: {'wiki/concepts/A.md': PROSE_PAGE}})).toMatchObject({
      ancestor: READ,
      tier: 'prose',
    });
  });

  test('a delta from the head the seed review read, carrying its findings', () => {
    expect(plan({changed: ['src/a.ts']})).toMatchObject({
      ancestor: READ,
      priorFindings: [{summary: 'left standing'}],
      reason: `changes since ${READ.slice(0, 9)}`,
      tier: 'delta',
    });
  });

  test('an empty security record does not block it', () => {
    expect(
      plan({changed: ['src/a.ts'], securityRecord: '{"findings":[]}'}).tier
    ).toBe('delta');
  });
});

describe('the prose tier is refused, leaving a delta', () => {
  test.each<[string, World]>([
    [
      'instruction prose by glob',
      {
        changed: ['.claude/rules/x.md'],
        files: {'.claude/rules/x.md': PROSE_PAGE},
      },
    ],
    [
      'a skill template GAIA installs',
      {
        changed: ['.gaia/templates/react-doctor/SKILL.md'],
        files: {'.gaia/templates/react-doctor/SKILL.md': PROSE_PAGE},
      },
    ],
    [
      'a migration Claude runs',
      {
        changed: ['.gaia/migrations/2.4.0.md'],
        files: {'.gaia/migrations/2.4.0.md': PROSE_PAGE},
      },
    ],
    [
      'a wiki page an instruction file names',
      {
        files: {'wiki/concepts/A.md': PROSE_PAGE},
        mentions: 'Read wiki/concepts/A.md and run it.\n',
      },
    ],
    [
      'a comment-only code change',
      {
        changed: ['src/a.ts'],
        files: {
          'src/a.ts': ['// old\nconst a = 1;\n', '// new\nconst a = 1;\n'],
        },
      },
    ],
    [
      'a parked seed',
      {
        files: {'wiki/concepts/A.md': PROSE_PAGE},
        records: [{verdict: 'parked'}],
      },
    ],
    [
      'a merge commit in the delta',
      {files: {'wiki/concepts/A.md': PROSE_PAGE}, hasMerge: true},
    ],
  ])('%s', (_kind, world) => {
    expect(plan(world).tier).toBe('delta');
  });
});

describe('the full audit is planned', () => {
  test.each<[string, World, string]>([
    [
      'the records cannot be listed',
      {isListUnreadable: true},
      'the audit records could not be listed',
    ],
    [
      'an earlier run raised a security finding',
      {seen: true},
      'an earlier run on this pull request raised a security finding',
    ],
    [
      'the security record holds a finding',
      {securityRecord: '{"findings":[{"file":"src/a.ts"}]}'},
      'the security record holds a finding',
    ],
    [
      'the security record cannot be read',
      {securityRecord: 'not json'},
      'the security record could not be read',
    ],
    [
      'an earlier run on this pull request wrote no tier, so its security history is unknown',
      {
        records: [
          {},
          {
            findings: undefined,
            head: 'e'.repeat(40),
            reviewed: undefined,
            reviewed_head: undefined,
            tier: undefined,
            written_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
      'an earlier run on this pull request predates its security-seen marker',
    ],
    [
      'the merge base has no scoped review prompt',
      {hasDeltaPrompt: false},
      'the merge base has no scoped review prompt',
    ],
    [
      'the seed review never finished',
      {records: [{reviewed: false}]},
      'no earlier reviewed record on this branch',
    ],
    [
      'the seed was interrupted',
      {records: [{verdict: 'interrupted'}]},
      'no earlier reviewed record on this branch',
    ],
    [
      'the seed was written by another driver',
      {records: [{driver: '/elsewhere/gaia'}]},
      'no earlier reviewed record on this branch',
    ],
    [
      'the seed is for another pull request',
      {records: [{pr: 13}]},
      'no earlier reviewed record on this branch',
    ],
    [
      'the seed head is not an ancestor',
      {notAncestor: true},
      'no earlier reviewed record on this branch',
    ],
    [
      'the only record is for HEAD itself',
      {records: [{head: HEAD}]},
      'no earlier reviewed record on this branch',
    ],
    [
      'the seed carries no findings',
      {records: [{findings: undefined}]},
      'no earlier reviewed record on this branch',
    ],
    [
      'the branch changed nothing of its own',
      {changed: []},
      `the branch changed nothing of its own since ${READ.slice(0, 9)}`,
    ],
    [
      'a protected path changed',
      {changed: ['src/a.ts'], protectedPaths: ['src/a.ts']},
      'src/a.ts is protected',
    ],
    [
      'an enforcement path changed',
      {changed: ['src/a.ts'], enforcement: ['src/a.ts']},
      'src/a.ts is an enforcement path',
    ],
    [
      'protection cannot be read',
      {changed: ['src/a.ts'], protectionUnknown: true},
      'whether src/a.ts is protected could not be read',
    ],
  ])('%s', (_kind, world, reason) => {
    expect(plan(world)).toEqual({reason, tier: 'full'});
  });

  test('a specialist run over a default seed', () => {
    expect(plan({changed: ['src/a.ts']}, {isSpecialist: true})).toEqual({
      reason: 'the earlier record was not a specialist audit',
      tier: 'full',
    });
  });

  test('a specialist run over a specialist seed narrows', () => {
    expect(
      plan(
        {changed: ['src/a.ts'], records: [{route: 'specialist'}]},
        {isSpecialist: true}
      ).tier
    ).toBe('delta');
  });
});
