import {describe, expect, test} from 'vitest';
import {changelogScopeCheck} from '../fix-companions.js';
import {runFix} from '../fix.js';
import {fixWith, HEAD_FILES, park} from './fix-budget-harness.js';
import {
  finding,
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

const manifestText = (files: Record<string, string>): string =>
  JSON.stringify({files, generated: 'now', version: '1'});

/** A fix that also rewrites the release manifest to hold `added`. */
const manifestFix = async (
  added: Record<string, string>,
  isMaintainerRepo: boolean,
  unreadable: string[] = []
) => {
  const world = newWorld({
    headFiles: {
      ...HEAD_FILES,
      '.gaia/manifest.json': manifestText({'src/a.ts': 'owned'}),
    },
    unreadable,
  });
  const effects = worldEffects(world);

  effects.files.set(
    '/tree/.gaia/manifest.json',
    manifestText({'src/a.ts': 'owned', ...added})
  );
  effects.files.set('/tree/src/new.ts', 'export const added = 1;\n');
  const {call} = scriptedCalls([
    fixer(world, effects, {changes: ['src/a.ts', '.gaia/manifest.json']}),
  ]);

  return runFix(flowContext(effects, call, {isMaintainerRepo}), 'round-1', [
    finding(),
  ]);
};

describe('the release companions', () => {
  test("a new file's manifest answer commits in the maintainer repo", async () => {
    await expect(
      manifestFix({'src/new.ts': 'owned'}, true)
    ).resolves.toMatchObject({isCommitted: true});
  });

  test.each([
    ['that answer in an adopter repo', {'src/new.ts': 'owned'}, false],
    ['a changed answer', {'src/a.ts': 'shared'}, true],
  ])('a manifest edit parks for %s', async (_kind, added, isMaintainerRepo) => {
    const stop = await park(manifestFix(added, isMaintainerRepo));

    expect(stop.message).toContain('scope budget');
  });

  test('a manifest git cannot read abandons the fix', async () => {
    await expect(
      manifestFix({'src/new.ts': 'owned'}, true, ['.gaia/manifest.json'])
    ).resolves.toMatchObject({
      abandoned: {message: expect.stringContaining('could not read')},
      isCommitted: false,
    });
  });

  test('a CHANGELOG.md the fix creates abandons it', async () => {
    const world = newWorld({
      headFiles: HEAD_FILES,
      untracked: ['CHANGELOG.md'],
    });
    const {context, run} = await fixWith(['src/a.ts'], {world});

    await expect(run).resolves.toMatchObject({isCommitted: false});
    expect(context.state.fixes[0]?.outcome).toContain('created CHANGELOG.md');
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

  test('a failed change listing refuses the CHANGELOG.md check', () => {
    const effects = worldEffects(newWorld({headDiffExit: 1}));
    const {call} = scriptedCalls([]);

    expect(changelogScopeCheck(flowContext(effects, call))?.message).toContain(
      'could not list'
    );
  });

  test('an edit inside ## [Unreleased] commits', async () => {
    const {run} = await changelogFix('@@ -5 +5 @@\n');

    await expect(run).resolves.toMatchObject({isCommitted: true});
  });

  test('a new Unreleased entry abandons the fix', async () => {
    const {context, run} = await changelogFix(
      '@@ -5,0 +6,3 @@\n+\n+- a new entry\n+\n'
    );

    await expect(run).resolves.toMatchObject({isCommitted: false});
    expect(context.state.fixes[0]?.outcome).toContain('added an entry');
  });

  test('an entry removed in one hunk does not pay for one added in another', async () => {
    const {run} = await changelogFix(
      '@@ -5 +4,0 @@\n-- an entry the fix made false\n@@ -6,0 +6 @@\n+- an unrelated entry\n'
    );

    await expect(run).resolves.toMatchObject({
      abandoned: {message: expect.stringContaining('added entry')},
      isCommitted: false,
    });
  });

  test('a rewording that wraps onto a second line commits', async () => {
    const {run} = await changelogFix(
      '@@ -5 +5,2 @@\n-- an entry the fix made false\n+- an entry, reworded\n+  and wrapped\n'
    );

    await expect(run).resolves.toMatchObject({isCommitted: true});
  });

  // Line 7 is the first released heading, so this lands under it.
  test('a line inserted after the section abandons the fix', async () => {
    const {run} = await changelogFix('@@ -7,0 +8 @@\n+  more\n');

    await expect(run).resolves.toMatchObject({
      abandoned: {message: expect.stringContaining('Unreleased')},
      isCommitted: false,
    });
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
  test('the maintainer repo tells the fixer where its manifest answer comes from', async () => {
    await expect(fixerPrompt(true)).resolves.toContain(
      "the gate's `release-manifest` step checks for it"
    );
  });

  test('a prompt folder that cannot be listed abandons the fix before the fixer', async () => {
    const effects = worldEffects(newWorld());
    const {run} = effects;

    effects.run = (command, args, options) =>
      command === 'ls' && args.at(-1)?.endsWith('/prompts') === true ?
        {exitCode: 2, stderr: 'no such directory', stdout: ''}
      : run(command, args, options);
    const {call, specs} = scriptedCalls([]);
    const context = flowContext(effects, call, {isMaintainerRepo: true});

    await expect(
      runFix(context, 'round-1', [finding()])
    ).resolves.toMatchObject({isCommitted: false});
    expect(context.state.fixes[0]?.outcome).toContain('could not be listed');
    expect(specs).toHaveLength(0);
  });

  test('an adopter repo gets no manifest line', async () => {
    await expect(fixerPrompt(false)).resolves.not.toContain('release manifest');
  });
});
