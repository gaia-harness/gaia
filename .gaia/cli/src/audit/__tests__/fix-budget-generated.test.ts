import {describe, expect, test} from 'vitest';
import {fixWith, HEAD_FILES, park} from './fix-budget-harness.js';
import {AUDIT, commits, finding, newWorld} from './fix-world.js';

describe('the fix budget', () => {
  describe('a generated file the fix rebuilt', () => {
    const source = '.gaia/cli/src/audit/a.ts';
    const bundle = '.gaia/cli/gaia';
    const other = '.gaia/cli/src/audit/other.ts';
    const rebuilt = async (
      changes: string[],
      {
        bundleText = 'bundle\n',
        generatedExit = 0,
        isMaintainerRepo = true,
        mark = 'set',
        pullRequestChanged = ['src/a.ts'],
        target = finding({file: source}),
      } = {}
    ) =>
      fixWith(changes, {
        isMaintainerRepo,
        target,
        world: newWorld({
          generated: {[bundle]: mark},
          generatedExit,
          headFiles: {
            ...HEAD_FILES,
            [bundle]: bundleText,
            [other]: '2\n',
            [source]: '1\n',
          },
          pullRequestChanged,
        }),
      });

    test.each(['set', 'true'])(
      'commits beside the in-budget change to the src folder beside it, marked %s',
      async (mark) => {
        const {run, world} = await rebuilt([source, bundle], {mark});

        await expect(run).resolves.toMatchObject({isCommitted: true});
        expect(commits(world)).toHaveLength(1);
      }
    );

    test('is charged beside an out-of-budget change to the src folder beside it', async () => {
      const {effects, run, world} = await rebuilt([other, bundle]);

      await park(run);
      expect(
        (effects.files.get(`${AUDIT}/events.jsonl`) ?? '')
          .split('\n')
          .find((line) => line.includes('"fix-abandoned"'))
      ).toContain(bundle);
      expect(commits(world)).toHaveLength(0);
    });

    test.each([
      {
        changes: ['src/a.ts', bundle],
        isMaintainerRepo: true,
        name: 'with no change to the src folder beside it',
        target: finding(),
      },
      {
        changes: ['.gaia/cli/templates/a.md', bundle],
        isMaintainerRepo: true,
        name: 'beside a change in its folder outside src',
        target: finding({file: '.gaia/cli/templates/a.md'}),
      },
      {
        changes: [source, bundle],
        isMaintainerRepo: false,
        name: 'outside the maintainer repository',
        target: finding({file: source}),
      },
      {changes: [bundle], name: 'with only the bundle changed'},
      {
        bundleText: "run('src/a.ts');\n",
        changes: ['src/a.ts', bundle],
        name: 'with no source change, though its text names the finding file',
        target: finding(),
      },
      {
        changes: ['src/a.ts', bundle],
        name: 'with no source change, though the pull request changed the bundle',
        pullRequestChanged: ['src/a.ts', bundle],
        target: finding(),
      },
      {
        changes: ['src/a.ts', bundle],
        name: 'with no source change, for a finding that names no file',
        pullRequestChanged: ['src/a.ts', bundle],
        target: finding({file: ''}),
      },
      {changes: [source, bundle], mark: 'false', name: 'marked false'},
      {changes: [source, bundle], mark: 'unset', name: 'marked unset'},
    ])('parks $name', async ({changes, ...options}) => {
      const {run, world} = await rebuilt(changes, options);
      const stop = await park(run);

      expect(stop.message).toMatch(new RegExp(`changed ${bundle}$`));
      expect(commits(world)).toHaveLength(0);
    });

    test('abandons without parking when its attributes cannot be read', async () => {
      const {context, run, world} = await rebuilt([source, bundle], {
        generatedExit: 1,
        pullRequestChanged: [source, bundle],
      });

      await expect(run).resolves.toMatchObject({isCommitted: false});
      expect(context.state.fixes[0]?.outcome).toContain(
        'git could not read which changed files are generated'
      );
      expect(commits(world)).toHaveLength(0);
    });
  });
});
