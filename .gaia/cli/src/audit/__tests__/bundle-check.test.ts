import {expect, onTestFinished, test, vi} from 'vitest';
import {spawnSync} from 'node:child_process';
import {mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {registerTemporaryDirectories} from '../../fitness/check-support.js';
import {isBundleRebuilt} from '../bundle-check.js';
import {realEffects} from '../effects.js';
import {CLI_BUNDLE_CHECK} from '../machinery.js';
import type {FlowContext} from '../state.js';

const SCRIPT = path.resolve(
  import.meta.dirname,
  '../../../../scripts/verify-cli-bundle-fresh.sh'
);
const temporaryDirectory = registerTemporaryDirectories('gaia-bundle-check-');

/**
 * Keeps an ambient repository (a git hook or `git rebase -x` exports one) and
 * the maintainer's git settings from every git this test runs, the ones inside
 * `isBundleRebuilt` included.
 */
const isolateGit = (): void => {
  for (const name of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_COMMON_DIR',
    'GIT_INDEX_FILE',
  ]) {
    vi.stubEnv(name, undefined);
  }

  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
};

const BUNDLE_COMMAND = ['gaia', 'gaia-maintainer']
  .map((bundle) => `cp source "\${GAIA_BUNDLE_DIRECTORY:-.}/${bundle}"`)
  .join(' && ');

/** A workspace, not yet installed, holding two bundles and their source. */
const bundleWorkspace = () => {
  isolateGit();

  const root = temporaryDirectory();
  const cli = path.join(root, '.gaia/cli');
  const manifest = path.join(cli, 'package.json');

  const writeManifest = (
    dependencies: Record<string, string>,
    bundle = BUNDLE_COMMAND
  ): void => {
    writeFileSync(
      manifest,
      JSON.stringify({
        dependencies,
        name: 'cli',
        private: true,
        scripts: {bundle},
        version: '1.0.0',
      })
    );
  };
  const run = (command: string, args: readonly string[]) =>
    spawnSync(command, args, {cwd: root, encoding: 'utf8', timeout: 25_000});

  mkdirSync(path.join(root, 'local'), {recursive: true});
  mkdirSync(cli, {recursive: true});
  writeFileSync(
    path.join(root, 'local/package.json'),
    JSON.stringify({name: 'local', version: '1.0.0'})
  );
  writeFileSync(
    path.join(root, 'pnpm-workspace.yaml'),
    'packages:\n  - .gaia/cli\n  - local\n'
  );
  writeFileSync(path.join(root, 'package.json'), '{"private": true}');

  for (const file of ['source', 'gaia', 'gaia-maintainer']) {
    writeFileSync(path.join(cli, file), 'built\n');
  }

  writeManifest({});

  return {
    cli,
    lockfile: path.join(root, 'pnpm-lock.yaml'),
    root,
    run,
    writeManifest,
  };
};

test(
  'the bundle check fails on packages the manifest no longer matches, and installs nothing',
  {timeout: 60_000},
  () => {
    const {lockfile, run, writeManifest} = bundleWorkspace();

    expect(run('pnpm', ['install', '--offline']).status).toBe(0);
    expect(run('bash', [SCRIPT]).status).toBe(0);

    const locked = readFileSync(lockfile, 'utf8');

    writeManifest({local: 'workspace:*'});

    const stale = run('bash', [SCRIPT]);

    // A timed-out run has a null status, which is not zero either.
    expect(stale.status).toEqual(expect.any(Number));
    expect(stale.status).not.toBe(0);
    expect(`${stale.stdout}${stale.stderr}`).toContain(
      'ERR_PNPM_VERIFY_DEPS_BEFORE_RUN'
    );
    expect(readFileSync(lockfile, 'utf8')).toBe(locked);
  }
);

test(
  "a merge base's check that leaves pnpm's install-first default on installs nothing either",
  {timeout: 60_000},
  () => {
    const {lockfile, root, run, writeManifest} = bundleWorkspace();
    const script = path.join(root, CLI_BUNDLE_CHECK);

    mkdirSync(path.dirname(script), {recursive: true});
    writeFileSync(script, 'pnpm -C .gaia/cli bundle\n');
    expect(run('pnpm', ['install', '--offline']).status).toBe(0);

    for (const args of [
      ['init', '-q'],
      ['add', '.gaia/cli/gaia', '.gaia/cli/gaia-maintainer'],
      [
        '-c',
        'user.name=test',
        '-c',
        'user.email=test@example.com',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-qm',
        'bundles',
      ],
    ]) {
      expect(run('git', args).status).toBe(0);
    }

    const locked = readFileSync(lockfile, 'utf8');

    writeManifest({local: 'workspace:*'});

    const context = {
      auditFolder: root,
      effects: realEffects,
      machineryRoot: root,
      root,
    } as unknown as FlowContext;

    expect(isBundleRebuilt(context)).toBe(false);
    expect(readFileSync(lockfile, 'utf8')).toBe(locked);
    // The log is the only place the run says why the check failed.
    expect(readFileSync(path.join(root, 'events.jsonl'), 'utf8')).toContain(
      'ERR_PNPM_VERIFY_DEPS_BEFORE_RUN'
    );
  }
);

test.each<[string, string, string, string]>([
  ['passes on bundles rebuilt from their source', BUNDLE_COMMAND, 'built', ''],
  [
    'fails on a stale bundle and leaves it as it was',
    BUNDLE_COMMAND,
    'changed',
    '.gaia/cli/gaia is stale against src',
  ],
  [
    'fails when the build stops part way and leaves the checkout as it was',
    'cp source "$GAIA_BUNDLE_DIRECTORY/gaia" && false',
    'changed',
    'ELIFECYCLE',
  ],
  [
    'fails on a bundle command that ignores the output folder',
    'cp source gaia && cp source gaia-maintainer',
    'built',
    'wrote no gaia to GAIA_BUNDLE_DIRECTORY',
  ],
])(
  'the bundle check, building under TMPDIR, %s',
  {timeout: 60_000},
  (_kind, bundle, source, failure) => {
    const {cli, run, writeManifest} = bundleWorkspace();
    const temporary = temporaryDirectory();

    writeManifest({}, `echo "in $GAIA_BUNDLE_DIRECTORY" && ${bundle}`);
    expect(run('pnpm', ['install', '--offline']).status).toBe(0);
    writeFileSync(path.join(cli, 'source'), `${source}\n`);
    vi.stubEnv('TMPDIR', temporary);

    const before = readdirSync(cli);
    const {status, stderr, stdout} = run('bash', [SCRIPT]);

    expect(status).toBe(failure === '' ? 0 : 1);
    expect(`${stdout}${stderr}`).toContain(failure);
    expect(stdout).toContain(`in ${temporary}/verify-cli-bundle.`);
    // Node keeps its compile cache there too.
    expect(
      readdirSync(temporary).filter((name) => name.startsWith('verify-'))
    ).toEqual([]);
    expect(readdirSync(cli)).toEqual(before);

    for (const file of ['gaia', 'gaia-maintainer']) {
      expect(readFileSync(path.join(cli, file), 'utf8')).toBe('built\n');
    }
  }
);
