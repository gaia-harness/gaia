/** What a round remembers of an undo when the fix verifier refuses the repair that made it. */
import {afterEach, beforeEach, expect, test} from 'vitest';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {ProcessResult} from '../../util/run-process.js';
import {PROSE_SOURCE} from '../state.js';
import {ok} from './fake-effects.js';
import {committedFiles, fixRound} from './fix-round-repo.js';
import {
  BREAKS,
  BROKEN,
  broken,
  edits,
  FIXED,
  fixedEntry,
  git,
  KEPT,
  ORIGINAL,
  REAL_CLI_TIMEOUT_MILLISECONDS,
  undoneEntry,
  write,
} from './fix-undo-world.js';
import {finding} from './fix-world.js';

let scratch = '';

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'fix-undo-'));
});

afterEach(() => {
  rmSync(scratch, {force: true, recursive: true});
});

const OTHER = 'app/d.ts';

const failsOnBreaks = (root: string): ProcessResult =>
  git(root, 'diff', 'HEAD', '--', KEPT).includes('breaks') ?
    {exitCode: 1, stderr: 'a check\n', stdout: ''}
  : ok();

test(
  'a refused repair that undid a fix reruns the round without that fix',
  {timeout: REAL_CLI_TIMEOUT_MILLISECONDS},
  async () => {
    const other = broken();
    const minor = finding({
      file: OTHER,
      id: 'prose-check#1',
      severity: 'Minor',
      source: PROSE_SOURCE,
    });
    const second = fixedEntry('review#2', BROKEN);
    const small = fixedEntry('prose-check#1', OTHER);
    const isUndone = (root: string): boolean =>
      git(root, 'diff', 'HEAD', '--', KEPT) === '' &&
      git(root, 'diff', 'HEAD', '--', BROKEN).includes('breaks');
    const {before, outcome, root, state, target} = await fixRound(
      scratch,
      KEPT,
      {
        harness: failsOnBreaks,
        others: [other, minor],
        steps: (repositoryRoot) => {
          write(repositoryRoot, OTHER, ORIGINAL);
          git(repositoryRoot, 'add', OTHER);
          git(repositoryRoot, 'commit', '-qm', 'other');

          const refused = edits(repositoryRoot, {
            entries: [undoneEntry('review#1'), second, small],
            files: {[BROKEN]: BREAKS, [KEPT]: ORIGINAL, [OTHER]: FIXED},
          });

          return [
            edits(repositoryRoot, {
              entries: [fixedEntry('review#1', KEPT), second, small],
              files: {[BROKEN]: FIXED, [KEPT]: BREAKS, [OTHER]: FIXED},
            }),
            refused,
            refused,
            edits(repositoryRoot, {
              entries: [second, small],
              files: {[BROKEN]: FIXED, [OTHER]: FIXED},
            }),
          ];
        },
        verifierErrors: (repositoryRoot) =>
          isUndone(repositoryRoot) ?
            [{detail: 'stray.ts', kind: 'undeclared-path'}]
          : [],
      }
    );

    expect(outcome.isCommitted).toBe(true);
    expect(state.fixes).toHaveLength(2);
    expect(committedFiles(root, before)).toEqual([BROKEN, OTHER]);
    expect(target.notes).toContain('cannot_fix: gate: it breaks a check');
    expect(other.outcome).toBe('fixed');
    expect(minor.outcome).toBe('fixed');
  }
);
