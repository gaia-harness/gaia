/** A fix past its scope budget: what a proven pre-existing security finding changes, and what never stays in the tree. */
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {sandboxRunner} from '../check-sandbox.js';
import {fixRound, writeResult} from './fix-round-repo.js';
import type {ScriptedCall} from './fix-world.js';
import {
  git,
  REAL_CLI_TIMEOUT_MILLISECONDS,
  write,
} from './gate-manifest-repo.js';

const FILE = 'app/a.ts';
const OTHER = 'app/b.ts';
const ADDED = 'app/new.ts';

let scratch = '';

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'preexisting-abandoned-'));
  vi.spyOn(sandboxRunner, 'isWorking').mockResolvedValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(scratch, {force: true, recursive: true});
});

/** A fix of `FILE` that also edits a file the finding does not name and adds one. */
const overreaches =
  (root: string): ScriptedCall =>
  ({prompt}) => {
    const changed = [FILE, OTHER, ADDED];

    for (const file of changed) write(root, file, 'export const a = 1;\n');
    writeResult(prompt, changed);

    return undefined;
  };

const writesCheck: ScriptedCall = () => ({
  structured: {
    edits: [{file: FILE, find: 'export {};', replace: 'export const b = 2;'}],
    method: 'reads the module',
    script: '# harmless',
  },
});

const securityRound = async () =>
  fixRound(scratch, FILE, {
    steps: (root) => [overreaches(root), writesCheck],
    target: {isSecurity: true},
  });

/** The repository's commits, and the paths that differ from its last one. */
const treeState = (): {changes: string; commits: string} => {
  const root = path.join(scratch, 'repo');

  return {
    // The proof is written to the main checkout, which is this one here.
    changes: git(root, 'status', '--porcelain', '--', '.', ':!.gaia/local'),
    commits: git(root, 'rev-list', '--count', 'HEAD').trim(),
  };
};

describe(
  'a security fix past its scope budget',
  {timeout: REAL_CLI_TIMEOUT_MILLISECONDS},
  () => {
    test('a behavior the merge base has is recorded, and the run goes on with none of the fix', async () => {
      vi.spyOn(sandboxRunner, 'run').mockImplementation(
        async (_context, {tree}) => {
          const file = path.join(tree, FILE);

          return (
              existsSync(file) &&
                readFileSync(file, 'utf8').includes('export {}')
            ) ?
              'present'
            : 'absent';
        }
      );

      const {before, outcome, target} = await securityRound();

      expect(target.outcome).toBe('recorded');
      expect(outcome).toMatchObject({after: before, isCommitted: false});
      expect(treeState()).toEqual({changes: '', commits: '1'});
    });

    test('a behavior not proven to be there parks as before', async () => {
      vi.spyOn(sandboxRunner, 'run').mockResolvedValue('unclear');

      await expect(securityRound()).rejects.toMatchObject({
        stopping: [{outcome: 'scope-exceeded'}],
        verdict: 'parked',
      });
      expect(treeState()).toEqual({changes: '', commits: '1'});
    });
  }
);
