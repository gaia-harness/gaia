import {describe, expect, test} from 'vitest';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {ProcessResult} from '../../util/run-process.js';
import {realEffects} from '../effects.js';
import type {PathClassesResult} from '../path-classes.js';
import type {AuditRecord} from '../record.js';
import type {FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import {instructionProseFor} from '../tier-paths.js';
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
const OTHER = 'e'.repeat(40);

type World = {
  /** Paths the branch changed since the seed's reviewed head. */
  changed?: string[];
  enforcement?: string[];
  /** Each file's text at the reviewed head and at HEAD. */
  files?: Record<string, [string, string]>;
  hasDeltaPrompt?: boolean;
  hasMerge?: boolean;
  hasPathClasses?: boolean;
  isListUnreadable?: boolean;
  /** The tracked files `ls-files` lists. */
  listed?: string[];
  /** Lines the instruction files hold that mention `wiki/`. */
  mentions?: string;
  notAncestor?: boolean;
  /** A second listed record file; without `text` it cannot be read. */
  otherRecord?: {text?: string};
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
      ...(world.otherRecord === undefined ? [] : [`record-${OTHER}.json`]),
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
  args: readonly string[]
): ProcessResult | undefined => {
  // Drops a leading `-c <setting>`, so the verb comes first.
  const rest = args[0] === '-c' ? args.slice(2) : args;
  const answers: Record<string, () => ProcessResult> = {
    grep: () =>
      world.mentions === undefined ? fail('', 1) : ok(world.mentions),
    'ls-files': () => ok((world.listed ?? []).join('\0')),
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

  if (world.hasPathClasses !== false) {
    effects.files.set(
      `${MACHINERY}/.gaia/audit/path-classes.json`,
      readFileSync(
        path.join(REPOSITORY_ROOT, '.gaia/audit/path-classes.json'),
        'utf8'
      )
    );
  }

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

  if (world.otherRecord?.text !== undefined) {
    effects.files.set(
      `${RECORDS}/record-${OTHER}.json`,
      world.otherRecord.text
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

test('a named wiki page is instruction prose with git colour forced on', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'tier-colour-'));

  const run = (...args: string[]): void => {
    expect(
      spawnSync('git', ['-C', root, ...args], {timeout: 10_000}).status
    ).toBe(0);
  };

  try {
    run('init', '--quiet');
    run('config', 'user.email', 'audit@example.com');
    run('config', 'user.name', 'audit');
    run('config', 'color.ui', 'always');
    run('config', 'commit.gpgsign', 'false');
    writeFileSync(path.join(root, 'CLAUDE.md'), 'Read wiki/A Page.md.\n');
    run('add', 'CLAUDE.md');
    run('commit', '--quiet', '-m', 'base');

    const isInstruction = instructionProseFor(
      {base: 'HEAD', effects: realEffects, root} as FlowContext,
      {
        classes: {instruction: ['CLAUDE.md'], isLegacy: false, specialist: []},
        ok: true,
      } as unknown as PathClassesResult
    );

    expect(isInstruction('wiki/A Page.md')).toBe(true);
  } finally {
    rmSync(root, {force: true, recursive: true});
  }
});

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
      'a prompt a CI workflow feeds a model',
      {
        changed: ['.github/forensics/prompt.md'],
        files: {'.github/forensics/prompt.md': PROSE_PAGE},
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
      'a page beside a test file',
      {
        changed: ['src/parse/expected.md'],
        files: {'src/parse/expected.md': PROSE_PAGE},
        listed: ['src/parse/expected.md', 'src/parse/parse.test.ts'],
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
      'an earlier run on this pull request predates the security-seen marker',
    ],
    [
      'the merge base has no path classes',
      {hasPathClasses: false},
      'the merge base has no path classes',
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

  test('a specialist run never takes the prose tier', () => {
    expect(
      plan(
        {
          files: {'wiki/concepts/A.md': PROSE_PAGE},
          records: [{route: 'specialist'}],
        },
        {isSpecialist: true}
      ).tier
    ).toBe('delta');
  });

  test('a record that cannot be read', () => {
    expect(
      plan({records: [{}, {head: 'e'.repeat(40), schema: 2 as 1}]})
    ).toEqual({
      reason: `a record could not be read: record-${'e'.repeat(40)}.json`,
      tier: 'full',
    });
  });

  test('another pull request record with an unknown field does not block', () => {
    const text = JSON.stringify({
      ...record({head: OTHER, pr: 99}),
      cost_breakdown: 1,
    });

    expect(plan({changed: ['src/a.ts'], otherRecord: {text}}).tier).toBe(
      'delta'
    );
  });

  test.each<[string, {text?: string}]>([
    ['its file cannot be read', {}],
    ['it is empty', {text: ''}],
    ['it is cut off mid-write', {text: '{"schema":1,"pr":12'}],
    ['it is not JSON', {text: 'not json'}],
    ['it is JSON of another shape', {text: '[]'}],
    [
      'it has an unknown schema version',
      {text: JSON.stringify({...record({head: OTHER}), schema: 2})},
    ],
  ])('a record that cannot be read: %s', (_kind, otherRecord) => {
    expect(plan({changed: ['src/a.ts'], otherRecord})).toEqual({
      reason: `a record could not be read: record-${OTHER}.json`,
      tier: 'full',
    });
  });
});
