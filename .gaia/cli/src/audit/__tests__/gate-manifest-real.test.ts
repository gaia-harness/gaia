import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {execFileSync} from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {realEffects} from '../effects.js';
import {FixAbandoned} from '../fix-abandoned.js';
import {isCompanion, MANIFEST} from '../fix-companions.js';
import type {FixSession} from '../fix-session.js';
import {readManifestBaseline, releaseManifestStep} from '../gate-manifest.js';
import {runSteps} from '../gate.js';
import type {FlowContext} from '../state.js';
import {fakeEffects} from './fake-effects.js';
import {flowContext, scriptedCalls} from './fix-world.js';

// The committed CLI bundle, so the step and the repair run the real
// `release manifest` against a real index.
const BUNDLE = path.resolve(import.meta.dirname, '../../../gaia-maintainer');
const MANIFEST_HOOK = path.resolve(
  import.meta.dirname,
  '../../../../../.claude/hooks/block-manifest-write.sh'
);

let scratch = '';

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'gate-manifest-real-'));
});

afterEach(() => {
  rmSync(scratch, {force: true, recursive: true});
});

const git = (root: string, ...args: string[]): string =>
  execFileSync('git', ['-C', root, ...args], {encoding: 'utf8'});

const write = (root: string, file: string, text: string): void => {
  mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
  writeFileSync(path.join(root, file), text);
};

/** A committed maintainer tree whose manifest answers every file. */
const setup = (): {context: FlowContext; session: FixSession} => {
  const root = path.join(scratch, 'repo');
  const auditFolder = path.join(scratch, 'audit');
  const folder = path.join(auditFolder, 'fix-1');

  mkdirSync(folder, {recursive: true});
  git(scratch, 'init', '-q', '-b', 'main', root);
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'commit.gpgsign', 'false');
  write(root, '.gaia/release-exclude', '# none\n');
  write(root, '.gaia/VERSION', '1.0.0\n');
  write(root, 'app/a.ts', 'export {};\n');
  write(root, 'app/b.ts', 'export {};\n');
  mkdirSync(path.join(root, '.gaia/cli'), {recursive: true});
  copyFileSync(BUNDLE, path.join(root, '.gaia/cli/gaia-maintainer'));
  appendFileSync(path.join(root, '.git/info/exclude'), '.gaia/cli/\n');
  // The manifest lists what git tracks, so the files are staged first.
  git(root, 'add', '-A');
  execFileSync(
    'node',
    ['.gaia/cli/gaia-maintainer', 'release', 'manifest', '--allow-undecided'],
    {cwd: root, stdio: 'ignore'}
  );
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init');

  const context = flowContext(fakeEffects(), scriptedCalls([]).call, {
    auditFolder,
    effects: realEffects,
    isMaintainerRepo: true,
    root,
  });
  const session = {
    context,
    folder,
    resultFile: path.join(folder, 'fixer-result.json'),
    securityPaths: [],
  } as unknown as FixSession;

  return {context, session};
};

/** The fixer's result, declaring `paths` as its changes. */
const declare = (session: FixSession, paths: string[]): void => {
  writeFileSync(
    session.resultFile,
    JSON.stringify({changed_paths: paths, results: []})
  );
};

const gatePass = async (
  session: FixSession,
  label: string
): Promise<{isPassing: boolean; log: string}> => {
  const logFile = path.join(session.context.auditFolder, `${label}.log`);
  const result = await runSteps(session.context, {
    label,
    logFile,
    steps: [releaseManifestStep(session)],
    tier: 'fix',
  });

  return {isPassing: result.isPassing, log: readFileSync(logFile, 'utf8')};
};

// The fixer's gate repair: the command the log names, as the fixer runs it.
const repair = (
  context: FlowContext,
  log: string,
  shipped: string | undefined
): void => {
  const command = log
    .split('\n')
    .find((line) => line.trim().startsWith('GIT_INDEX_FILE='))
    ?.trim()
    .replace(
      / --ship <path>$/,
      shipped === undefined ? '' : ` --ship ${shipped}`
    );

  expect(command).toBeDefined();
  execFileSync('bash', ['-c', command ?? ''], {
    cwd: context.root,
    stdio: 'ignore',
  });
};

const commitAndCheck = (context: FlowContext, paths: string[]): string => {
  git(context.root, 'add', '-A', '--', ...paths);
  git(context.root, 'commit', '-q', '-m', 'fix');

  return execFileSync(
    'node',
    ['.gaia/cli/gaia-maintainer', 'release', 'manifest', '--check'],
    {cwd: context.root, encoding: 'utf8'}
  );
};

describe('the fix gate release manifest step, on the real CLI', () => {
  test('a fix that adds a shipped file fails, is repaired with the logged command, and commits clean', async () => {
    const {context, session} = setup();

    session.manifestBaseline = await readManifestBaseline(context);
    write(context.root, 'app/new.ts', 'export {};\n');
    declare(session, ['app/new.ts']);

    const first = await gatePass(session, 'gate-1');

    expect(first.isPassing).toBe(false);
    expect(first.log).toContain('drift the fix made');
    expect(first.log).toContain('app/new.ts');

    repair(context, first.log, 'app/new.ts');
    declare(session, ['app/new.ts', MANIFEST]);

    await expect(gatePass(session, 'gate-2')).resolves.toMatchObject({
      isPassing: true,
    });
    expect(isCompanion(context, MANIFEST)).toBe(true);
    expect(commitAndCheck(context, ['app/new.ts', MANIFEST])).toContain(
      'clean'
    );
  });

  test('a fix that deletes a shipped file drops its entry and commits clean', async () => {
    const {context, session} = setup();

    session.manifestBaseline = await readManifestBaseline(context);
    rmSync(path.join(context.root, 'app/b.ts'));
    declare(session, ['app/b.ts']);

    const first = await gatePass(session, 'gate-1');

    expect(first.isPassing).toBe(false);
    expect(first.log).toContain('app/b.ts');

    repair(context, first.log, undefined);
    declare(session, ['app/b.ts', MANIFEST]);

    await expect(gatePass(session, 'gate-2')).resolves.toMatchObject({
      isPassing: true,
    });
    expect(isCompanion(context, MANIFEST)).toBe(true);
    expect(commitAndCheck(context, ['app/b.ts', MANIFEST])).toContain('clean');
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

  test('on a manifest that already drifted, the repair copies only the entry the fix needs', async () => {
    const {context, session} = setup();

    write(context.root, 'app/old.ts', 'export {};\n');
    git(context.root, 'add', '-A');
    git(context.root, 'commit', '-q', '-m', 'unanswered');
    session.manifestBaseline = await readManifestBaseline(context);
    write(context.root, 'app/new.ts', 'export {};\n');
    rmSync(path.join(context.root, 'app/b.ts'));
    declare(session, ['app/new.ts', 'app/b.ts']);

    const first = await gatePass(session, 'gate-1');

    expect(first.isPassing).toBe(false);

    const commandStarting = (start: string): string | undefined =>
      first.log
        .split('\n')
        .find((line) => line.trim().startsWith(start))
        ?.trim();
    const command = commandStarting('GIT_INDEX_FILE=');

    expect(command).toMatch(/--stdout$/);

    // The fixer's repair, run as logged, past the hook that guards the file.
    const merge = (commandStarting('GAIA_MANIFEST_WRITE=') ?? '').replace(
      /<path>\.\.\.$/,
      'app/new.ts app/b.ts'
    );
    const hookOutput = execFileSync('bash', [MANIFEST_HOOK], {
      encoding: 'utf8',
      input: JSON.stringify({tool_input: {command: merge}, tool_name: 'Bash'}),
    });

    expect(hookOutput).toBe('');

    execFileSync('bash', ['-c', merge], {cwd: context.root});
    declare(session, ['app/new.ts', 'app/b.ts', MANIFEST]);

    await expect(gatePass(session, 'gate-2')).resolves.toMatchObject({
      isPassing: true,
    });
    expect(isCompanion(context, MANIFEST)).toBe(true);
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

  test('a check that printed no report when the round opened either passes the fix', async () => {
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

  test('an index copy that cannot be staged abandons the fix', () => {
    const {session} = setup();

    declare(session, ['app/never-made.ts']);

    expect(() => releaseManifestStep(session)).toThrow(FixAbandoned);
  });
});
