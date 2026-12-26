import {describe, expect, test, vi} from 'vitest';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {registerTemporaryDirectories} from '../../fitness/check-support.js';
import {droppedFixLines} from '../fix-patch.js';
import {runFix} from '../fix.js';
import {argvOf, ok} from './fake-effects.js';
import {namingE, second, treeWorld} from './fix-drop-world.js';
import {fixRound, writeResult} from './fix-round-repo.js';
import {
  constants,
  edits,
  failing,
  SECURITY_TEST,
  textOf,
  writesAccessBehavior,
  writesTest,
} from './fix-split-round.js';
import {finding, fixer, flowContext, scriptedCalls} from './fix-world.js';
import {git, write} from './gate-manifest-repo.js';

// A whole fix round starts many git processes, slow under a full parallel run.
vi.setConfig({testTimeout: 30_000});

const temporaryDirectory = registerTemporaryDirectories('gaia-fix-patch-');

const FILE = 'app/a.ts';

const NEW_FILE = 'app/café.ts';

const refused = [{detail: FILE, kind: 'enforcement-path'}];

describe('a fix the driver drops', () => {
  test('is saved whole as a patch git can apply, whatever the git settings, and named at the end', async () => {
    const {auditFolder, before, outcome, root, state} = await fixRound(
      temporaryDirectory(),
      FILE,
      {
        steps: (repository) => {
          git(repository, 'config', 'diff.noprefix', 'true');

          const fixes = (spec: {prompt: string}): undefined => {
            write(repository, FILE, 'export const repaired = 1;\n');
            write(repository, NEW_FILE, 'export const added = 1;\n');
            // Not UTF-8.
            writeFileSync(
              path.join(repository, 'app/latin.ts'),
              Buffer.from([0x2f, 0x2f, 0xe9, 0x0a])
            );
            writeResult(spec.prompt, [FILE, NEW_FILE, 'app/latin.ts']);
          };

          return [fixes, fixes];
        },
        verifierErrors: () => refused,
      }
    );

    expect(outcome.abandoned).toBeDefined();
    expect(existsSync(path.join(root, NEW_FILE))).toBe(false);

    const patch = path.join(auditFolder, 'dropped-fix-1-1.patch');

    git(root, 'apply', patch);
    expect(readFileSync(path.join(root, FILE), 'utf8')).toContain('repaired');
    expect(existsSync(path.join(root, NEW_FILE))).toBe(true);
    expect([...readFileSync(path.join(root, 'app/latin.ts'))]).toEqual([
      0x2f, 0x2f, 0xe9, 0x0a,
    ]);
    expect(droppedFixLines(state)).toEqual([
      `dropped fix for review#1 saved as a patch on ${before.slice(0, 9)}: ${patch}`,
    ]);
  });

  test('is saved alone, and before its files go back, when the others stay', async () => {
    const {effects, world} = treeWorld();
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
        entries: [
          {changed_paths: ['src/a.ts'], disposition: 'fixed'},
          {
            changed_paths: ['src/d.ts', 'src/c.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
        ],
      }),
    ]);

    await runFix(flowContext(effects, call), 'round-1', [finding(), second()]);

    const commands = effects.runs.map((run) => argvOf(run).join(' '));
    const saved = commands.findIndex((command) =>
      command.includes('--output=')
    );

    expect(commands[saved]).toMatch(
      /dropped-fix-1-1\.patch .* -- :\(literal\)src\/d\.ts :\(literal\)src\/c\.ts$/
    );
    expect(saved).toBeLessThan(
      commands.findIndex((command) => command.includes(' restore '))
    );
  });

  test('is saved when its security test stays red and only it is reverted', async () => {
    const repaired = constants(0, 20);
    const {auditFolder, before, outcome, root, state} = await fixRound(
      temporaryDirectory(),
      FILE,
      {
        pnpm: (_root, args) =>
          args.includes(SECURITY_TEST) ? failing('') : ok(),
        steps: (repository) => {
          // As every GAIA project does: the run marks a security finding there.
          write(repository, '.git/info/exclude', '.gaia/local/\n');

          return [
            writesAccessBehavior(repository),
            writesTest(repository, SECURITY_TEST, constants(0, 5)),
            edits(repository, {[FILE]: repaired}),
          ];
        },
      }
    );
    const patch = path.join(auditFolder, 'dropped-fix-1-1.patch');

    expect(outcome.isCommitted).toBe(true);
    expect(textOf(root, FILE)).not.toBe(repaired);
    expect(droppedFixLines(state)).toEqual([
      `dropped fix for a security finding saved as a patch on ${before.slice(0, 9)}: ${patch}`,
    ]);

    git(root, 'checkout', '-q', before);
    git(root, 'apply', patch);
    expect(textOf(root, FILE)).toBe(repaired);
  });
});

describe('the findings a patch is recorded for', () => {
  test('leave out one whose entry claims no fix, or a fix the patch does not hold', async () => {
    const others = ['review#2', 'review#3', 'review#4'].map((id) =>
      finding({file: FILE, id})
    );

    const fixes = (repository: string) => (spec: {prompt: string}) => {
      write(repository, FILE, 'export const repaired = 1;\n');
      writeResult(spec.prompt, [FILE], {
        entries: [
          {disposition: 'disputed', finding_class: 'defect/review#2'},
          {disposition: 'cannot_fix', finding_class: 'defect/review#3'},
          {
            changed_paths: ['app/earlier.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#4',
          },
        ],
      });

      return undefined;
    };
    const {state} = await fixRound(temporaryDirectory(), FILE, {
      others,
      steps: (repository) => [fixes(repository), fixes(repository)],
      verifierErrors: () => refused,
    });

    expect(droppedFixLines(state)).toEqual([
      expect.stringMatching(/^dropped fix for review#1 saved /),
    ]);
  });

  test('leave out one a drop took out before the round was abandoned', async () => {
    const {effects, world} = treeWorld({
      writerDelta: ['src/a.ts', 'src/d.ts', 'src/e.ts'],
    });

    for (const number of [1, 2]) {
      effects.files.set(`/audit/dropped-fix-1-${number}.patch`, 'diff');
    }

    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/e.ts', 'src/d.ts', 'src/c.ts'],
        entries: [
          // Its fix leans on the budget of the one that is dropped.
          {changed_paths: ['src/a.ts', 'src/e.ts'], disposition: 'fixed'},
          {
            changed_paths: ['src/d.ts', 'src/c.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
        ],
      }),
      () => {
        throw new Error('stop');
      },
    ]);
    const context = flowContext(effects, call);

    await expect(
      runFix(context, 'round-1', [
        finding(),
        finding({file: 'src/d.ts', id: 'review#2', summary: namingE}),
      ])
    ).rejects.toThrow('stop');
    expect(
      context.state.droppedFixes
        ?.slice(0, 2)
        .map(({findings}) => findings.map(({id}) => id))
    ).toEqual([['review#2'], ['review#1']]);
  });
});

const dropped = (...findings: ReturnType<typeof finding>[]) => ({
  droppedFixes: [{base: 'a'.repeat(40), findings, patch: '/audit/x.patch'}],
});

describe('the lines on dropped fixes', () => {
  test('name no security finding', () => {
    expect(
      droppedFixLines(dropped(finding({isSecurity: true}), second()))
    ).toEqual([
      'dropped fix for a security finding, review#2 saved as a patch on aaaaaaaaa: /audit/x.patch',
    ]);
  });

  test('give a patch recorded for no finding a line too', () => {
    expect(droppedFixLines(dropped())).toEqual([
      'dropped edits, recorded for no finding, saved as a patch on aaaaaaaaa: /audit/x.patch',
    ]);
  });

  test('leave out a finding a later round fixed', () => {
    expect(droppedFixLines(dropped(finding({outcome: 'fixed'})))).toEqual([]);
  });
});
