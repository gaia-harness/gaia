import {expect, test, vi} from 'vitest';
import {chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync} from 'node:fs';
import path from 'node:path';
import {registerTemporaryDirectories} from '../../fitness/check-support.js';
import {execGaiaGit} from '../../util/git-env.js';
import {realEffects} from '../effects.js';
import {CLI_BUNDLE_CHECK} from '../machinery.js';
import {scopePrompt} from '../scope-prompt.js';
import {fixReviewRange} from '../scoped-review.js';
import type {FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import {finding} from './fix-world.js';
import {write} from './gate-manifest-repo.js';

// A real repository and real machinery scripts, so what git lists and what the
// check's exit code means are git's and bash's own answers.
const temporaryDirectory = registerTemporaryDirectories('gaia-fix-review-');

const BUNDLE = '.gaia/cli/gaia';
const ENFORCED = '.gaia/scripts/gate.sh';
const PROTECTED_CODE = '.gaia/scripts/guard.sh';
const PROTECTED_PROSE = '.claude/rules/naming.md';
const ENFORCEMENT_LIST = '.gaia/scripts/audit-fix-verify-state-lib.sh';
const PROTECTED_LIST = '.gaia/autonomy-protected-paths.json';
const DELTA_PROMPT = '.gaia/audit/prompts/review-delta.md';
// Longer than git's context, so an untouched line is in no scoped hunk.
const FILLER = Array.from({length: 30}, (_, index) => `// ${index}\n`).join('');

const auditWorld = ({check = 'exit 0'}: {check?: string} = {}) => {
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');

  const scratch = temporaryDirectory();
  const root = path.join(scratch, 'tree');
  const machineryRoot = path.join(scratch, 'machinery');
  const auditFolder = path.join(scratch, 'audit');

  const git = (...args: string[]): string =>
    execGaiaGit(
      ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
      root
    );

  const commit = (): string => {
    git('add', '-A');
    git('commit', '-qm', 'change');

    return git('rev-parse', 'HEAD');
  };

  mkdirSync(auditFolder);
  write(machineryRoot, CLI_BUNDLE_CHECK, `${check}\n`);
  write(
    machineryRoot,
    '.gaia/scripts/autonomy-lib.sh',
    [
      `autonomy_protected_globs() { cat "$1/${PROTECTED_LIST}"; }`,
      'autonomy_protected_match() { grep -qxF -- "$1" <<< "$2"; }',
      '',
    ].join('\n')
  );
  write(
    machineryRoot,
    DELTA_PROMPT,
    readFileSync(
      path.resolve(import.meta.dirname, '../../../../..', DELTA_PROMPT),
      'utf8'
    )
  );

  for (const tree of [machineryRoot, root]) {
    write(tree, ENFORCEMENT_LIST, `ENFORCEMENT_PATHS=(\n'${ENFORCED}'\n)\n`);
    write(
      tree,
      PROTECTED_LIST,
      `${[BUNDLE, PROTECTED_CODE, PROTECTED_PROSE].join('\n')}\n`
    );
  }

  git('init', '-q');
  write(root, '.gitattributes', `${BUNDLE} linguist-generated -diff\n`);
  write(root, BUNDLE, 'built 1\n');
  write(root, '.gaia/cli/src/a.ts', `// top of a\n${FILLER}const a = 1;\n`);
  write(root, '.gaia/cli/src/b.ts', `// top of b\n${FILLER}const b = 1;\n`);
  write(root, '.gaia/cli/src/dropped.ts', 'const dropped = 1;\n');

  const base = commit();
  const context = {
    auditFolder,
    base,
    effects: realEffects,
    machineryRoot,
    preAuditHead: base,
    root,
    state: emptyAuditState(),
  } as unknown as FlowContext;

  /** Commits `edit` as the run's next fix, as the fix step records it. */
  const fix = (edit: () => void) => {
    const before = git('rev-parse', 'HEAD');

    edit();

    const after = commit();

    context.state.fixes.push({
      after,
      before,
      isCommitted: true,
      label: 'fix',
      outcome: 'committed',
      round: context.state.fixes.length + 1,
    });

    return {after, before};
  };

  return {context, fix, machineryRoot, root};
};

type AuditWorld = ReturnType<typeof auditWorld>;

const editSource = ({root}: AuditWorld, file = 'a'): void => {
  write(
    root,
    `.gaia/cli/src/${file}.ts`,
    `// top of ${file}\n${FILLER}const ${file} = 2;\n`
  );
};

const rebuild = ({root}: AuditWorld): void => {
  write(root, BUNDLE, 'built 2\n');
};

const review = (
  world: AuditWorld,
  fix: {after: string; before: string}
): ReturnType<typeof fixReviewRange> =>
  fixReviewRange(world.context, 'fix-review-1', fix);

const promptOf = (
  {context}: AuditWorld,
  {scope}: ReturnType<typeof fixReviewRange>
): string => (scope === undefined ? '' : scopePrompt(context, scope));

test('a fix that rebuilt the bundle is reviewed as the fix, plus every file any fix of the run edited in full', () => {
  const world = auditWorld();

  world.fix(() => {
    editSource(world, 'b');
    write(world.root, '.gaia/cli/src/dropped.ts', 'const dropped = 2;\n');
  });

  const fix = world.fix(() => {
    editSource(world);
    rebuild(world);
    rmSync(path.join(world.root, '.gaia/cli/src/dropped.ts'));
  });
  const reviewed = review(world, fix);
  const {range, scope} = reviewed;

  expect(range).toBe(`${fix.before}...${fix.after}`);
  // Neither the bundle, which the proof stands in for, nor a file now gone.
  expect(scope?.fullFiles).toEqual([
    '.gaia/cli/src/a.ts',
    '.gaia/cli/src/b.ts',
  ]);

  const hunks = readFileSync(scope?.contextFile ?? '', 'utf8');

  expect(hunks).toContain('+const a = 2;');
  expect(hunks).not.toContain('const b');

  const prompt = promptOf(world, reviewed);

  expect(prompt).toContain(scope?.contextFile);
  expect(prompt).toContain('from its first line to its last');
  expect(prompt).toMatch(
    /- "\.gaia\/cli\/src\/a\.ts"\n- "\.gaia\/cli\/src\/b\.ts"$/
  );
});

test.each<[string, (world: AuditWorld) => void]>([
  [
    'holds a security finding',
    ({context}) => {
      context.state.findings.push(
        finding({isSecurity: true, outcome: 'fixed', summary: 'a hole'})
      );
    },
  ],
  [
    'has no scoped prompt at the merge base',
    ({machineryRoot}) => {
      rmSync(path.join(machineryRoot, DELTA_PROMPT));
    },
  ],
])(
  'a run that %s still reads the edited files in full, and is handed nothing else',
  (_kind, arrange) => {
    const world = auditWorld();

    arrange(world);

    const fix = world.fix(() => {
      editSource(world);
      rebuild(world);
    });
    const reviewed = review(world, fix);
    const {range, scope} = reviewed;

    expect(range).toBe(`${fix.before}...${fix.after}`);
    expect(scope).toEqual({fullFiles: ['.gaia/cli/src/a.ts']});

    const prompt = promptOf(world, reviewed);

    expect(prompt).toContain('- ".gaia/cli/src/a.ts"');
    expect(prompt).not.toContain('a hole');
  }
);

test('a fix whose hunks cannot be shown still has its edited files read in full', () => {
  const world = auditWorld();
  // A NUL byte makes git read the file as binary.
  const fix = world.fix(() => {
    write(world.root, '.gaia/cli/src/a.ts', 'const a = "\0";\n');
    rebuild(world);
  });
  const reviewed = review(world, fix);
  const {range, scope} = reviewed;

  expect(range).toBe(`${fix.before}...${fix.after}`);
  expect(scope).toMatchObject({
    fullFiles: ['.gaia/cli/src/a.ts'],
    isContextMissing: true,
  });
  expect(promptOf(world, reviewed)).toContain('- ".gaia/cli/src/a.ts"');
});

test('a fix that rebuilt no bundle names no file to read in full', () => {
  const world = auditWorld();

  world.fix(() => {
    editSource(world, 'b');
    rebuild(world);
  });

  const fix = world.fix(() => {
    editSource(world);
  });

  expect(review(world, fix).scope).not.toHaveProperty('fullFiles');
});

type WholeBranchCase = {
  arrange?: (world: AuditWorld) => void;
  check?: string;
  edit?: (world: AuditWorld) => void;
  reason: string;
};

test.each<[string, WholeBranchCase]>([
  [
    'the proof fails',
    {check: 'exit 1', reason: `${BUNDLE} is protected, and its rebuild check`},
  ],
  [
    'the proof is killed',
    {
      check: 'kill -KILL $$',
      reason: `${BUNDLE} is protected, and its rebuild check`,
    },
  ],
  [
    'the merge base has no proof to run',
    {
      arrange: ({machineryRoot}) => {
        rmSync(path.join(machineryRoot, CLI_BUNDLE_CHECK));
      },
      reason: `${BUNDLE} is protected, and its rebuild check`,
    },
  ],
  [
    'another protected file changed',
    {
      edit: ({root}) => {
        write(root, PROTECTED_CODE, 'exit 0\n');
      },
      reason: `${PROTECTED_CODE} is protected`,
    },
  ],
  [
    'protected prose changed, which a rerun would let past',
    {
      edit: ({root}) => {
        write(root, PROTECTED_PROSE, 'A rule.\n');
      },
      reason: `${PROTECTED_PROSE} is protected`,
    },
  ],
  [
    'an enforcement file changed',
    {
      edit: ({root}) => {
        write(root, ENFORCED, 'exit 0\n');
      },
      reason: `${ENFORCED} is an enforcement path`,
    },
  ],
  [
    'the bundle changed its file mode',
    {
      edit: ({root}) => {
        chmodSync(path.join(root, BUNDLE), 0o755);
      },
      reason: 'changes its file mode',
    },
  ],
  [
    'the bundle became a link',
    {
      edit: ({root}) => {
        rmSync(path.join(root, BUNDLE));
        symlinkSync('src/a.ts', path.join(root, BUNDLE));
      },
      reason: 'is a link or submodule',
    },
  ],
  [
    'the enforcement list cannot be read',
    {
      arrange: ({machineryRoot}) => {
        rmSync(path.join(machineryRoot, ENFORCEMENT_LIST));
      },
      reason: 'the enforcement paths could not be read',
    },
  ],
  [
    'the protected set cannot be read',
    {
      arrange: ({machineryRoot}) => {
        rmSync(path.join(machineryRoot, PROTECTED_LIST));
      },
      reason: 'is protected could not be read',
    },
  ],
  [
    'the files an earlier fix edited cannot be read',
    {
      arrange: ({context}) => {
        context.state.fixes.push({
          after: 'f'.repeat(40),
          before: 'e'.repeat(40),
          isCommitted: true,
          label: 'fix',
          outcome: 'committed',
          round: 1,
        });
      },
      reason: 'the files the fixes edited could not be read',
    },
  ],
])(
  'a fix that rebuilt the bundle is reviewed with the whole branch when %s',
  (_kind, {arrange, check, edit, reason}) => {
    const world = auditWorld({check});

    arrange?.(world);

    const fix = world.fix(() => {
      editSource(world);
      rebuild(world);
      edit?.(world);
    });

    expect(review(world, fix)).toEqual({
      range: `${world.context.base}...HEAD`,
    });
    expect(
      readFileSync(path.join(world.context.auditFolder, 'events.jsonl'), 'utf8')
    ).toContain(reason);
  }
);
