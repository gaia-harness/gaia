import {expect, test} from 'vitest';
import {spawnSync} from 'node:child_process';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {registerTemporaryDirectories} from '../../fitness/check-support.js';

const SCRIPT = path.resolve(
  import.meta.dirname,
  '../../../../scripts/verify-cli-bundle-fresh.sh'
);
const temporaryDirectory = registerTemporaryDirectories('gaia-bundle-check-');

test(
  'the bundle check fails on packages the manifest no longer matches, and installs nothing',
  {timeout: 60_000},
  () => {
    const root = temporaryDirectory();
    const cli = path.join(root, '.gaia/cli');
    const manifest = path.join(cli, 'package.json');

    const writeManifest = (dependencies: Record<string, string>): void => {
      writeFileSync(
        manifest,
        JSON.stringify({
          dependencies,
          name: 'cli',
          private: true,
          scripts: {bundle: 'cp source gaia && cp source gaia-maintainer'},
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
    expect(run('pnpm', ['install', '--offline']).status).toBe(0);
    expect(run('bash', [SCRIPT]).status).toBe(0);

    const lockfile = path.join(root, 'pnpm-lock.yaml');
    const locked = readFileSync(lockfile, 'utf8');

    writeManifest({local: 'workspace:*'});
    expect(run('bash', [SCRIPT]).status).not.toBe(0);
    expect(readFileSync(lockfile, 'utf8')).toBe(locked);
  }
);
