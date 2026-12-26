import {describe, expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {runFix} from '../fix.js';
import {hasWord, namesFile} from '../names-file.js';
import {fixWith, HEAD_FILES, park} from './fix-budget-harness.js';
import {stopsAtRerun} from './fix-drop-world.js';
import type {Entries} from './fix-once.js';
import {
  commits,
  finding,
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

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

  test('a route file cited by a unique basename commits', async () => {
    const route = 'app/routes/_public.$id.tsx';
    const {run} = await fixWith(['src/a.ts', route], {
      target: finding({summary: 'see _public.$id.tsx:42'}),
      world: newWorld({
        headFiles: {...HEAD_FILES, [route]: 'export default 1;\n'},
      }),
    });

    await expect(run).resolves.toMatchObject({isCommitted: true});
  });

  test.each(['./', '.../', '…/'])(
    'a file cited by line behind a leading %s commits',
    async (prefix) => {
      const sibling = 'tools/audit/siblings.ts';
      const {run} = await fixWith(['src/a.ts', sibling], {
        target: finding({summary: `see ${prefix}audit/siblings.ts:188`}),
        world: newWorld({
          headFiles: {...HEAD_FILES, [sibling]: 'export default 1;\n'},
        }),
      });

      await expect(run).resolves.toMatchObject({isCommitted: true});
    }
  );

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
        new RegExp(`a fix went past its scope budget: .+ changed ${other}$`)
      );
      expect(target.outcome).toBe('scope-exceeded');
      expect(commits(world)).toHaveLength(0);
      expect(context.state.fixes[0]?.isCommitted).toBe(false);
    }
  );

  test.each(['.gaia/release-exclude', '.gaia/retired-paths-allowlist.tsv'])(
    'the path list %s naming the file is not a caller of it',
    async (list) => {
      const {run, world} = await fixWith(['src/a.ts', list], {
        world: newWorld({headFiles: {...HEAD_FILES, [list]: 'src/a.ts\n'}}),
      });

      await expect(run).rejects.toThrow('went past its scope budget');
      expect(commits(world)).toHaveLength(0);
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

  test.each<{
    behaviors?: {behavior: string; kind: string}[];
    entries?: Entries;
    held: string;
    shown: string;
    targets: ReturnType<typeof finding>[];
  }>([
    {
      behaviors: [{behavior: 'only owners read', kind: 'access'}],
      held: 'none, but the fix declares a security behavior',
      shown: '(recorded locally)',
      targets: [finding()],
    },
    {
      held: 'the only finding, on a path past the budget',
      shown: '(recorded locally)',
      targets: [finding({isSecurity: true})],
    },
    {
      entries: [
        {changed_paths: ['src/a.ts', 'src/c.ts'], disposition: 'fixed'},
        {disposition: 'fixed', finding_class: 'defect/review#2'},
      ],
      held: 'a finding other than the one that claims the path',
      shown: '(recorded locally)',
      targets: [finding(), finding({id: 'review#2', isSecurity: true})],
    },
    {
      held: 'a finding with no budget of its own',
      shown: '(recorded locally)',
      targets: [
        finding(),
        finding({
          file: 'Unit Tests',
          id: 'review#2',
          isSecurity: true,
          source: 'ci',
        }),
      ],
    },
    {
      entries: [
        {
          changed_paths: ['src/a.ts', 'src/c.ts'],
          disposition: 'cannot_fix',
          reason: 'scope: the repair also needs src/c.ts',
        },
      ],
      held: 'returned as wider than its budget, naming the path',
      shown: 'a fix needs more than its scope budget',
      targets: [finding({isSecurity: true})],
    },
  ])(
    'no changed path is named when the security finding is $held',
    async ({behaviors, entries, shown, targets}) => {
      const changes = ['src/a.ts', 'src/c.ts'];
      const world = newWorld({headFiles: HEAD_FILES});
      const effects = worldEffects(world);
      const {call} = scriptedCalls([
        fixer(world, effects, {
          behaviors,
          changes,
          entries: entries ?? [{changed_paths: changes, disposition: 'fixed'}],
        }),
        stopsAtRerun,
      ]);
      const context = flowContext(effects, call);
      const stop: unknown = await runFix(context, 'round-1', targets).catch(
        (error: unknown) => error
      );
      // The comment prints both.
      const published = [String(stop), ...context.state.tests].join('\n');

      expect(stop).toBeInstanceOf(Error);
      expect(published).toContain(shown);
      expect(published).not.toContain('src/c.ts');
    }
  );

  test('a non-ASCII file the fix changes is inside its own budget', async () => {
    const file = 'src/café.ts';
    const {run} = await fixWith([file], {
      target: finding({file}),
      world: newWorld({headFiles: {...HEAD_FILES, [file]: ''}}),
    });

    await expect(run).resolves.toMatchObject({isCommitted: true});
  });

  test('the file of a security finding the run holds stays out of the reason', async () => {
    const world = newWorld({headFiles: HEAD_FILES});
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {changes: ['src/a.ts', 'src/c.ts']}),
    ]);
    const context = flowContext(effects, call);

    context.state.findings.push(
      finding({file: 'src/c.ts', id: 'review#9', isSecurity: true})
    );
    const stop = await park(runFix(context, 'round-1', [finding()]));

    expect(stop.message).toContain('(recorded locally)');
    expect(stop.message).not.toContain('src/c.ts');
  });

  test.each<{
    changes?: string[];
    entries?: Entries;
    held: Parameters<typeof finding>[0];
    scenario: string;
    targets?: ReturnType<typeof finding>[];
  }>([
    {held: {file: 'src/c.ts'}, scenario: 'still open'},
    {held: {file: 'src/c.ts', outcome: 'fixed'}, scenario: 'already fixed'},
    {held: {file: 'src/c.ts', outcome: 'recorded'}, scenario: 'only recorded'},
    {held: {file: './src/c.ts'}, scenario: 'cited under another spelling'},
    {
      held: {file: 'Src/C.ts', trackedFile: 'src/c.ts'},
      scenario: 'tied to the path by its tracked file',
    },
    {held: {file: ''}, scenario: 'naming no file, so covering every file'},
    {
      changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
      held: {file: 'src/c.ts'},
      scenario: 'on the second path past the budget',
    },
    {
      entries: [{changed_paths: ['src/a.ts'], disposition: 'fixed'}],
      held: {file: 'src/c.ts'},
      scenario: 'on a path no finding claims',
      targets: [finding(), finding({file: 'src/b.ts', id: 'review#2'})],
    },
    {
      entries: [
        {disposition: 'cannot_fix', reason: 'scope: also needs src/c.ts'},
      ],
      held: {file: 'src/c.ts'},
      scenario: 'on the file a too-wide repair names',
    },
  ])(
    'the park reason never names the file of an untargeted security finding $scenario',
    async ({
      changes = ['src/a.ts', 'src/c.ts'],
      entries,
      held,
      targets = [finding()],
    }) => {
      const world = newWorld({headFiles: HEAD_FILES});
      const effects = worldEffects(world);
      const {call} = scriptedCalls([fixer(world, effects, {changes, entries})]);
      const context = flowContext(effects, call);

      context.state.findings.push(
        finding({id: 'review#9', isSecurity: true, ...held})
      );
      const stop = await park(runFix(context, 'round-1', targets));

      expect(stop.message).toContain('scope budget');
      expect(stop.message).not.toContain('c.ts');
    }
  );

  test('a fixer that judges the repair wider than its budget parks scope-exceeded', async () => {
    const {run, target} = await fixWith(['src/a.ts'], {
      entries: [{disposition: 'cannot_fix', reason: 'scope: needs a split'}],
    });

    await expect(run).rejects.toThrow('a fix needs more than its scope budget');
    expect(target.outcome).toBe('scope-exceeded');
  });

  test('the scope prefix is read in any case', async () => {
    const {run, target} = await fixWith(['src/a.ts'], {
      entries: [{disposition: 'cannot_fix', reason: 'Scope : needs a split'}],
    });
    const stop = await park(run);

    expect(stop.message).toContain('a fix needs more than its scope budget');
    expect(target.outcome).toBe('scope-exceeded');
  });
});

describe('the names that put a file in budget', () => {
  test.each([
    [
      'a document naming a module by basename',
      'See `utils.ts`.\n',
      'wiki/a.md',
      'app/lib/utils.ts',
      false,
    ],
    [
      'a page citing a module by its whole path',
      'See `app/lib/utils.ts`.\n',
      'wiki/a.md',
      'app/lib/utils.ts',
      false,
    ],
    [
      'a shell call behind a variable root',
      'node "$ROOT/.gaia/scripts/list.mjs"\n',
      'run.sh',
      '.gaia/scripts/list.mjs',
      true,
    ],
    [
      'a mention behind another folder',
      'see other/notes.md\n',
      'a.md',
      'docs/notes.md',
      false,
    ],
  ])('%s', (_kind, text, importer, target, isNamed) => {
    expect(namesFile(text, importer, target)).toBe(isNamed);
  });

  test.each([
    [
      'an alias import of a folder index',
      "import X from '~/components/document';\n",
      'apps/web/app/routes/a.tsx',
      true,
    ],
    [
      'a relative import of the folder',
      "import X from '..';\n",
      'apps/web/app/components/document/tests/index.test.tsx',
      true,
    ],
    [
      'an import of another index',
      "import X from './index';\n",
      'apps/web/app/components/other/a.tsx',
      false,
    ],
  ])('%s', (_kind, text, importer, isNamed) => {
    expect(
      namesFile(text, importer, 'apps/web/app/components/document/index.tsx')
    ).toBe(isNamed);
  });

  test.each([
    ['apps/web/app/x.test.tsx', false],
    ['test/x.test.ts', true],
  ])(
    'whether an alias import from %s reaches a root file',
    (importer, isNamed) => {
      expect(
        namesFile("import 'test/setup';\n", importer, 'test/setup.ts')
      ).toBe(isNamed);
    }
  );

  test('a rename to a longer name counts the old one as gone', () => {
    expect(hasWord('parseStrict()', 'parse')).toBe(false);
  });
});
