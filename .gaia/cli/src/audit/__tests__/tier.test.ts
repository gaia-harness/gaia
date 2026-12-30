import {describe, expect, test} from 'vitest';
import {spawnSync} from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {registerTemporaryDirectories} from '../../fitness/check-support.js';
import type {ProcessResult} from '../../util/run-process.js';
import {realEffects, withTemporaryRoot} from '../effects.js';
import {protectedPathStatus} from '../fix-commit.js';
import {replacedFindings, replacedPark} from '../parked-minors.js';
import type {PathClassesResult} from '../path-classes.js';
import {carriedFindings} from '../record-tier-fields.js';
import type {AuditRecord} from '../record.js';
import type {FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import {fullAuditNeeds, instructionProseFor} from '../tier-paths.js';
import {planTier} from '../tier.js';
import type {TierPlan} from '../tier.js';
import {summary} from './comment-fixtures.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {fail, fakeEffects, ok, protectionAnswer} from './fake-effects.js';

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '../../../../..');
const temporaryDirectory = registerTemporaryDirectories('gaia-tier-');
const MACHINERY = '/machinery';
const BUNDLE_CHECK = `${MACHINERY}/.gaia/scripts/verify-cli-bundle-fresh.sh`;
const BUNDLES = ['.gaia/cli/gaia', '.gaia/cli/gaia-maintainer'];
const RECORDS = '/main/.gaia/local/protected/audit';
const DRIVER = '/main/.gaia/cli/gaia';
const BASE = 'b'.repeat(40);
const SEED = 'a'.repeat(40);
const READ = 'c'.repeat(40);
const HEAD = 'f'.repeat(40);
const OTHER = 'e'.repeat(40);

type World = {
  /** The bundle rebuild check's exit code; the merge base has none without it. */
  bundleCheckExit?: number;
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
  /** `git diff --raw` output, NUL-separated; null when git cannot answer. */
  modes?: null | string;
  notAncestor?: boolean;
  /** A second listed record file; without `text` it cannot be read. */
  otherRecord?: {text?: string};
  /** Replaces the repository's path-classes file. */
  pathClasses?: string;
  protectedPaths?: string[];
  protectionUnknown?: boolean;
  /** The branch's PR review record, in its run folder. */
  prReview?: string;
  /** The PR review record is listed but its file cannot be read. */
  prReviewFileUnreadable?: boolean;
  records?: Partial<AuditRecord>[];
  /** The run folder that would hold the PR review record cannot be listed. */
  runFolderUnlistable?: boolean;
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

  if (args.includes(BUNDLE_CHECK)) {
    return fail('', world.bundleCheckExit);
  }

  if (!args.includes('confirm-protected-path')) return undefined;

  if (world.protectionUnknown === true) return fail('', 2);

  return protectionAnswer(args, world.protectedPaths ?? []);
};

const shown = (world: World, spec = ''): ProcessResult => {
  const [revision = '', file = ''] = spec.split(':');
  const sides = world.files?.[file];

  if (sides === undefined) {
    // HEAD's enforcement list is readable unless a case says otherwise.
    return file === '.gaia/scripts/audit-fix-verify-state-lib.sh' ?
        ok('ENFORCEMENT_PATHS=(\n)\n')
      : fail();
  }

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

  if (rest.includes('--raw')) {
    return world.modes === null ? fail() : ok(world.modes);
  }

  if (rest.includes('--name-only')) {
    return ok((world.changed ?? ['wiki/concepts/A.md']).join('\0'));
  }

  return undefined;
};

const answer =
  (world: World) =>
  ({args, command}: RunCall): ProcessResult | undefined => {
    if (command === 'ls' && args.at(-1) === '/run') {
      if (world.runFolderUnlistable === true) return fail();

      return ok(
        world.prReview === undefined && world.prReviewFileUnreadable !== true ?
          ''
        : 'pr-review.json'
      );
    }

    if (command === 'ls') return listing(world);

    if (command === 'bash') return bashAnswer(world, args);

    return command === 'git' ? gitAnswer(world, args.slice(2)) : undefined;
  };

const plan = (
  world: World = {},
  {
    descriptionFile,
    effects = fakeEffects({onRun: answer(world)}),
    isSpecialist = false,
  }: {
    descriptionFile?: string;
    effects?: FakeEffects;
    isSpecialist?: boolean;
  } = {}
): TierPlan => {
  if (world.bundleCheckExit !== undefined) {
    effects.files.set(BUNDLE_CHECK, '#!/usr/bin/env bash');
  }

  if (world.hasPathClasses !== false) {
    effects.files.set(
      `${MACHINERY}/.gaia/audit/path-classes.json`,
      world.pathClasses ??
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

  if (world.prReview !== undefined) {
    effects.files.set('/run/pr-review.json', world.prReview);
  }

  if (world.securityRecord !== undefined) {
    effects.files.set(`${RECORDS}/security-12.json`, world.securityRecord);
  }

  const context: FlowContext = {
    auditFolder: '/f',
    base: BASE,
    branch: 'feat/x',
    briefFile: '/f/brief.md',
    ...(descriptionFile === undefined ? {} : {descriptionFile}),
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
    temporaryRoot: '/tmp-root',
  };

  return planTier(context, {
    driver: DRIVER,
    route: isSpecialist ? 'specialist' : 'default',
  });
};

const PROSE_PAGE: [string, string] = ['Old sentence.\n', 'New sentence.\n'];

test('a path only the tree protected set names is protected beside the merge base set', () => {
  const root = temporaryDirectory();

  mkdirSync(path.join(root, '.gaia'));
  writeFileSync(
    path.join(root, '.gaia/autonomy-protected-paths.json'),
    JSON.stringify({package: ['none/**'], root: ['src/new-gate.ts']})
  );
  // An empty registry: the tree declares no package of its own.
  writeFileSync(path.join(root, '.gaia/packages.json'), '[]');

  const context = {
    effects: realEffects,
    machineryRoot: REPOSITORY_ROOT,
    root,
  } as FlowContext;

  expect(protectedPathStatus(context, 'src/new-gate.ts')).toBe('not-protected');
  expect(
    protectedPathStatus(context, 'src/new-gate.ts', {alsoRoot: root})
  ).toBe('protected');
});

test("the tree set's data folder is made under TMPDIR, so a killed check leaves it in the audit's temp root", () => {
  const root = temporaryDirectory();
  const temporaryRoot = path.join(root, 'temp-root');
  const bin = path.join(root, 'bin');
  const log = path.join(root, 'mktemp.log');

  mkdirSync(path.join(root, '.gaia'));
  mkdirSync(temporaryRoot);
  mkdirSync(bin);
  writeFileSync(
    path.join(root, '.gaia/autonomy-protected-paths.json'),
    JSON.stringify({package: ['none/**'], root: ['src/new-gate.ts']})
  );
  writeFileSync(path.join(root, '.gaia/packages.json'), '[]');
  // A `mktemp` that logs its arguments, then runs the real one.
  writeFileSync(
    path.join(bin, 'mktemp'),
    `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >>'${log}'\nexec ${spawnSync('bash', ['-c', 'command -v mktemp']).stdout.toString().trim()} "$@"\n`,
    {mode: 0o755}
  );

  const shimmed = withTemporaryRoot(realEffects, temporaryRoot);
  const context = {
    effects: {
      ...shimmed,
      run: (command, args, options) =>
        shimmed.run(command, args, {
          ...options,
          env: {...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`},
        }),
    },
    machineryRoot: REPOSITORY_ROOT,
    root,
  } as FlowContext;

  expect(
    protectedPathStatus(context, 'src/new-gate.ts', {alsoRoot: root})
  ).toBe('protected');
  expect(readFileSync(log, 'utf8')).toContain(
    `-d ${temporaryRoot}/protected-path.`
  );
});

type ListedCase = [
  listedBy: string,
  file: string,
  reasons: string[],
  baseStatus: 'not-protected' | 'protected',
];

test.each<ListedCase>([
  [
    'the merge base protected set, which HEAD drops it from',
    'src/base-gate.ts',
    ['src/base-gate.ts is protected'],
    'protected',
  ],
  [
    'the merge base enforcement list, which HEAD drops it from',
    'src/base-enforced.ts',
    ['src/base-enforced.ts is an enforcement path'],
    'not-protected',
  ],
  [
    'only the HEAD protected set',
    'src/new-gate.ts',
    ['src/new-gate.ts is protected'],
    'not-protected',
  ],
  [
    'only the HEAD enforcement list',
    'src/new-enforced.ts',
    ['src/new-enforced.ts is an enforcement path'],
    'not-protected',
  ],
  ['neither side', 'src/plain.ts', [], 'not-protected'],
])(
  'a path listed by %s is judged without running branch code',
  (_listedBy, file, reasons, baseStatus) => {
    const scratch = temporaryDirectory();
    const machinery = path.join(scratch, 'machinery');
    const root = path.join(scratch, 'branch');
    const marker = path.join(scratch, 'branch-code-ran');

    const write = (tree: string, name: string, text: string): void => {
      mkdirSync(path.dirname(path.join(tree, name)), {recursive: true});
      writeFileSync(path.join(tree, name), text);
    };

    const writeLists = (
      tree: string,
      lists: {enforced: string; guarded: string}
    ): void => {
      write(
        tree,
        '.gaia/autonomy-protected-paths.json',
        JSON.stringify({package: ['none/**'], root: [lists.guarded]})
      );
      write(
        tree,
        '.gaia/scripts/audit-fix-verify-state-lib.sh',
        `ENFORCEMENT_PATHS=(\n  '${lists.enforced}' # gate\n)\n`
      );
    };

    const run = (...args: string[]): void => {
      expect(
        spawnSync('git', ['-C', root, ...args], {timeout: 10_000}).status
      ).toBe(0);
    };

    for (const name of [
      '.gaia/scripts/autonomy-lib.sh',
      '.gaia/scripts/main-root-lib.sh',
      '.claude/hooks/lib',
    ]) {
      cpSync(path.join(REPOSITORY_ROOT, name), path.join(machinery, name), {
        recursive: true,
      });
    }

    writeLists(machinery, {
      enforced: 'src/base-enforced.ts',
      guarded: 'src/base-gate.ts',
    });
    writeLists(root, {
      enforced: 'src/new-enforced.ts',
      guarded: 'src/new-gate.ts',
    });
    // An empty registry: neither tree declares a package of its own.
    write(machinery, '.gaia/packages.json', '[]');
    write(root, '.gaia/packages.json', '[]');

    // Every script of the branch's own leaves the marker if it is run.
    const trap = `touch '${marker}'\n`;

    for (const name of [
      '.gaia/scripts/autonomy-lib.sh',
      '.gaia/scripts/main-root-lib.sh',
      '.claude/hooks/lib/safe-read.sh',
      '.claude/hooks/lib/gaia-packages.sh',
    ]) {
      write(root, name, trap);
    }

    const list = '.gaia/scripts/audit-fix-verify-state-lib.sh';

    writeFileSync(
      path.join(root, list),
      `${trap}${readFileSync(path.join(root, list), 'utf8')}"$(touch '${marker}')"\n`
    );

    run('init', '--quiet');
    run('config', 'user.email', 'audit@example.com');
    run('config', 'user.name', 'audit');
    run('config', 'commit.gpgsign', 'false');
    run('config', 'core.hooksPath', '/dev/null');
    run('add', '--all');
    run('commit', '--quiet', '-m', 'head');

    const context = {
      effects: realEffects,
      machineryRoot: machinery,
      root,
    } as FlowContext;

    expect(fullAuditNeeds(context, [file]).map(({reason}) => reason)).toEqual(
      reasons
    );
    expect(protectedPathStatus(context, file)).toBe(baseStatus);
    expect(existsSync(marker)).toBe(false);
  }
);

test.each([
  'double quoted entry',
  'two entries on one line',
  'commented closing line',
])('a HEAD enforcement list with a %s forces a full audit', (kind) => {
  const lists: Record<string, string> = {
    'commented closing line': "  'src/a.ts'\n) # end\n",
    'double quoted entry': '  "src/a.ts" # gate\n)\n',
    'two entries on one line': "  'src/b.ts' 'src/a.ts'\n)\n",
  };

  expect(
    plan({
      changed: ['src/a.ts'],
      files: {
        '.gaia/scripts/audit-fix-verify-state-lib.sh': [
          '',
          `ENFORCEMENT_PATHS=(\n${lists[kind]}`,
        ],
      },
    })
  ).toEqual({
    reason: 'the enforcement paths could not be read',
    tier: 'full',
  });
});

test.each(['+=', 'reassigned'])(
  'a HEAD enforcement list extended (%s) outside its block forces a full audit',
  (kind) => {
    const extension =
      kind === '+=' ?
        "ENFORCEMENT_PATHS+=('src/a.ts')\n"
      : "ENFORCEMENT_PATHS=('src/a.ts')\n";

    expect(
      plan({
        changed: ['src/a.ts'],
        files: {
          '.gaia/scripts/audit-fix-verify-state-lib.sh': [
            '',
            `ENFORCEMENT_PATHS=(\n)\n${extension}`,
          ],
        },
      })
    ).toEqual({
      reason: 'the enforcement paths could not be read',
      tier: 'full',
    });
  }
);

test('no changed path reads no enforcement list', () => {
  const effects = fakeEffects();

  expect(fullAuditNeeds({effects} as unknown as FlowContext, [])).toEqual([]);
  expect(effects.runs).toEqual([]);
});

test.each(['render.spec.ts', 'render.bats', 'render.e2e.ts', 'test_render.py'])(
  'a page beside %s is not proven prose',
  (testFile) => {
    expect(
      plan({
        changed: ['src/render/expected.md'],
        files: {'src/render/expected.md': PROSE_PAGE},
        listed: ['src/render/expected.md', `src/render/${testFile}`],
      }).tier
    ).toBe('delta');
  }
);

test.each(['test_render.rb', 'test_render.sh', 'tests.py', 'conftest.py'])(
  'a page beside the test file %s is not proven prose',
  (testFile) => {
    expect(
      plan({
        changed: ['src/render/expected.md'],
        files: {'src/render/expected.md': PROSE_PAGE},
        listed: ['src/render/expected.md', `src/render/${testFile}`],
      }).tier
    ).toBe('delta');
  }
);

test.each(['test.ts', 'spec.js', 'render.test.sh'])(
  'a page beside a test named %s is not proven prose',
  (testFile) => {
    expect(
      plan({
        changed: ['src/render/expected.md'],
        files: {'src/render/expected.md': PROSE_PAGE},
        listed: ['src/render/expected.md', `src/render/${testFile}`],
      }).tier
    ).toBe('delta');
  }
);

test.each<[string, string, string]>([
  [
    'a security finding',
    '{"pr":12,"findings":[{"security":true}]}',
    'the PR review raised a security finding on this pull request',
  ],
  [
    'an unreadable record',
    'not json',
    'the PR review record could not be read',
  ],
])('a PR review record with %s runs in full', (_kind, prReview, reason) => {
  expect(plan({changed: ['src/a.ts'], prReview})).toEqual({
    reason,
    tier: 'full',
  });
});

test.each<[string, World, string]>([
  [
    'a security finding',
    {prReview: '{"pr":12,"findings":[{"security":true}]}'},
    'the PR review raised a security finding on this pull request',
  ],
  [
    'a security finding after a non-security one',
    {prReview: '{"pr":12,"findings":[{"security":false},{"security":true}]}'},
    'the PR review raised a security finding on this pull request',
  ],
  [
    'text that is not JSON',
    {prReview: 'not json'},
    'the PR review record could not be read',
  ],
  ['no text', {prReview: ''}, 'the PR review record could not be read'],
  [
    'text cut off mid-write',
    {prReview: '{"pr":12,"findings":[{"security":'},
    'the PR review record could not be read',
  ],
  [
    'JSON of another shape',
    {prReview: '[]'},
    'the PR review record could not be read',
  ],
  [
    'a file that cannot be read',
    {prReviewFileUnreadable: true},
    'the PR review record could not be read',
  ],
  [
    'a run folder that cannot be listed',
    {runFolderUnlistable: true},
    'the PR review record could not be read',
  ],
])('a PR review record with %s forces a full audit', (_kind, world, reason) => {
  expect(plan({changed: ['src/a.ts'], ...world})).toEqual({
    reason,
    tier: 'full',
  });
});

test.each([
  '{"pr":12,"findings":[{"security":false}]}',
  '{"pr":99,"findings":[{"security":true}]}',
])('a PR review record %s still narrows', (prReview) => {
  expect(plan({changed: ['src/a.ts'], prReview}).tier).toBe('delta');
});

test('a named wiki page is instruction prose with git colour forced on', () => {
  const root = temporaryDirectory();

  const run = (...args: string[]): void => {
    expect(
      spawnSync('git', ['-C', root, ...args], {timeout: 10_000}).status
    ).toBe(0);
  };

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
});

describe('a narrow tier is planned', () => {
  test('prose only, for a reworded non-instruction page after a clean record', () => {
    expect(plan({files: {'wiki/concepts/A.md': PROSE_PAGE}})).toMatchObject({
      ancestor: READ,
      tier: 'prose',
    });
  });

  test.each(['wiki/index.md', 'wiki/meta/lint-report.md'])(
    'prose only, for %s though an instruction file names it',
    (file) => {
      expect(
        plan({
          changed: [file],
          files: {[file]: PROSE_PAGE},
          mentions: `Write ${file}.\n`,
        }).tier
      ).toBe('prose');
    }
  );

  test('with the leftovers the seed recorded that no finding raised', () => {
    const leftovers = [
      {
        class: 'worthiness/fix',
        line: 4,
        path: 'src/b.test.ts',
        summary: 'asserts nothing',
        test: {fullName: 'renders', signal: 's1'},
      },
    ];

    expect(
      plan({
        files: {'wiki/concepts/A.md': PROSE_PAGE},
        records: [record({leftovers})],
      })
    ).toMatchObject({leftovers, tier: 'prose'});
  });

  test('a delta from the head the seed review read, carrying its findings', () => {
    expect(plan({changed: ['src/a.ts']})).toMatchObject({
      ancestor: READ,
      priorFindings: [{summary: 'left standing'}],
      reason: `changes since ${READ.slice(0, 9)}`,
      recordedAt: '2026-12-11T00:00:00.000Z',
      tier: 'delta',
    });
  });

  test.each<'interrupted' | 'parked'>(['interrupted', 'parked'])(
    'a run that ended %s over a `--loop` park keeps the next run full',
    (verdict) => {
      const head = 'e'.repeat(40);
      const loopEffects = fakeEffects();
      loopEffects.files.set(
        `${RECORDS}/record-${head}.json`,
        JSON.stringify({
          ...record({
            findings: [
              {file: 'src/y.ts', severity: 'Major', summary: 'parked on'},
            ],
            head,
            verdict: 'parked',
          }),
          route: 'loop',
        })
      );
      const loopHead = {
        effects: loopEffects,
        mainRoot: '/main',
        pr: 12,
        preAuditHead: head,
      };

      expect(
        plan({
          changed: ['src/a.ts'],
          records: [
            {},
            {
              // As `publishVerdict` keeps them.
              ...(verdict === 'interrupted' ? replacedPark(loopHead) : {}),
              ...replacedFindings(loopHead),
              findings: [],
              head,
              verdict,
              written_at: '2026-12-12T00:00:00.000Z',
            },
          ],
        })
      ).toMatchObject({
        reason:
          'an earlier record on this pull request, or one it replaced, came from an older audit driver',
        tier: 'full',
      });
    }
  );

  test('an empty security record does not block it', () => {
    expect(
      plan({changed: ['src/a.ts'], securityRecord: '{"findings":[]}'}).tier
    ).toBe('delta');
  });

  test('a newer interrupted record holding only what the seed left does not block it', () => {
    expect(
      plan({
        changed: ['src/a.ts'],
        records: [
          {},
          {
            head: 'e'.repeat(40),
            verdict: 'interrupted',
            written_at: '2026-12-12T00:00:00.000Z',
          },
        ],
      }).tier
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
    [
      'path classes that name no instruction file',
      {
        files: {'wiki/concepts/A.md': PROSE_PAGE},
        pathClasses: '{"schema":1}',
      },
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
      'an earlier record on this pull request, or one it replaced, came from an older audit driver',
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
      {changed: ['src/a.ts'], records: [{pr: 13}]},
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
      'this head has a newer record with findings standing',
      {
        records: [
          {},
          {
            findings: [{file: 'src/y.ts', severity: 'Minor', summary: 'new'}],
            head: HEAD,
            verdict: 'parked',
            written_at: '2026-12-12T00:00:00.000Z',
          },
        ],
      },
      'a newer record on this pull request than the one to start from leaves findings standing',
    ],
    [
      'a newer interrupted record has findings standing',
      {
        records: [
          {},
          {
            findings: [{file: 'src/y.ts', severity: 'Minor', summary: 'new'}],
            head: 'e'.repeat(40),
            verdict: 'interrupted',
            written_at: '2026-12-12T00:00:00.000Z',
          },
        ],
      },
      'a newer record on this pull request than the one to start from leaves findings standing',
    ],
    [
      'a newer interrupted record replaced a park with findings standing',
      {
        records: [
          {},
          {
            findings: [],
            head: 'e'.repeat(40),
            park: {
              findings: [
                {file: 'src/y.ts', severity: 'Major', summary: 'parked on'},
              ],
              route: 'default',
            },
            verdict: 'interrupted',
            written_at: '2026-12-12T00:00:00.000Z',
          },
        ],
      },
      'a newer record on this pull request than the one to start from leaves findings standing',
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
      'a path the branch itself made an enforcement path changed',
      {
        changed: ['src/a.ts'],
        files: {
          '.gaia/scripts/audit-fix-verify-state-lib.sh': [
            '',
            "ENFORCEMENT_PATHS=(\n  'src/a.ts' # new gate\n)\n",
          ],
        },
      },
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
    [
      'an older driver wrote it for a flow the audit no longer has',
      {text: JSON.stringify({...record({head: OTHER}), route: 'loop'})},
    ],
  ])('a record that cannot be read: %s', (_kind, otherRecord) => {
    expect(plan({changed: ['src/a.ts'], otherRecord})).toEqual({
      reason: `a record could not be read: record-${OTHER}.json`,
      tier: 'full',
    });
  });
});

const SKILL_PAGE = '.claude/skills/gaia/references/debt.md';

/** A world whose every changed file is protected. */
const changedProtected = (changed: string[], world: World = {}): World => ({
  changed,
  protectedPaths: changed,
  ...world,
});

/** A `--raw` record of `file` between two modes. */
const modeRecord = (file: string, before: string, after: string): string =>
  `:${before} ${after} 1111111 2222222 M\0${file}\0`;

describe('a rerun over a branch reviewed in full, with a protected file changed', () => {
  test.each<[string, World]>([
    [
      'both CLI bundles, rebuilt from their source',
      changedProtected(BUNDLES, {bundleCheckExit: 0}),
    ],
    ...[
      SKILL_PAGE,
      '.claude/rules/naming.md',
      '.claude/commands/audit.md',
      'apps/web/.claude/rules/react.md',
      // No instruction class names it, so only its protection keeps the prose
      // check from standing in for a review.
      'packages/api/.claude/rules/routes.md',
      'CLAUDE.md',
      'apps/web/CLAUDE.md',
    ].map((file): [string, World] => [
      `the instruction prose ${file}`,
      changedProtected([file], {files: {[file]: PROSE_PAGE}}),
    ]),
    [
      'a bundle, prose and its unprotected source together',
      {
        bundleCheckExit: 0,
        changed: ['.gaia/cli/src/a.ts', '.gaia/cli/gaia', SKILL_PAGE],
        modes: [
          modeRecord('.gaia/cli/src/a.ts', '100644', '100755'),
          modeRecord('.gaia/cli/gaia', '100755', '100755'),
          modeRecord(SKILL_PAGE, '000000', '100644'),
        ].join(''),
        protectedPaths: ['.gaia/cli/gaia', SKILL_PAGE],
      },
    ],
    [
      'prose, when an earlier record than the one to start from is the full review',
      changedProtected([SKILL_PAGE], {
        records: [
          {tier: 'delta', written_at: '2026-12-12T00:00:00.000Z'},
          {head: OTHER},
        ],
      }),
    ],
  ])('reviews only the changes: %s', (_kind, world) => {
    expect(plan(world)).toMatchObject({
      ancestor: READ,
      paths: world.changed,
      tier: 'delta',
    });
  });

  test.each<[string, World, string]>([
    [
      'the merge base has no rebuild check',
      changedProtected(BUNDLES),
      '.gaia/cli/gaia is protected, and its rebuild check did not pass',
    ],
    [
      'the rebuild check timed out',
      changedProtected([SKILL_PAGE, ...BUNDLES], {bundleCheckExit: 124}),
      '.gaia/cli/gaia is protected, and its rebuild check did not pass',
    ],
    ...[
      '.claude/agents/pr-reviewer.md',
      '.claude/hooks/lib/audit-member-protocol.md',
      '.claude/hooks/CLAUDE.md',
      '.claude/skills/gaia/scripts/run.sh',
      '.gaia/audit/prompts/review.md',
      '.gaia/scripts/autonomy-lib.sh',
      'wiki/concepts/Machinery Threat Model.md',
    ].map((file): [string, World, string] => [
      `${file} changed beside prose`,
      changedProtected([SKILL_PAGE, file]),
      `${file} is protected`,
    ]),
    [
      'prose that is an enforcement path',
      changedProtected([SKILL_PAGE], {enforcement: [SKILL_PAGE]}),
      `${SKILL_PAGE} is an enforcement path`,
    ],
    [
      'prose whose file mode changed',
      changedProtected([SKILL_PAGE], {
        modes: modeRecord(SKILL_PAGE, '100644', '100755'),
      }),
      `${SKILL_PAGE} is protected, and changes its file mode, or is a link or submodule`,
    ],
    [
      'prose that became a link',
      changedProtected([SKILL_PAGE], {
        modes: modeRecord(SKILL_PAGE, '000000', '120000'),
      }),
      `${SKILL_PAGE} is protected, and changes its file mode, or is a link or submodule`,
    ],
    [
      'the file modes cannot be read',
      changedProtected([SKILL_PAGE], {modes: null}),
      'the file modes could not be read',
    ],
    [
      'no record on the branch is of a full review',
      changedProtected([SKILL_PAGE], {records: [{tier: 'delta'}]}),
      `${SKILL_PAGE} is protected`,
    ],
    [
      'the full review never finished',
      changedProtected([SKILL_PAGE], {
        records: [
          {tier: 'delta', written_at: '2026-12-12T00:00:00.000Z'},
          {head: OTHER, reviewed: false},
        ],
      }),
      `${SKILL_PAGE} is protected`,
    ],
  ])('reviews everything: %s', (_kind, world, reason) => {
    expect(plan(world)).toEqual({reason, tier: 'full'});
  });

  test('the rebuild check runs under a 60-second deadline', () => {
    const world = changedProtected(BUNDLES, {bundleCheckExit: 0});
    const effects = fakeEffects({onRun: answer(world)});

    plan(world, {effects});

    expect(
      effects.runs
        .find((call) => call.args.includes(BUNDLE_CHECK))
        ?.args.slice(2)
    ).toEqual(['bounded-run', '60', 'bash', BUNDLE_CHECK]);
  });

  test('no rebuild runs when another file already needs the full audit', () => {
    const world = changedProtected(
      [...BUNDLES, '.gaia/scripts/autonomy-lib.sh'],
      {bundleCheckExit: 0}
    );
    const effects = fakeEffects({onRun: answer(world)});

    plan(world, {effects});

    expect(
      effects.runs.filter((call) => call.args.includes(BUNDLE_CHECK))
    ).toEqual([]);
  });
});

test.each([
  [
    'is carried while the description is unchanged',
    ['Drafts expire.\n'],
    ['Minor', 'Major'],
  ],
  [
    'is dropped once the description changed',
    ['Drafts never expire.\n'],
    ['Major'],
  ],
  [
    'is carried when the earlier description was not kept',
    [],
    ['Minor', 'Major'],
  ],
  [
    'is dropped once the description was emptied',
    ['Drafts expire.\n'],
    ['Major'],
    true,
  ],
])(
  'on a run that reads only new changes, a Minor on the description %s',
  (_name, raisedOn, carried, isEmptied = false) => {
    const effects = fakeEffects({
      onRun: answer({changed: ['src/a.ts']}),
    });

    effects.files.set('/f/description.md', 'Drafts expire.\n');

    for (const text of raisedOn) {
      effects.files.set('/seed/description.md', text);
    }

    const tier = plan(
      {
        changed: ['src/a.ts'],
        records: [
          {
            audit_folder: '/seed',
            findings: (['Minor', 'Major'] as const).map((severity, index) => ({
              file: 'PR body',
              id: `review#${index + 1}`,
              severity,
              summary: `sentence ${index + 1} is wrong`,
            })),
          },
        ],
      },
      {
        ...(isEmptied ? {} : {descriptionFile: '/f/description.md'}),
        effects,
      }
    );

    expect(tier.tier).toBe('delta');
    expect(
      carriedFindings(summary({tier})).map(({severity}) => severity)
    ).toEqual(carried);
  }
);
