import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {realEffects} from '../effects.js';
import {runFixGate} from '../gate.js';
import type {FlowContext} from '../state.js';
import {fakeEffects} from './fake-effects.js';
import {flowContext, scriptedCalls} from './fix-world.js';
import {
  git,
  REAL_CLI_TIMEOUT_MILLISECONDS,
  write,
} from './gate-manifest-repo.js';

let scratch = '';

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'gate-new-files-'));
});

afterEach(() => {
  rmSync(scratch, {force: true, recursive: true});
});

// A committed tree whose value-sets step, the fix tier's only step for a
// non-code change, records the paths git lists as tracked when it runs.
const setup = (): FlowContext => {
  const root = path.join(scratch, 'repo');

  git(scratch, 'init', '-q', '-b', 'main', root);
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'commit.gpgsign', 'false');
  write(root, '.git/info/exclude', '.gaia/cli/\nseen.txt\n');
  write(root, '.gaia/cli/gaia', '#!/bin/sh\ngit ls-files > seen.txt\n');
  chmodSync(path.join(root, '.gaia/cli/gaia'), 0o755);
  write(root, 'notes.txt', 'one\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init');
  mkdirSync(path.join(scratch, 'audit'));

  return flowContext(fakeEffects(), scriptedCalls([]).call, {
    auditFolder: path.join(scratch, 'audit'),
    effects: realEffects,
    root,
  });
};

const noManifestStep = (): never => {
  throw new Error('no manifest step outside the maintainer repository');
};

describe(
  'the fix tier and a file the fix added',
  {timeout: REAL_CLI_TIMEOUT_MILLISECONDS},
  () => {
    test('lists the new file as tracked while its checks run, and leaves it untracked after', async () => {
      const context = setup();

      write(context.root, 'added notes.txt', 'two\n');

      const gate = await runFixGate(context, 'fix-1-1', {
        manifestStep: noManifestStep,
        newFiles: ['added notes.txt'],
      });

      expect(gate.isPassing).toBe(true);
      expect(
        readFileSync(path.join(context.root, 'seen.txt'), 'utf8')
      ).toContain('added notes.txt');
      expect(
        git(context.root, 'ls-files', '--others', '--exclude-standard')
      ).toBe('added notes.txt\n');
      expect(git(context.root, 'diff', '--cached', '--name-only')).toBe('');
    });

    test('leaves an untracked file the fix did not declare unmarked', async () => {
      const context = setup();

      write(context.root, 'stray.txt', 'scratch\n');

      await runFixGate(context, 'fix-1-1', {
        manifestStep: noManifestStep,
        newFiles: ['declared.txt'],
      });

      expect(
        readFileSync(path.join(context.root, 'seen.txt'), 'utf8')
      ).not.toContain('stray.txt');
    });
  }
);
