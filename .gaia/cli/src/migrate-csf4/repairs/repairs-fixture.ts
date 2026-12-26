import ts from 'typescript';
/**
 * Test support for the repair suites: the repository root, the committed
 * migration fixtures, a file from the checkout, and the story repair run.
 */
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {resolveRepoRootFromImportMeta} from '../../util/repo-root-fixture.js';
import {capturePreCodemodFacts, repairStoryFile} from './index.js';

export const repoRoot = resolveRepoRootFromImportMeta(import.meta.url);

/** A file under `.gaia/cli/test-fixtures/migrate-csf4/`. */
export const readMigrationFixture = (name: string): string =>
  readFileSync(
    path.join(repoRoot, '.gaia/cli/test-fixtures/migrate-csf4', name),
    'utf8'
  );

/** A file of the checkout, by repo-relative path. */
export const readCheckoutFile = (relativePath: string): string =>
  readFileSync(path.join(repoRoot, relativePath), 'utf8');

/** The story file path the repair runs report. */
export const FILE = 'apps/web/app/components/x/tests/index.stories.tsx';

/** The repair of `codemodOutput`, with the facts read from `original`. */
export const repair = (codemodOutput: string, original: string) =>
  repairStoryFile(
    ts,
    codemodOutput,
    original,
    capturePreCodemodFacts(ts, original, FILE),
    FILE
  );
