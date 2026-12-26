import {execFileSync} from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {realEffects} from '../effects.js';
import type {FixSession} from '../fix-session.js';
import {releaseManifestStep} from '../gate-manifest.js';
import {runSteps} from '../gate-steps.js';
import type {FlowContext} from '../state.js';
import {fakeEffects} from './fake-effects.js';
import {flowContext, scriptedCalls} from './fix-world.js';

// The committed CLI bundle, so the step and the repair run the real
// `release manifest` against a real index.
const BUNDLE = path.resolve(import.meta.dirname, '../../../gaia-maintainer');

/**
 * Each real-CLI test spawns the bundle several times and git a few dozen
 * times; vitest's five-second default is too tight for that on a loaded
 * machine.
 */
export const REAL_CLI_TIMEOUT_MILLISECONDS = 60_000;

/**
 * The bound on each process these tests spawn. A synchronous spawn blocks the
 * event loop, so the test's own timeout cannot fire while a child hangs; the
 * bound makes a wedged git or CLI call throw instead. One call takes a few
 * seconds at most on a loaded machine.
 */
export const PROCESS_TIMEOUT_MILLISECONDS = 30_000;

export const git = (root: string, ...args: string[]): string =>
  execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    timeout: PROCESS_TIMEOUT_MILLISECONDS,
  });

export const write = (root: string, file: string, text: string): void => {
  mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
  writeFileSync(path.join(root, file), text);
};

/** The content of each copy of `file` a run with its audit folder under `scratch` moved aside. */
export const setAsideCopies = (scratch: string, file: string): string[] => {
  const folder = path.join(scratch, 'audit/set-aside');

  return readdirSync(folder)
    .map((name) => path.join(folder, name, file))
    .filter((copy) => existsSync(copy))
    .map((copy) => readFileSync(copy, 'utf8'))
    .toSorted((a, b) => a.localeCompare(b));
};

/** A committed maintainer git tree under `scratch` whose manifest answers every file. */
export const makeRepository = (scratch: string, name = 'repo'): string => {
  const root = path.join(scratch, name);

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
    {cwd: root, stdio: 'ignore', timeout: PROCESS_TIMEOUT_MILLISECONDS}
  );
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init');

  return root;
};

/** A repository from `makeRepository` and a fix session over it. */
export const setup = (
  scratch: string,
  {
    folderName = 'fix-1',
    rootName,
  }: {folderName?: string; rootName?: string} = {}
): {context: FlowContext; session: FixSession} => {
  const root = makeRepository(scratch, rootName);
  const auditFolder = path.join(scratch, 'audit');
  const folder = path.join(auditFolder, folderName);

  mkdirSync(folder, {recursive: true});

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
export const declare = (session: FixSession, paths: string[]): void => {
  writeFileSync(
    session.resultFile,
    JSON.stringify({changed_paths: paths, results: []})
  );
};

export const gatePass = async (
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

/** The first line of `log` that starts with `start`, trimmed. */
export const loggedCommand = (log: string, start: string): string | undefined =>
  log
    .split('\n')
    .find((line) => line.trim().startsWith(start))
    ?.trim();

/**
 * The fixer's gate repair: the command the log names, as the fixer runs it,
 * with `shipped` in place of `<path>` or, when undefined, no `--ship`.
 */
export const repair = (
  root: string,
  log: string,
  shipped: string | undefined
): void => {
  const command = loggedCommand(log, 'GIT_INDEX_FILE=')?.replace(
    / --ship <path>$/,
    shipped === undefined ? '' : ` --ship ${shipped}`
  );

  if (command === undefined) throw new Error(`no repair command in:\n${log}`);

  execFileSync('bash', ['-c', command], {
    cwd: root,
    stdio: 'ignore',
    timeout: PROCESS_TIMEOUT_MILLISECONDS,
  });
};
