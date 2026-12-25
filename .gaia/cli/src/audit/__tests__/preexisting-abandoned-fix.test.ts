/** A fix past its scope budget: what a proven pre-existing security finding changes, and what never stays in the tree. */
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {sandboxRunner} from '../check-sandbox.js';
import {FixAbandoned} from '../fix-abandoned.js';
import {fixRound as runRound} from '../run-repair.js';
import type {Finding} from '../state.js';
import {treeWorld} from './fix-drop-world.js';
import {fixRound, writeResult} from './fix-round-repo.js';
import type {ScriptedCall} from './fix-world.js';
import {finding, flowContext} from './fix-world.js';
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
  (root: string, ids: readonly string[]): ScriptedCall =>
  ({prompt}) => {
    const changed = [FILE, OTHER, ADDED];

    for (const file of changed) write(root, file, 'export const a = 1;\n');
    writeResult(prompt, changed, {ids});

    return undefined;
  };

const writesCheck: ScriptedCall = () => ({
  structured: {
    edits: [{file: FILE, find: 'export {};', replace: 'export const b = 2;'}],
    method: 'reads the module',
    script: '# harmless',
  },
});

const securityRound = async (others: readonly Finding[] = []) =>
  fixRound(scratch, FILE, {
    others,
    steps: (root) => [
      overreaches(root, ['review#1', ...others.map(({id}) => id)]),
      writesCheck,
    ],
    target: {isSecurity: true},
  });

/** The check script's answers on a merge base that has the behavior. */
const provesOnBase = (): void => {
  vi.spyOn(sandboxRunner, 'run').mockImplementation(
    async (_context, {tree}) => {
      const file = path.join(tree, FILE);

      return (
          existsSync(file) && readFileSync(file, 'utf8').includes('export {}')
        ) ?
          'present'
        : 'absent';
    }
  );
};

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
      provesOnBase();

      const {before, outcome, target} = await securityRound();

      expect(target.outcome).toBe('recorded');
      expect(outcome).toMatchObject({after: before, isCommitted: false});
      expect(treeState()).toEqual({changes: '', commits: '1'});
    });

    test('the park names a finding that still parks, not the one recorded', async () => {
      provesOnBase();

      const other = finding({file: OTHER, id: 'review#2'});

      await expect(securityRound([other])).rejects.toMatchObject({
        message: 'a fix needs more than its scope budget: review#2',
        stopping: [other],
      });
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

test('a round that goes past a proven abandon still fixes its other findings', async () => {
  const context = flowContext(
    treeWorld().effects,
    async () => {
      throw new Error('no model call expected');
    },
    {isUnacceptedAuthored: () => true}
  );
  const proven = finding({isSecurity: true});
  const major = finding({id: 'review#2'});
  const minor = finding({id: 'review#3', severity: 'Minor'});
  const calls: string[][] = [];

  const runFix = async (
    _context: unknown,
    label: string,
    findings: readonly Finding[]
  ) => {
    const isFirst = calls.length === 0;

    calls.push([label, ...findings.map(({id}) => id)]);

    // What the settle of an over-budget fix leaves once the proof holds.
    if (isFirst) {
      proven.outcome = 'recorded';
      proven.preexisting = {} as NonNullable<Finding['preexisting']>;
    }

    return {
      ...(isFirst ? {abandoned: new FixAbandoned('over', 'over')} : {}),
      after: 'c',
      before: 'c',
      heldOut: [],
      isCommitted: false,
    };
  };

  await runRound(
    {context, heldOut: [], steps: {checkDirection: async () => {}, runFix}},
    'review',
    [proven, major, minor]
  );

  expect(calls).toEqual([
    ['review', 'review#1', 'review#2'],
    ['review-retry', 'review#2'],
    ['review-minors', 'review#3'],
  ]);
});
