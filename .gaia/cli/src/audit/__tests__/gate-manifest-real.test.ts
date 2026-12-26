import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {FixAbandoned} from '../fix-abandoned.js';
import {isCompanion, MANIFEST} from '../fix-companions.js';
import {readManifestBaseline, releaseManifestStep} from '../gate-manifest.js';
import type {FlowContext} from '../state.js';
import {
  declare,
  gatePass,
  git,
  PROCESS_TIMEOUT_MILLISECONDS,
  REAL_CLI_TIMEOUT_MILLISECONDS,
  repair,
  setup as setupIn,
  write,
} from './gate-manifest-repo.js';

let scratch = '';

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'gate-manifest-real-'));
});

afterEach(() => {
  rmSync(scratch, {force: true, recursive: true});
});

const setup = (options?: Parameters<typeof setupIn>[1]) =>
  setupIn(scratch, options);

const commitAndCheck = (context: FlowContext, paths: string[]): string => {
  git(context.root, 'add', '-A', '--', ...paths);
  git(context.root, 'commit', '-q', '-m', 'fix');

  return execFileSync(
    'node',
    ['.gaia/cli/gaia-maintainer', 'release', 'manifest', '--check'],
    {cwd: context.root, encoding: 'utf8', timeout: PROCESS_TIMEOUT_MILLISECONDS}
  );
};

describe(
  'the fix gate release manifest step, on the real CLI',
  {timeout: REAL_CLI_TIMEOUT_MILLISECONDS},
  () => {
    test('a fix that adds a shipped file fails, is repaired with the logged command, and commits clean', async () => {
      const {context, session} = setup();

      session.manifestBaseline = await readManifestBaseline(context);
      write(context.root, 'app/new.ts', 'export {};\n');
      declare(session, ['app/new.ts']);

      const first = await gatePass(session, 'gate-1');

      expect(first.isPassing).toBe(false);
      expect(first.log).toContain('drift the fix made');
      expect(first.log).toContain('app/new.ts');

      repair(context.root, first.log, 'app/new.ts');
      declare(session, ['app/new.ts', MANIFEST]);

      await expect(gatePass(session, 'gate-2')).resolves.toMatchObject({
        isPassing: true,
      });
      expect(isCompanion(context, MANIFEST)).toBe(true);
      expect(commitAndCheck(context, ['app/new.ts', MANIFEST])).toContain(
        'clean'
      );
    });

    test('judges only the new files the fix declares by their own paths, as its commit does', async () => {
      const {context, session} = setup();

      session.manifestBaseline = await readManifestBaseline(context);
      write(context.root, 'app/[ab].ts', 'export {};\n');
      write(context.root, 'app/a.ts', 'export const a = 1;\n');
      write(context.root, 'app/wip.ts', 'mine\n');
      declare(session, ['app/', 'app/a.ts', 'app/[ab].ts']);

      const {isPassing, log} = await gatePass(session, 'gate-1');

      expect(isPassing).toBe(false);
      expect(log).toContain('app/[ab].ts');
      expect(log).not.toContain('app/wip.ts');

      declare(session, ['app/', 'app/a.ts']);
      rmSync(path.join(context.root, 'app/[ab].ts'));

      await expect(gatePass(session, 'gate-2')).resolves.toMatchObject({
        isPassing: true,
      });
    });

    test('a fix that deletes a shipped file drops its entry and commits clean', async () => {
      const {context, session} = setup();

      session.manifestBaseline = await readManifestBaseline(context);
      rmSync(path.join(context.root, 'app/b.ts'));
      declare(session, ['app/b.ts']);

      const first = await gatePass(session, 'gate-1');

      expect(first.isPassing).toBe(false);
      expect(first.log).toContain('app/b.ts');

      repair(context.root, first.log, undefined);
      declare(session, ['app/b.ts', MANIFEST]);

      await expect(gatePass(session, 'gate-2')).resolves.toMatchObject({
        isPassing: true,
      });
      expect(isCompanion(context, MANIFEST)).toBe(true);
      expect(commitAndCheck(context, ['app/b.ts', MANIFEST])).toContain(
        'clean'
      );
    });

    test('drift the round opened with passes, and new drift beside it still fails', async () => {
      const {context, session} = setup();

      write(context.root, 'app/old.ts', 'export {};\n');
      git(context.root, 'add', '-A');
      git(context.root, 'commit', '-q', '-m', 'unanswered');
      session.manifestBaseline = await readManifestBaseline(context);
      write(context.root, 'app/a.ts', 'export const a = 1;\n');
      declare(session, ['app/a.ts']);

      await expect(gatePass(session, 'gate-1')).resolves.toMatchObject({
        isPassing: true,
      });

      write(context.root, 'app/new.ts', 'export {};\n');
      declare(session, ['app/a.ts', 'app/new.ts']);

      const second = await gatePass(session, 'gate-2');

      expect(second.isPassing).toBe(false);
      expect(second.log).toContain('app/new.ts');
      expect(second.log).not.toMatch(/drift the fix made:[^=]*app\/old\.ts/);
    });

    test('a file the commit would not stage asks for no answer', async () => {
      const {context, session} = setup();

      session.manifestBaseline = await readManifestBaseline(context);
      write(context.root, 'app/stray.ts', 'export {};\n');
      write(context.root, 'app/a.ts', 'export const a = 1;\n');
      declare(session, ['app/a.ts']);

      await expect(gatePass(session, 'gate-1')).resolves.toMatchObject({
        isPassing: true,
      });
    });

    test('a check that prints no report fails the fix', async () => {
      const {context, session} = setup();

      session.manifestBaseline = await readManifestBaseline(context);
      write(context.root, '.gaia/cli/gaia-maintainer', 'process.exit(3);\n');
      write(context.root, 'app/a.ts', 'export const a = 1;\n');
      declare(session, ['app/a.ts']);

      const gate = await gatePass(session, 'gate-1');

      expect(gate.isPassing).toBe(false);
      expect(gate.log).toContain('printed no drift report');
    });

    test('with no round-open report, only drift naming a file the fix stages fails it', async () => {
      const {context, session} = setup();

      write(context.root, 'app/old.ts', 'export {};\n');
      git(context.root, 'add', '-A');
      git(context.root, 'commit', '-q', '-m', 'unanswered');
      session.manifestBaseline = undefined;
      write(context.root, 'app/a.ts', 'export const a = 1;\n');
      declare(session, ['app/a.ts']);

      await expect(gatePass(session, 'gate-1')).resolves.toMatchObject({
        isPassing: true,
      });

      write(context.root, 'app/new.ts', 'export {};\n');
      declare(session, ['app/a.ts', 'app/new.ts']);

      const second = await gatePass(session, 'gate-2');

      expect(second.isPassing).toBe(false);
      expect(second.log).toContain('app/new.ts');
      expect(second.log).not.toMatch(/drift the fix made:[^=]*app\/old\.ts/);
    });

    test('with no report when the round opened or at the gate, a fix that adds or deletes no file passes', async () => {
      const {context, session} = setup();

      write(context.root, '.gaia/cli/gaia-maintainer', 'process.exit(3);\n');
      session.manifestBaseline = await readManifestBaseline(context);
      write(context.root, 'app/a.ts', 'export const a = 1;\n');
      declare(session, ['app/a.ts']);

      const gate = await gatePass(session, 'gate-1');

      expect(session.manifestBaseline).toBeUndefined();
      expect(gate.isPassing).toBe(true);
      expect(gate.log).toContain('as it did when the round opened');
    });

    test('with no report when the round opened or at the gate, a fix that adds a file beside one the manifest lists is abandoned', async () => {
      const {context, session} = setup();

      write(context.root, '.gaia/cli/gaia-maintainer', 'process.exit(3);\n');
      session.manifestBaseline = await readManifestBaseline(context);
      write(context.root, 'app/new.ts', 'export {};\n');
      declare(session, ['app/new.ts']);

      expect(session.manifestBaseline).toBeUndefined();
      await expect(gatePass(session, 'gate-1')).rejects.toThrow(
        /cannot be checked: app\/new\.ts/
      );
      expect(
        readFileSync(path.join(context.auditFolder, 'gate-1.log'), 'utf8')
      ).toContain('===== release-manifest exit 3');
    });

    test('with no report when the round opened or at the gate, a fix that adds a file the release excludes passes', async () => {
      const {context, session} = setup();

      write(context.root, '.gaia/release-exclude', 'notes/new.md\n');
      git(context.root, 'commit', '-q', '-am', 'exclude');
      write(context.root, '.gaia/cli/gaia-maintainer', 'process.exit(3);\n');
      session.manifestBaseline = await readManifestBaseline(context);
      write(context.root, 'notes/new.md', '# note\n');
      declare(session, ['notes/new.md']);

      const gate = await gatePass(session, 'gate-1');

      expect(gate.isPassing).toBe(true);
      expect(gate.log).toContain('as it did when the round opened');
    });

    test('with no report when the round opened or at the gate, a fix that excludes its own new file is abandoned', async () => {
      const {context, session} = setup();

      write(context.root, '.gaia/cli/gaia-maintainer', 'process.exit(3);\n');
      session.manifestBaseline = await readManifestBaseline(context);
      write(context.root, '.gaia/release-exclude', 'notes/new.md\n');
      write(context.root, 'notes/new.md', '# note\n');
      declare(session, ['.gaia/release-exclude', 'notes/new.md']);

      await expect(gatePass(session, 'gate-1')).rejects.toThrow(
        /cannot be checked: notes\/new\.md, \.gaia\/release-exclude/
      );
    });

    test('with no report when the round opened or at the gate, a fix that declares the exclude list without changing it passes', async () => {
      const {context, session} = setup();

      write(context.root, '.gaia/release-exclude', 'notes/new.md\n');
      git(context.root, 'commit', '-q', '-am', 'exclude');
      write(context.root, '.gaia/cli/gaia-maintainer', 'process.exit(3);\n');
      session.manifestBaseline = await readManifestBaseline(context);
      write(context.root, 'notes/new.md', '# note\n');
      declare(session, ['.gaia/release-exclude', 'notes/new.md']);

      await expect(gatePass(session, 'gate-1')).resolves.toMatchObject({
        isPassing: true,
      });
    });

    test('with no report when the round opened or at the gate, a fix that adds a file the manifest would list in a folder it lists nothing from is abandoned', async () => {
      const {context, session} = setup();

      write(context.root, '.gaia/cli/gaia-maintainer', 'process.exit(3);\n');
      session.manifestBaseline = await readManifestBaseline(context);
      write(context.root, 'notes/new.md', '# note\n');
      declare(session, ['notes/new.md']);

      await expect(gatePass(session, 'gate-1')).rejects.toThrow(
        /cannot be checked: notes\/new\.md/
      );
    });

    test('the logged repair runs in a root and run folder whose paths hold a space and a quote', async () => {
      const {context, session} = setup({
        folderName: "fix 1's",
        rootName: "my repo's",
      });

      session.manifestBaseline = await readManifestBaseline(context);
      write(context.root, 'app/new.ts', 'export {};\n');
      declare(session, ['app/new.ts']);

      const first = await gatePass(session, 'gate-1');

      expect(first.isPassing).toBe(false);

      repair(context.root, first.log, 'app/new.ts');
      declare(session, ['app/new.ts', MANIFEST]);

      await expect(gatePass(session, 'gate-2')).resolves.toMatchObject({
        isPassing: true,
      });
    });

    test('an index copy that cannot be staged abandons the fix', () => {
      const {session} = setup();

      declare(session, ['app/never-made.ts']);

      expect(() => releaseManifestStep(session)).toThrow(FixAbandoned);
    });
  }
);
