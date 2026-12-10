/** Which narrow tier a change since an earlier record gets. */
import {describe, expect, test} from 'vitest';
import {chmodSync, rmSync, symlinkSync} from 'node:fs';
import path from 'node:path';
import {realEffects} from '../effects.js';
import {globMatcher, readPathClasses} from '../path-classes.js';
import {planTier} from '../tier.js';
import {CODE, createTierWorld, DRIVER} from './tier-world.js';

const world = createTierWorld();

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '../../../../..');

describe('planTier', () => {
  test('a first run, with no earlier record, audits in full', () => {
    expect(planTier(world.context(), DRIVER)).toEqual({
      reason: 'no earlier record on this branch',
      tier: 'full',
    });
  });

  test('a code change after a parked record reviews only the delta, carrying the record findings', () => {
    const parked = world.git('rev-parse', 'HEAD');
    const finding = {
      file: 'src/read.ts',
      line: 2,
      severity: 'Major',
      summary: 'off by one',
    };

    world.writeRecord({
      findings: [finding as never],
      head: parked,
      verdict: 'parked',
    });
    world.write('src/read.ts', CODE.replace('return id;', 'return id.trim();'));
    world.commit('fix');

    expect(planTier(world.context(), DRIVER)).toEqual({
      ancestor: parked,
      isPrReviewed: false,
      isSpecialistSeed: false,
      paths: ['src/read.ts'],
      priorFindings: [finding],
      reason: `changes since ${parked.slice(0, 9)}`,
      tier: 'delta',
    });
  });

  test('a comment-only change after a clean record is the prose tier', () => {
    const clean = world.git('rev-parse', 'HEAD');

    world.writeRecord({head: clean, pr_reviewed: true});
    world.write('src/read.ts', CODE.replace('once', 'exactly once'));
    world.write('wiki/page.md', 'A new page.\n');
    world.commit('words');

    expect(planTier(world.context(), DRIVER)).toMatchObject({
      isPrReviewed: true,
      paths: ['src/read.ts', 'wiki/page.md'],
      tier: 'prose',
    });
  });

  test('a comment-only change after a parked record is still a delta: prose runs only after clean', () => {
    world.writeRecord({
      head: world.git('rev-parse', 'HEAD'),
      verdict: 'parked',
    });
    world.write('src/read.ts', CODE.replace('once', 'exactly once'));
    world.commit('words');

    expect(planTier(world.context(), DRIVER).tier).toBe('delta');
  });

  test.each([
    ['instruction prose', '.claude/rules/rule.md', 'Read it twice.\n'],
    [
      'a wiki page an instruction file names',
      'wiki/concepts/Named Page.md',
      'Changed.\n',
    ],
    [
      'a named wiki page with parentheses in its name',
      'wiki/concepts/Local Sync (Concept).md',
      'Changed.\n',
    ],
    [
      'a named wiki page under a folder with spaces and parentheses',
      'wiki/Team Docs (internal)/Deploy.md',
      'Changed.\n',
    ],
    [
      'a wiki page named after a folder mention on its line',
      'wiki/concepts/Followed Page.md',
      'Changed.\n',
    ],
  ])('%s is never the prose tier', (_kind, file, text) => {
    world.writeRecord({head: world.git('rev-parse', 'HEAD')});
    world.write(file, text);
    world.commit('instruction');

    expect(planTier(world.context(), DRIVER).tier).toBe('delta');
  });

  test('a file put back to its base version since a clean record is still read', () => {
    const clean = world.git('rev-parse', 'HEAD');

    world.writeRecord({head: clean});
    rmSync(path.join(world.root, 'src/read.ts'));
    world.write('wiki/page.md', 'A new page.\n');
    world.commit('revert');

    expect(planTier(world.context(), DRIVER)).toMatchObject({
      paths: ['src/read.ts', 'wiki/page.md'],
      tier: 'delta',
    });
  });

  test('a catch-up merge leaves the base branch paths out and rules out the prose tier', () => {
    const clean = world.git('rev-parse', 'HEAD');

    world.writeRecord({head: clean});
    world.git('checkout', '-q', 'main');
    world.write('main-only.ts', 'export const x = 1;\n');
    world.commit('main moves');
    world.git('checkout', '-q', 'feature');
    world.git('merge', '-q', '--no-edit', 'main');
    world.write('src/read.ts', CODE.replace('once', 'exactly once'));
    world.commit('words');

    // The merge base moves with the catch-up merge.
    world.base = world.git('merge-base', 'HEAD', 'main');

    expect(planTier(world.context(), DRIVER)).toMatchObject({
      paths: ['src/read.ts'],
      tier: 'delta',
    });
  });

  test.each([
    ['a protected path', 'guarded/x.ts', 'guarded/x.ts is protected'],
    [
      'an enforcement path',
      'enforced.sh',
      'enforced.sh is an enforcement path',
    ],
  ])('a delta touching %s audits in full', (_kind, file, reason) => {
    world.writeRecord({
      head: world.git('rev-parse', 'HEAD'),
      verdict: 'parked',
    });
    world.write(file, 'x\n');
    world.commit('touch');

    expect(planTier(world.context(), DRIVER)).toEqual({reason, tier: 'full'});
  });

  test('a Markdown symlink whose target changed is never the prose tier', () => {
    const link = path.join(world.root, 'docs/guide.md');

    world.write('docs/real.md', 'Real.\n');
    symlinkSync('real.md', link);
    world.writeRecord({head: world.commit('link')});
    rmSync(link);
    symlinkSync('../src/read.ts', link);
    world.commit('retarget');

    expect(planTier(world.context(), DRIVER).tier).toBe('delta');
  });

  test('a wiki page whose pointer an earlier commit removed is still instruction prose', () => {
    world.write('.claude/rules/rule.md', 'No pointer.\n');
    world.writeRecord({head: world.commit('drop the pointer')});
    world.write('wiki/concepts/Named Page.md', 'Changed.\n');
    world.commit('edit the page');

    expect(planTier(world.context(), DRIVER).tier).toBe('delta');
  });

  test('the shipped instruction class covers the skill templates', () => {
    const classes = readPathClasses(realEffects, REPOSITORY_ROOT);
    const isInstruction = globMatcher(
      classes.ok ? classes.classes.instruction : []
    );

    expect(
      [
        '.gaia/templates/react-doctor/SKILL.md',
        '.gaia/templates/react-doctor/references/explain.md',
      ].filter((file) => !isInstruction(file))
    ).toEqual([]);
  });

  test('a mode change alone is never the prose tier', () => {
    world.writeRecord({head: world.git('rev-parse', 'HEAD')});
    chmodSync(path.join(world.root, 'src/read.ts'), 0o755);
    world.commit('chmod');

    expect(planTier(world.context(), DRIVER).tier).toBe('delta');
  });

  test('an unreadable grep of the instruction files rules out the prose tier', () => {
    world.writeRecord({head: world.git('rev-parse', 'HEAD')});
    world.write('wiki/page.md', 'A new page.\n');
    world.commit('words');

    const flow = world.context();

    flow.effects = {
      ...realEffects,
      run: (command, args, options) =>
        args.includes('grep') ?
          {exitCode: 128, stderr: 'fatal', stdout: ''}
        : realEffects.run(command, args, options),
    };

    expect(planTier(flow, DRIVER).tier).toBe('delta');
  });

  test.each([
    ['no path classes', '.gaia/audit/path-classes.json'],
    ['no scoped review prompt', '.gaia/audit/prompts/review-delta.md'],
  ])('a merge base with %s audits in full', (_kind, file) => {
    world.writeRecord({
      head: world.git('rev-parse', 'HEAD'),
      verdict: 'parked',
    });
    world.write('src/read.ts', CODE.replace('return id;', 'return id.trim();'));
    world.commit('fix');
    rmSync(path.join(world.machineryRoot, file));

    expect(planTier(world.context(), DRIVER).tier).toBe('full');
  });
});
