import {describe, expect, test} from 'vitest';
import {publicStem} from '../challenge.js';
import {realEffects} from '../effects.js';
import {fixTreeChecks} from '../fix-guards.js';
import {
  commitBranch,
  context,
  repository,
  runLaterFix,
  useScratchRepository,
  write,
} from './fix-guards-world.js';
import {finding} from './fix-world.js';

useScratchRepository();

describe('the tree checks', () => {
  test.each(['prose', 'review'])(
    'a %s fix that changes code commits: every fix is held to the same checks',
    async (label) => {
      await expect(
        runLaterFix({...context(''), base: 'HEAD'}, label, () => {
          write('src/a.ts', 'export const a = 2; // one\n');
        })
      ).resolves.toEqual({
        commits: [`fix(audit): address ${label} findings`],
        refusal: undefined,
      });
    }
  );

  test('a judge redirect commit never names its finding id', async () => {
    const outcome = await runLaterFix(
      {...context(''), base: 'HEAD'},
      'judge-redirect-review-3',
      () => {
        write('src/a.ts', 'export const a = 2; // one\n');
      }
    );

    expect(outcome.commits).toEqual([
      'fix(audit): address judge redirect findings',
    ]);
  });

  test.each(['', '-minors'])(
    'no commit message of a judge redirect%s fix names the finding id',
    async (suffix) => {
      const redirected = finding({id: 'zebra#7'});
      const flow = {...context(''), base: 'HEAD'};
      const label = `judge-redirect-${publicStem(flow, redirected)}${suffix}`;
      const before = realEffects
        .run('git', ['-C', repository.root, 'rev-parse', 'HEAD'])
        .stdout.trim();

      expect(label).toContain('zebra');

      const outcome = await runLaterFix(
        flow,
        label,
        () => {
          write('src/a.ts', 'export const a = 2; // one\n');
        },
        {},
        [redirected]
      );
      const messages = realEffects.run('git', [
        '-C',
        repository.root,
        'log',
        '--format=%B',
        `${before}..HEAD`,
      ]).stdout;

      expect(outcome.commits).toEqual([
        'fix(audit): address judge redirect findings',
      ]);
      expect(messages).not.toContain('zebra');
    }
  );

  test.each([
    [
      "the audit's own prompt, while the branch changes another file",
      '.gaia/audit/prompts/review.md',
      'Report every finding.\n',
      'Report each finding.\n',
      false,
      [".gaia/audit/prompts/review.md is the audit's own machinery"],
    ],
    [
      "the audit's own prompt, which the branch does change (allowed)",
      '.gaia/audit/prompts/review.md',
      'Report every finding.\n',
      'Report each finding.\n',
      true,
      [],
    ],
  ])(
    'a fix is held to the machinery check: %s',
    (_kind, file, before, after, isChangedByBranch, refusals) => {
      commitBranch(file, before, isChangedByBranch);
      write(file, after);

      const flow = {...context(''), base: 'merge-base'};
      const refused = fixTreeChecks
        .map((check) => check(flow)?.message)
        .filter(Boolean)
        .join('\n');

      expect(refused.split('\n').filter(Boolean)).toHaveLength(refusals.length);

      for (const why of refusals) expect(refused).toContain(why);
    }
  );
});
