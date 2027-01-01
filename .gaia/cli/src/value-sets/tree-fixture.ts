import {execFileSync} from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadTypescript} from '../util/load-typescript.js';
import {runValueSets} from './index.js';

const CLI_TYPESCRIPT = realpathSync(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../node_modules/typescript'
  )
);
const temporaryRoots: string[] = [];

export type Tree = Record<string, string>;

/** A folder `removeTrees` deletes. */
export const makeFolder = (): string => {
  const folder = realpathSync(mkdtempSync(path.join(tmpdir(), 'value-sets-')));

  temporaryRoots.push(folder);

  return folder;
};

/** A git repository holding `files`, none of them staged. */
export const buildTree = (
  files: Tree,
  options: {linkTypescript?: boolean} = {}
) => {
  const root = makeFolder();

  execFileSync('git', ['init', '--quiet'], {cwd: root});

  for (const [relativePath, text] of Object.entries(files)) {
    const target = path.join(root, relativePath);

    mkdirSync(path.dirname(target), {recursive: true});
    writeFileSync(target, text);
  }

  if (options.linkTypescript !== false) {
    mkdirSync(path.join(root, 'node_modules'), {recursive: true});
    symlinkSync(CLI_TYPESCRIPT, path.join(root, 'node_modules', 'typescript'));
  }

  return root;
};

export const execute = (root: string, argv: string[] = []) => {
  let stdout = '';
  let stderr = '';
  const code = runValueSets(argv, {
    cwd: root,
    loadTypescript,
    writeErr: (text) => {
      stderr += text;
    },
    writeOut: (text) => {
      stdout += text;
    },
  });

  return {code, stderr, stdout};
};

export const removeTrees = (): void => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, {force: true, recursive: true});
  }
};
