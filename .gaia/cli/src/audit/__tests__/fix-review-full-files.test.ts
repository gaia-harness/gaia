import {expect, test} from 'vitest';
import {chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync} from 'node:fs';
import path from 'node:path';
import {execGaiaGit} from '../../util/git-env.js';
import {CLI_BUNDLE_CHECK} from '../machinery.js';
import {runReview} from '../run-review.js';
import {
  auditWorld,
  BUNDLE,
  DELTA_PROMPT,
  editSource,
  ENFORCED,
  ENFORCEMENT_LIST,
  priorSummaries,
  promptOf,
  PROTECTED_CODE,
  PROTECTED_LIST,
  PROTECTED_PROSE,
  rebuild,
  review,
} from './fix-review-world.js';
import type {AuditWorld} from './fix-review-world.js';
import {finding, scriptedCalls} from './fix-world.js';
import {write} from './gate-manifest-repo.js';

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

test('a review that reads edited files in full is handed the findings already settled in them, and no others', () => {
  const world = auditWorld();

  world.context.state.findings.push(
    finding({
      file: '.gaia/cli/src/a.ts',
      id: 'review#1',
      outcome: 'refuted',
      summary: 'settled in an edited file',
    }),
    finding({
      file: '.gaia/cli/src/a.ts',
      id: 'review#2',
      outcome: 'fixed',
      summary: 'fixed in an edited file',
    }),
    finding({
      file: '.gaia/cli/src/b.ts',
      id: 'review#3',
      outcome: 'refuted',
      summary: 'settled elsewhere',
    })
  );

  const fix = world.fix(() => {
    editSource(world);
    rebuild(world);
  });

  expect(priorSummaries(review(world, fix))).toEqual([
    'fixed in an edited file',
    'settled in an edited file',
  ]);
});

test('a run that holds a security finding hands on only what its edited files hold clear of it', () => {
  const world = auditWorld();

  world.context.state.findings.push(
    finding({
      file: '.gaia/cli/src/b.ts',
      id: 'review#1',
      isFlaggedSecurity: true,
      isSecurity: true,
      outcome: 'fixed',
      summary: 'a hole',
    }),
    finding({
      file: '.gaia/cli/src/b.ts',
      id: 'review#2',
      outcome: 'refuted',
      summary: 'beside the hole',
    }),
    finding({
      file: '.gaia/cli/src/a.ts',
      id: 'review#3',
      outcome: 'refuted',
      summary: 'settled in an edited file',
    })
  );

  const fix = world.fix(() => {
    editSource(world);
    editSource(world, 'b');
    rebuild(world);
  });
  const reviewed = review(world, fix);

  expect(reviewed.range).toBe(`${fix.before}...${fix.after}`);
  expect(priorSummaries(reviewed)).toEqual(['settled in an edited file']);
  expect(promptOf(world, reviewed)).not.toContain('Review only the changes');
});

test('a review gets the checklist of a file it reads in full that only an earlier fix edited', async () => {
  const world = auditWorld();

  world.fix(() => {
    write(world.root, 'scripts/deploy.sh', 'echo deployed\n');
  });

  const fix = world.fix(() => {
    editSource(world);
    rebuild(world);
  });
  const {range, scope} = review(world, fix);
  const {call, specs} = scriptedCalls([() => ({result: '[]'})]);

  await runReview(
    {...world.context, call},
    {label: 'Fix review', scope, step: 'fix-review-1'},
    range
  );

  const prompt = specs[0]?.prompt;

  expect(prompt).toContain('For shell files, bats suites');
  expect(prompt).not.toContain('For GitHub workflow');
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
  'a run that %s, and no finding to hand on, still reads the edited files in full, unscoped',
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
  rebuildBundle?: (world: AuditWorld) => void;
};

// A gitlink's commit need not exist, so any object id stands for a submodule.
const stageBundleSubmodule = ({root}: AuditWorld, digit: string): void => {
  execGaiaGit(
    [
      'update-index',
      '--add',
      '--cacheinfo',
      `160000,${digit.repeat(40)},${BUNDLE}`,
    ],
    root
  );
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
    // A submodule on both sides of the fix, so no mode change refuses it first.
    'the bundle is a submodule',
    {
      arrange: (world) => {
        rmSync(path.join(world.root, BUNDLE));
        // An empty folder keeps the gitlink staged through `git add -A`.
        mkdirSync(path.join(world.root, BUNDLE));
        stageBundleSubmodule(world, '1');
        world.commit();
      },
      reason: 'is a link or submodule',
      rebuildBundle: (world) => {
        stageBundleSubmodule(world, '2');
      },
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
  (_kind, {arrange, check, edit, reason, rebuildBundle = rebuild}) => {
    const world = auditWorld({check});

    arrange?.(world);

    const fix = world.fix(() => {
      editSource(world);
      rebuildBundle(world);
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
