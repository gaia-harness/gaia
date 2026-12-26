import ts from 'typescript';
/**
 * Test support for the repair suites: the repository root, the committed
 * migration fixtures, a file from the checkout, and the story repair runs.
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

/** A one-story file built by `factory`, called as `call`, repaired. */
export const repairCall = (factory: string, call: string): string => {
  const original = `import type {Meta, StoryObj} from '@storybook/react-vite';
import Badge from '..';

const meta = {component: Badge} satisfies Meta<typeof Badge>;

export default meta;

type Story = StoryObj<typeof meta>;

const badgeStory = ${factory};

export const Info: Story = ${call};
`;

  return repair(original, original).source;
};

/** A factory whose second parameter defaults to its first, called with `call`. */
export const repairDefaulted = (call: string): string =>
  repairCall(
    '(label: string, title = label): Story => ({args: {title}})',
    call
  );
