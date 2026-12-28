import picomatch from 'picomatch';
/**
 * The merge base's `CLAUDE.md` files and rules, as the text appended to an
 * audit call's system prompt.
 */
import path from 'node:path';
import {splitFrontmatter} from '../fitness/markdown.js';
import {globProblem} from '../fitness/rules/rules.js';
import type {Effects} from './effects.js';

// The calls that write and judge no app code: the one that reads the
// requirements, and the wording check.
const NO_APP_KINDS = new Set(['distiller', 'prose-check']);

/** The file appended to a call of `kind`. */
export const instructionsFor = (
  kind: string,
  files: {instructionsFile?: string; rootInstructionsFile?: string}
): string | undefined =>
  NO_APP_KINDS.has(kind) ? files.rootInstructionsFile : files.instructionsFile;

/** One file, by its path from the repository's top. */
type Source = {file: string; text: string};

/**
 * The globs of a path-scoped rule. `undefined` for a rule with none and for
 * one whose globs cannot be read: both are included.
 */
const readPaths = (text: string): string[] | undefined => {
  const {data} = splitFrontmatter(text);
  const paths: unknown = data.paths;

  return (
      Array.isArray(paths) &&
        paths.length > 0 &&
        paths.every((entry) => globProblem(entry) === undefined)
    ) ?
      (paths as string[])
    : undefined;
};

/** The folder a file's instructions are for, and its rule globs start from: '' at the top. */
const scopeFolder = (file: string): string => {
  const folder = path
    .dirname(file)
    .replace(/(?:^|\/)\.claude\/rules(?:\/.*)?$/, '');

  return folder === '.' ? '' : folder;
};

const appliesTo = (
  {file, text}: Source,
  changedFiles: readonly string[]
): boolean => {
  const paths = readPaths(text);

  if (paths === undefined) return true;

  const matches = picomatch(paths, {dot: true});
  const folder = scopeFolder(file);

  return changedFiles.some((changed) =>
    matches(path.relative(folder, changed))
  );
};

const join = (sources: readonly Source[]): string =>
  sources.map(({file, text}) => `# ${file}\n\n${text.trim()}\n`).join('\n');

/** Whether `folder` is, or is below, a workspace package's folder under the top. */
const isInPackage = (
  effects: Effects,
  machineryRoot: string,
  folder: string
): boolean =>
  folder !== '' &&
  folder !== '.' &&
  (effects.readFile(path.join(machineryRoot, folder, 'gaia.package.json')) !==
    undefined ||
    isInPackage(effects, machineryRoot, path.dirname(folder)));

/**
 * Every `CLAUDE.md` and `.claude/rules` file at the merge base, at any depth
 * (`apps/web/CLAUDE.md`), root `CLAUDE.md` first, each under a heading naming
 * its path. A path-scoped rule is included whole when a changed file matches
 * it: a call cannot load it on demand once project sources are off. `root`
 * leaves out every file for a workspace package's folder, such as an app's.
 */
export const baseInstructions = (
  effects: Effects,
  {
    changedFiles,
    machineryRoot,
  }: {changedFiles: readonly string[] | undefined; machineryRoot: string}
): {all: string; root: string} => {
  const rootInstructions = path.join(machineryRoot, 'CLAUDE.md');
  // The `.gaia` folder holds the machinery itself, never a convention source.
  const listed = effects.run('find', [
    machineryRoot,
    '-path',
    path.join(machineryRoot, '.gaia'),
    '-prune',
    '-o',
    '-type',
    'f',
    '(',
    '-name',
    'CLAUDE.md',
    '-o',
    '-path',
    '*/.claude/rules/*.md',
    ')',
    '-print',
  ]);
  const others =
    listed.exitCode === 0 ?
      listed.stdout
        .split('\n')
        .filter((file) => file !== '' && file !== rootInstructions)
        .toSorted((first, second) => first.localeCompare(second))
    : [];
  const sources = [rootInstructions, ...others]
    .map((file) => ({
      file: path.relative(machineryRoot, file),
      text: effects.readFile(file),
    }))
    .filter((source): source is Source => source.text !== undefined)
    .filter(
      (source) =>
        changedFiles === undefined ||
        path.basename(source.file) === 'CLAUDE.md' ||
        appliesTo(source, changedFiles)
    );

  return {
    all: join(sources),
    root: join(
      sources.filter(
        ({file}) => !isInPackage(effects, machineryRoot, scopeFolder(file))
      )
    ),
  };
};
