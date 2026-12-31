/**
 * Exercises the worthiness-audit ledger writer
 * (`.gaia/scripts/audit-ledger/append-worthiness.mjs`), which appends one
 * JSON Lines record per judged test to the append-only worthiness ledger.
 * Its identity field (`signal`) is the SAME sha256-of-normalized-test-call
 * the test-signals helper computes via
 * `.gaia/scripts/test-signals/extract-test-signals.mjs`; the writer reuses
 * that helper so the two signals byte-match and the merge presence gate's
 * recompute lines up. A non-keep verdict carries a machine-checkable
 * `artifact`.
 *
 * The writer ships to adopters (manifest `owned`, run by shipped hooks); this
 * test is maintainer-only because `.gaia/cli/src` is release-excluded.
 *
 * The writer resolves its sibling signal helper, which resolves `typescript`
 * from `node_modules`; this `.gaia/cli` workspace carries its own
 * `typescript` devDependency, so the test runner can exec it.
 */
import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {resolveRepoRootFromImportMeta} from '../util/repo-root-fixture.js';

const REPO_ROOT = resolveRepoRootFromImportMeta(import.meta.url);
const WRITER = path.join(
  REPO_ROOT,
  '.gaia/scripts/audit-ledger/append-worthiness.mjs'
);
const SIGNAL_HELPER = path.join(
  REPO_ROOT,
  '.gaia/scripts/test-signals/extract-test-signals.mjs'
);

// The helper (and the signal helper the writer spawns) resolves `typescript`
// by walking up from its own location to the repo-root node_modules. The CLI
// Tests CI job installs deps only in `.gaia/cli`, so typescript lives there,
// not at the (uninstalled) repo root. Expose `.gaia/cli/node_modules` via
// NODE_PATH so the exec'd scripts resolve typescript whether or not the repo
// root is installed. The writer inherits this env when it spawns the signal
// helper, so the path propagates transitively.
const CLI_NODE_MODULES = path.join(REPO_ROOT, '.gaia/cli/node_modules');

type LedgerLine = {
  artifact?: string;
  auditedAt: string;
  file: string;
  fullName: string;
  schema: number;
  signal: string;
  verdict: 'delete' | 'fix' | 'keep' | 'unjudged';
};

// A small test file whose single test has a known fullName.
const TEST_FILE_REL = 'apps/web/app/components/PriceTag/tests/index.test.tsx';
const TEST_SOURCE = [
  "import {test, expect} from 'vitest';",
  "test('renders formatted price', () => {",
  '  expect(1 + 1).toBe(2);',
  '});',
  '',
].join('\n');

let workDir: string;
let ledgerPath: string;
let testFileAbs: string;

// Recompute the test-signals signal for the fixture's single test, so the
// assertion checks byte-equality against the canonical primitive.
const testSignalFor = (fullName: string): string => {
  const out = execFileSync('node', [SIGNAL_HELPER, TEST_FILE_REL, '--stdin'], {
    cwd: workDir,
    encoding: 'utf8',
    env: {...process.env, NODE_PATH: CLI_NODE_MODULES},
    input: TEST_SOURCE,
  });
  const line = out
    .trim()
    .split('\n')
    .map((rawLine) => JSON.parse(rawLine) as {fullName: string; signal: string})
    .find((entry) => entry.fullName === fullName);

  if (!line) throw new Error(`no signal for ${fullName}`);

  return line.signal;
};

const runWriter = (args: string[]): void => {
  execFileSync('node', [WRITER, ...args], {
    cwd: workDir,
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_PATH: CLI_NODE_MODULES,
      WORTHINESS_LEDGER_PATH: ledgerPath,
    },
  });
};

const readLedger = (): LedgerLine[] =>
  readFileSync(ledgerPath, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((rawLine) => JSON.parse(rawLine) as LedgerLine);

beforeEach(() => {
  // Each test gets a private working tree so the writer's on-disk read of the
  // fixture file and its ledger append never touch the real repo ledger.
  workDir = mkdtempSync(path.join(tmpdir(), 'worthiness-ledger-'));
  const fileDir = path.join(workDir, path.dirname(TEST_FILE_REL));
  testFileAbs = path.join(workDir, TEST_FILE_REL);
  execFileSync('mkdir', ['-p', fileDir]);
  writeFileSync(testFileAbs, TEST_SOURCE, 'utf8');
  ledgerPath = path.join(workDir, 'worthiness.jsonl');
});

afterEach(() => {
  rmSync(workDir, {force: true, recursive: true});
});

describe('append-worthiness', () => {
  test('appends a keep line whose signal byte-matches the test-signals signal', () => {
    runWriter([TEST_FILE_REL, 'renders formatted price', 'keep']);

    const lines = readLedger();
    expect(lines).toHaveLength(1);

    const [line] = lines;
    expect(line).toMatchObject({
      auditedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      file: TEST_FILE_REL,
      fullName: 'renders formatted price',
      schema: 1,
      signal: testSignalFor('renders formatted price'),
      verdict: 'keep',
    });
  });

  test('carries the machine-checkable artifact for a non-keep verdict', () => {
    runWriter([
      TEST_FILE_REL,
      'renders formatted price',
      'delete',
      'redundant-with: PriceTag › renders formatted price',
    ]);

    const [line] = readLedger();
    expect(line).toMatchObject({
      artifact: 'redundant-with: PriceTag › renders formatted price',
      verdict: 'delete',
    });
  });

  test('appends rather than truncates across runs', () => {
    runWriter([TEST_FILE_REL, 'renders formatted price', 'keep']);
    runWriter([
      TEST_FILE_REL,
      'renders formatted price',
      'fix',
      'no-interaction-assertions',
    ]);

    const lines = readLedger();
    expect(lines).toHaveLength(2);
    expect(lines.map((ledgerLine) => ledgerLine.verdict)).toEqual([
      'keep',
      'fix',
    ]);
  });

  test.each(
    [
      {
        args: [TEST_FILE_REL, 'renders formatted price', 'maybe'],
        error: /verdict/i,
        name: 'rejects an unknown verdict',
      },
      {
        args: [TEST_FILE_REL, 'renders formatted price', 'delete'],
        error: /artifact/i,
        name: 'rejects a non-keep verdict with no artifact',
      },
      {
        args: [TEST_FILE_REL, 'renders formatted price', 'unjudged'],
        error: /artifact/i,
        name: 'rejects an unjudged test with no reason',
      },
      {
        args: [TEST_FILE_REL, 'no such test', 'keep'],
        error: /no such test/i,
        name: 'fails when the named test is not found in the file',
      },
    ].map((row) => [row.name, row] as const)
  )('%s', (_name, row) => {
    expect(() => runWriter(row.args)).toThrow(row.error);
  });
});
