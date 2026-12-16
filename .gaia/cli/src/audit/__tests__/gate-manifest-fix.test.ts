import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {execFileSync} from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {ProcessResult} from '../../util/run-process.js';
import type {Effects} from '../effects.js';
import {realEffects} from '../effects.js';
import {MANIFEST} from '../fix-companions.js';
import {runFix} from '../fix.js';
import {MANIFEST_STEP_NAME} from '../gate-manifest.js';
import type {FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import type {ScriptedCall} from './fix-world.js';
import {finding, scriptedCalls} from './fix-world.js';
import {
  git,
  makeRepository,
  PROCESS_TIMEOUT_MILLISECONDS,
  REAL_CLI_TIMEOUT_MILLISECONDS,
  repair,
  write,
} from './gate-manifest-repo.js';

// The checkout whose prompts the fixer is sent, as in a real run.
const MACHINERY = path.resolve(import.meta.dirname, '../../../../..');

let scratch = '';

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'gate-manifest-fix-'));
});

afterEach(() => {
  rmSync(scratch, {force: true, recursive: true});
});

const ok = (stdout = ''): ProcessResult => ({exitCode: 0, stderr: '', stdout});

const valueAfter = (argv: readonly string[], flag: string): string =>
  argv[argv.indexOf(flag) + 1] ?? '';

// The fix verifier: its baseline, and a verdict with no errors.
const answerVerifier = (argv: readonly string[]): ProcessResult => {
  const out = valueAfter(argv, '--out');

  if (out !== '') {
    writeFileSync(
      out,
      argv.includes('baseline') ? '{"schema":1}' : '{"errors":[]}'
    );
  }

  return ok();
};

/**
 * The real effects, but for what this test does not prove: the fix verifier,
 * every gate step but the release manifest's, the push, and the machinery's
 * protected-set and enforcement lookups. Git and the CLI bundle run for real.
 */
const partlyRealEffects: Effects = {
  ...realEffects,
  run: (command, args, options) => {
    if (command === 'bash' && args[2] === 'confirm-protected-path') {
      return {exitCode: 1, stderr: '', stdout: ''};
    }

    if (command === 'bash' && args[2] === 'enforcement-paths') return ok();

    return realEffects.run(command, args, options);
  },
  runAsync: async (command, args, options) => {
    const argv = [command, ...args];

    if (String(argv[1]).endsWith('audit-fix-verify.sh')) {
      return answerVerifier(argv);
    }

    if (command === 'git' && args.includes('push')) return ok();

    const isOtherGateStep =
      ['.gaia/cli/gaia', 'pnpm'].includes(command) ||
      (command === 'bash' && args[0] === '.gaia/tests/verify-harness.sh');

    return isOtherGateStep ? ok() : (
        realEffects.runAsync(command, args, options)
      );
  },
};

const resultFileOf = (prompt: string): string =>
  /Write your result as JSON with the Write tool to (\S+?):/.exec(
    prompt
  )?.[1] ??
  /then rewrite (\S+?)\./.exec(prompt)?.[1] ??
  '';

const writeResult = (prompt: string, changed: string[]): void => {
  writeFileSync(
    resultFileOf(prompt),
    JSON.stringify({
      changed_paths: changed,
      results: [
        {
          changed_paths: changed,
          disposition: 'fixed',
          finding_class: 'defect/review#1',
        },
      ],
      reverted_paths: [],
      schema: 1,
      security_behaviors: [],
    })
  );
};

/** One fix round on a finding on `file` in a fresh repository, its fixer calls scripted by `steps`. */
const fixRound = async (
  file: string,
  steps: (root: string) => ScriptedCall[]
) => {
  const root = makeRepository(scratch);
  const auditFolder = path.join(scratch, 'audit');
  const temporaryRoot = path.join(scratch, 'tmp');

  mkdirSync(auditFolder, {recursive: true});
  mkdirSync(temporaryRoot, {recursive: true});

  const before = git(root, 'rev-parse', 'HEAD').trim();
  const context: FlowContext = {
    auditFolder,
    base: before,
    briefFile: path.join(auditFolder, 'brief.md'),
    call: scriptedCalls(steps(root)).call,
    effects: partlyRealEffects,
    hasRequirements: true,
    isMaintainerRepo: true,
    isUnattendedAutonomy: false,
    machineryRoot: MACHINERY,
    mainRoot: root,
    pr: 7,
    preAuditHead: before,
    root,
    runFolder: path.join(scratch, 'run'),
    state: {...emptyAuditState(), isPreAuditCiSettled: true},
    temporaryRoot,
  };
  const target = finding({file, line: 1});
  const outcome = await runFix(context, 'round-1', [target]);

  // The fix tier's first pass, which the repair answered.
  const firstGateLog = readFileSync(
    path.join(auditFolder, 'gate-fix-1-1.log'),
    'utf8'
  );

  return {before, firstGateLog, outcome, root, target};
};

const committedFiles = (root: string, before: string): string[] =>
  git(root, 'diff', '--name-only', `${before}..HEAD`).trim().split('\n');

const manifestCheck = (root: string): string =>
  execFileSync(
    'node',
    ['.gaia/cli/gaia-maintainer', 'release', 'manifest', '--check'],
    {cwd: root, encoding: 'utf8', timeout: PROCESS_TIMEOUT_MILLISECONDS}
  );

describe(
  'a fix through runFix, with the real CLI and git',
  {timeout: REAL_CLI_TIMEOUT_MILLISECONDS},
  () => {
    test('a fix that adds a shipped file is repaired at the gate and commits within its budget', async () => {
      const {before, firstGateLog, outcome, root, target} = await fixRound(
        'app/new.ts',
        (repositoryRoot) => [
          (spec) => {
            write(repositoryRoot, 'app/new.ts', 'export {};\n');
            writeResult(spec.prompt, ['app/new.ts']);

            return undefined;
          },
          (spec) => {
            const log = /The log is (\S+?);/.exec(spec.prompt)?.[1] ?? '';

            repair(repositoryRoot, readFileSync(log, 'utf8'), 'app/new.ts');
            writeResult(spec.prompt, ['app/new.ts', MANIFEST]);

            return undefined;
          },
        ]
      );

      expect(outcome.abandoned).toBeUndefined();
      expect(outcome.isCommitted).toBe(true);
      expect(target.outcome).toBe('fixed');
      expect(firstGateLog).toMatch(
        new RegExp(
          String.raw`===== ${MANIFEST_STEP_NAME} exit 1\ndrift the fix made:\n.*app/new\.ts`
        )
      );
      expect(
        committedFiles(root, before).toSorted((a, b) => a.localeCompare(b))
      ).toEqual([MANIFEST, 'app/new.ts']);
      expect(manifestCheck(root)).toContain('clean');
    });

    test('a fix that deletes a shipped file is repaired at the gate and commits within its budget', async () => {
      const {before, firstGateLog, outcome, root, target} = await fixRound(
        'app/b.ts',
        (repositoryRoot) => [
          (spec) => {
            rmSync(path.join(repositoryRoot, 'app/b.ts'));
            writeResult(spec.prompt, ['app/b.ts']);

            return undefined;
          },
          (spec) => {
            const log = /The log is (\S+?);/.exec(spec.prompt)?.[1] ?? '';

            repair(repositoryRoot, readFileSync(log, 'utf8'), undefined);
            writeResult(spec.prompt, ['app/b.ts', MANIFEST]);

            return undefined;
          },
        ]
      );

      expect(outcome.abandoned).toBeUndefined();
      expect(outcome.isCommitted).toBe(true);
      expect(target.outcome).toBe('fixed');
      expect(firstGateLog).toMatch(
        new RegExp(
          String.raw`===== ${MANIFEST_STEP_NAME} exit 1\ndrift the fix made:\n.*app/b\.ts`
        )
      );
      expect(
        committedFiles(root, before).toSorted((a, b) => a.localeCompare(b))
      ).toEqual([MANIFEST, 'app/b.ts']);
      expect(manifestCheck(root)).toContain('clean');
    });
  }
);
