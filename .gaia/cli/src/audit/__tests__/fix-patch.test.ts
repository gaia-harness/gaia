import {describe, expect, test, vi} from 'vitest';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {registerTemporaryDirectories} from '../../fitness/check-support.js';
import {droppedFixLines} from '../fix-patch.js';
import {runFix} from '../fix.js';
import {argvOf} from './fake-effects.js';
import {second, treeWorld} from './fix-drop-world.js';
import {fixRound, writeResult} from './fix-round-repo.js';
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

  test('leave out a finding a later round fixed', () => {
    expect(droppedFixLines(dropped(finding({outcome: 'fixed'})))).toEqual([]);
  });
});
