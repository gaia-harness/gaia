import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {isCompanion, MANIFEST} from '../fix-companions.js';
import type {FixSession} from '../fix-session.js';
import {readManifestBaseline} from '../gate-manifest.js';
import type {FlowContext} from '../state.js';
import {
  declare,
  gatePass,
  git,
  loggedCommand,
  PROCESS_TIMEOUT_MILLISECONDS,
  REAL_CLI_TIMEOUT_MILLISECONDS,
  setup,
  write,
} from './gate-manifest-repo.js';

const MANIFEST_HOOK = path.resolve(
  import.meta.dirname,
  '../../../../../.claude/hooks/block-manifest-write.sh'
);

let scratch = '';

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'gate-manifest-merge-'));
});

afterEach(() => {
  rmSync(scratch, {force: true, recursive: true});
});

/**
 * A round that opens on a manifest already missing an answer, so the gate
 * names the merge repair: the fix adds app/new.ts, and deletes app/b.ts when
 * `paths` lists it. Returns the merge command with its `<path>...` left
 * for the caller.
 */
const openDrifted = async (
  paths: string[]
): Promise<{context: FlowContext; merge: string; session: FixSession}> => {
  const {context, session} = setup(scratch);

  write(context.root, 'app/old.ts', 'export {};\n');
  git(context.root, 'add', '-A');
  git(context.root, 'commit', '-q', '-m', 'unanswered');
  session.manifestBaseline = await readManifestBaseline(context);
  write(context.root, 'app/new.ts', 'export {};\n');

  if (paths.includes('app/b.ts')) rmSync(path.join(context.root, 'app/b.ts'));

  declare(session, paths);

  const first = await gatePass(session, 'gate-1');

  expect(first.isPassing).toBe(false);
  expect(loggedCommand(first.log, 'GIT_INDEX_FILE=')).toMatch(/--stdout$/);

  return {
    context,
    merge: loggedCommand(first.log, 'GAIA_MANIFEST_WRITE=') ?? '',
    session,
  };
};

const runMerge = (context: FlowContext, merge: string, paths: string) =>
  spawnSync('bash', ['-c', merge.replace(/<path>\.\.\.$/, paths)], {
    cwd: context.root,
    encoding: 'utf8',
    timeout: PROCESS_TIMEOUT_MILLISECONDS,
  });

describe(
  'the merge repair on a manifest that already drifted, on the real CLI',
  {timeout: REAL_CLI_TIMEOUT_MILLISECONDS},
  () => {
    test('copies only the entries the fix needs, past the hook that guards the file', async () => {
      const {context, merge, session} = await openDrifted([
        'app/new.ts',
        'app/b.ts',
      ]);

      const hookOutput = execFileSync('bash', [MANIFEST_HOOK], {
        encoding: 'utf8',
        input: JSON.stringify({
          tool_input: {command: merge.replace(/<path>\.\.\.$/, 'x')},
          tool_name: 'Bash',
        }),
        timeout: PROCESS_TIMEOUT_MILLISECONDS,
      });

      expect(hookOutput).toBe('');
      expect(runMerge(context, merge, 'app/new.ts app/b.ts').status).toBe(0);
      declare(session, ['app/new.ts', 'app/b.ts', MANIFEST]);

      await expect(gatePass(session, 'gate-2')).resolves.toMatchObject({
        isPassing: true,
      });
      expect(isCompanion(context, MANIFEST)).toBe(true);
    });

    test('reads a ./ path and an absolute path under the root as the same entry', async () => {
      const {context, merge, session} = await openDrifted([
        'app/new.ts',
        'app/b.ts',
      ]);

      const merged = runMerge(
        context,
        merge,
        `./app/new.ts '${path.join(context.root, 'app/b.ts')}'`
      );

      expect(merged.status).toBe(0);
      declare(session, ['app/new.ts', 'app/b.ts', MANIFEST]);

      await expect(gatePass(session, 'gate-2')).resolves.toMatchObject({
        isPassing: true,
      });
    });

    test('moves a named path into and out of each region as the expected manifest has it', async () => {
      const {context, merge} = await openDrifted(['app/new.ts', 'app/b.ts']);
      const file = path.join(context.root, MANIFEST);
      const committed = JSON.parse(readFileSync(file, 'utf8'));

      write(
        context.root,
        MANIFEST,
        JSON.stringify({
          ...committed,
          regions: [{id: 'kept', paths: ['app/a.ts', 'app/b.ts']}],
        })
      );
      // The shipped region registry is empty, so a stand-in CLI prints an
      // expected manifest that has regions.
      write(
        context.root,
        '.gaia/cli/gaia-maintainer',
        `process.stdout.write(${JSON.stringify(
          JSON.stringify({
            files: {'app/a.ts': 'owned', 'app/new.ts': 'owned'},
            regions: [
              {id: 'kept', paths: ['app/a.ts', 'app/new.ts']},
              {id: 'fresh', paths: ['app/new.ts']},
            ],
          })
        )});\n`
      );

      expect(runMerge(context, merge, 'app/new.ts app/b.ts').status).toBe(0);
      expect(JSON.parse(readFileSync(file, 'utf8')).regions).toStrictEqual([
        {id: 'kept', paths: ['app/a.ts', 'app/new.ts']},
        {id: 'fresh', paths: ['app/new.ts']},
      ]);
    });

    test('fails, writing nothing, on a path it cannot answer', async () => {
      const {context, merge} = await openDrifted(['app/new.ts']);
      const before = readFileSync(path.join(context.root, MANIFEST), 'utf8');

      const merged = runMerge(
        context,
        merge,
        'app/new.ts app/never-made.ts /elsewhere/app/new.ts'
      );

      expect(merged.status).not.toBe(0);
      expect(merged.stderr).toContain(
        'nor a shipped file it deletes: app/never-made.ts /elsewhere/app/new.ts'
      );
      expect(readFileSync(path.join(context.root, MANIFEST), 'utf8')).toBe(
        before
      );
    });

    test('fails on a file still on disk that the expected manifest lacks', async () => {
      const {context, merge} = await openDrifted(['app/new.ts']);

      // Tracked by the manifest and still on disk, but left out of the
      // index copy the expected manifest is built from.
      write(context.root, '.gaia/release-exclude', 'app/a.ts\n');

      const merged = runMerge(context, merge, 'app/a.ts');

      expect(merged.status).not.toBe(0);
      expect(merged.stderr).toContain(
        'nor a shipped file it deletes: app/a.ts'
      );
    });
  }
);
