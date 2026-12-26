/**
 * A scratch copy of a harness script whose `typescript` resolves to a module
 * with no parser API, the shape a 7.x install has. The script resolves
 * `typescript` from its own location, so only a copy can be pointed at a stub.
 */
import {spawnSync} from 'node:child_process';
import type {SpawnSyncReturns} from 'node:child_process';
import {cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {TYPESCRIPT_SPAWN_TIMEOUT} from './run-typescript-fixture.js';

type Run = {
  /** Repo-relative paths the copy holds. */
  copied: readonly string[];
  cwd?: string;
  input?: string;
  repoRoot: string;
  /** The script's repo-relative path, inside `copied`. */
  script: string;
  scriptArgs: readonly string[];
};

export const runOnParserlessTypescript = ({
  copied,
  cwd,
  input,
  repoRoot,
  script,
  scriptArgs,
}: Run): SpawnSyncReturns<string> => {
  const tree = mkdtempSync(path.join(os.tmpdir(), 'parserless-typescript-'));

  try {
    for (const relative of copied) {
      cpSync(path.join(repoRoot, relative), path.join(tree, relative), {
        recursive: true,
      });
    }
    const stub = path.join(tree, 'node_modules/typescript');
    mkdirSync(stub, {recursive: true});
    writeFileSync(
      path.join(stub, 'index.js'),
      "module.exports = {version: '7.1.2'};\n"
    );

    return spawnSync('node', [path.join(tree, script), ...scriptArgs], {
      cwd: cwd ?? tree,
      encoding: 'utf8',
      input,
      timeout: TYPESCRIPT_SPAWN_TIMEOUT,
    });
  } finally {
    rmSync(tree, {force: true, recursive: true});
  }
};
