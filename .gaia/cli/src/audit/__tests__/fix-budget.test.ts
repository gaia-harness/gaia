import {describe, expect, test} from 'vitest';
import {runFix} from '../fix.js';
import {AuditStop} from '../model.js';
import {PROSE_SOURCE} from '../state.js';
import type {World} from './fix-world.js';
import {
  finding,
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

const commits = (world: World): string[][] =>
  world.runs.filter((argv) => argv[0] === 'git' && argv.includes('commit'));

const HEAD_FILES = {
  'src/a.test.ts': "import {oldName} from './a.js';\n",
  'src/a.ts': 'export const oldName = 1;\n',
  'src/b.ts': "import {oldName} from './a.js';\n",
  'src/c.ts': 'export const unrelated = 2;\n',
  'src/d.ts': '// reads oldName from the config\n',
};

type Entries = NonNullable<NonNullable<Parameters<typeof fixer>[2]>['entries']>;

/** One fix of `target` whose fixer changes `changes`, against HEAD_FILES. */
const fixWith = async (
  changes: string[],
  {
    entries,
    target = finding(),
    world = newWorld({headFiles: HEAD_FILES}),
  }: {
    entries?: Entries;
    target?: ReturnType<typeof finding>;
    world?: World;
  } = {}
) => {
  const effects = worldEffects(world);

  effects.files.set('/tree/src/a.ts', 'export const newName = 1;\n');
  const {call, specs} = scriptedCalls([
    fixer(world, effects, {
      changes,
      entries: entries ?? [{changed_paths: changes, disposition: 'fixed'}],
    }),
  ]);
  const context = flowContext(effects, call);
  const run = runFix(context, 'round-1', [target]);

  return {context, run, specs, target, world};
};

describe('the Minor rule', () => {
  test('a review Minor is recorded with no fixer call; a prose Minor still reaches the fixer', async () => {
    const minor = finding({severity: 'Minor'});
    const quiet = scriptedCalls([]);

    await runFix(flowContext(worldEffects(newWorld()), quiet.call), 'round-1', [
      minor,
    ]);

    expect(quiet.specs).toHaveLength(0);
    expect(minor.outcome).toBe('recorded');

    const prose = await fixWith(['src/a.ts'], {
      target: finding({severity: 'Minor', source: PROSE_SOURCE}),
    });

    await prose.run;
    expect(prose.specs).toHaveLength(1);
    expect(prose.target.outcome).toBe('fixed');
  });
});

describe('the fix budget', () => {
  test.each([
    ['a direct caller', 'src/b.ts'],
    ['a test that names the file', 'src/a.test.ts'],
  ])('a fix that also changes %s commits', async (_kind, other) => {
    const {run, world} = await fixWith(['src/a.ts', other]);

    await expect(run).resolves.toMatchObject({isCommitted: true});
    expect(commits(world)).toHaveLength(1);
  });

  test('a declared rename sweeps a file that held the old name', async () => {
    const {run} = await fixWith(['src/a.ts', 'src/d.ts'], {
      entries: [
        {
          changed_paths: ['src/a.ts', 'src/d.ts'],
          disposition: 'fixed',
          renamed: [{from: 'oldName', to: 'newName'}],
        },
      ],
    });

    await expect(run).resolves.toMatchObject({isCommitted: true});
  });

  test('a new file the finding names commits', async () => {
    const {run} = await fixWith(['src/a.ts', 'src/split.ts'], {
      target: finding({direction: 'move the parser into src/split.ts'}),
    });

    await expect(run).resolves.toMatchObject({isCommitted: true});
  });

  test.each([
    ['an unrelated file', 'src/c.ts'],
    ['a file the old name sat in, with no rename declared', 'src/d.ts'],
    ['a new file the finding does not name', 'src/split.ts'],
  ])(
    'a fix that changes %s parks scope-exceeded and commits nothing',
    async (_kind, other) => {
      const {context, run, target, world} = await fixWith(['src/a.ts', other]);
      const stop = await run.catch((error: unknown) => error);

      expect(stop).toBeInstanceOf(AuditStop);
      expect((stop as AuditStop).message).toMatch(
        new RegExp(
          `a fix went past its scope budget: .+ changed ${other}, outside its file, tests and direct callers`
        )
      );
      expect(target.outcome).toBe('scope-exceeded');
      expect(commits(world)).toHaveLength(0);
      expect(context.state.fixes[0]?.isCommitted).toBe(false);
    }
  );

  test("a security finding's park keeps the path out of the reason", async () => {
    const {run} = await fixWith(['src/a.ts', 'src/c.ts'], {
      target: finding({isSecurity: true}),
    });
    const stop = await run.catch((error: unknown) => error);

    expect((stop as AuditStop).message).toContain('(recorded locally)');
    expect((stop as AuditStop).message).not.toContain('src/c.ts');
  });

  test('a fixer that judges the repair wider than its budget parks scope-exceeded', async () => {
    const {run, target} = await fixWith(['src/a.ts'], {
      entries: [{disposition: 'cannot_fix', reason: 'scope: needs a split'}],
    });

    await expect(run).rejects.toThrow('a fix needs more than its scope budget');
    expect(target.outcome).toBe('scope-exceeded');
  });
});

describe('the CHANGELOG companion', () => {
  const changelog = [
    '# Changelog',
    '',
    '## [Unreleased]',
    '',
    '- an entry the fix made false',
    '',
    '## [2.3.0]',
    '',
    '- a released entry',
    '',
  ].join('\n');

  // The fix's CHANGELOG.md hunk: line 5 is under Unreleased, line 9 is not.
  const changelogFix = async (hunks: string) =>
    fixWith(['src/a.ts', 'CHANGELOG.md'], {
      world: newWorld({
        headFiles: {...HEAD_FILES, 'CHANGELOG.md': changelog},
        hunks,
      }),
    });

  test('an edit inside ## [Unreleased] commits', async () => {
    const {run} = await changelogFix('@@ -5 +5 @@\n');

    await expect(run).resolves.toMatchObject({isCommitted: true});
  });

  test('an edit to a released section abandons the fix', async () => {
    const {context, run} = await changelogFix('@@ -9 +9 @@\n');

    await expect(run).resolves.toMatchObject({isCommitted: false});
    expect(context.state.fixes[0]?.outcome).toContain('Unreleased');
  });
});

const fixerPrompt = async (isMaintainerRepo: boolean): Promise<string> => {
  const world = newWorld();
  const effects = worldEffects(world);
  const {call, specs} = scriptedCalls([fixer(world, effects)]);

  await runFix(flowContext(effects, call, {isMaintainerRepo}), 'round-1', [
    finding(),
  ]);

  return specs[0]?.prompt ?? '';
};

describe('the release-manifest line', () => {
  test('the maintainer repo hands the fixer its manifest command', async () => {
    await expect(fixerPrompt(true)).resolves.toContain(
      '/tree/.gaia/cli/gaia-maintainer release manifest --ship <path>'
    );
  });

  test('an adopter repo drops the manifest line whole', async () => {
    const prompt = await fixerPrompt(false);

    expect(prompt).not.toContain('release manifest');
    expect(prompt).not.toContain('\u0000');
  });
});
