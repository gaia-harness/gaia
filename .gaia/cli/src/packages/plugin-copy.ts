/** A package's generated copy of the root's GAIA mod. */
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';

/** The mod's folder, from the repository root and from a package alike. */
export const MOD_FOLDER = '.claude/skills/gaia-mod';

// The mod's folder up to GAIA 2.5.1. The update deletes the root's, and a
// package's copy of it would load beside the renamed one.
const OLD_MOD_FOLDER = '.claude/skills/gaia-usage';

type CopiedFile = {
  /** `undefined` for a file the package must not hold. */
  content: string | undefined;
  file: string;
};

// Finder writes .DS_Store into any folder it shows.
const IGNORED_NAMES = new Set(['.DS_Store']);

const listFiles = (folder: string): string[] =>
  existsSync(folder) ?
    readdirSync(folder, {recursive: true, withFileTypes: true})
      .filter((entry) => entry.isFile() && !IGNORED_NAMES.has(entry.name))
      .map((entry) =>
        path
          .relative(folder, path.join(entry.parentPath, entry.name))
          .replaceAll(path.sep, '/')
      )
      .toSorted((first, second) => first.localeCompare(second))
  : [];

/** Every file of a package's copy, for a package that must hold none. */
export const planPluginCopyRemoval = (
  repoRoot: string,
  packagePath: string
): CopiedFile[] =>
  [MOD_FOLDER, OLD_MOD_FOLDER].flatMap((folder) => {
    const target = `${packagePath}/${folder}`;

    return listFiles(path.join(repoRoot, target)).map((name) => ({
      content: undefined,
      file: `${target}/${name}`,
    }));
  });

/**
 * Every file the package's copy must hold, and every one it must not. A
 * project that deleted the root folder keeps no copy either.
 */
export const planPluginCopy = (
  repoRoot: string,
  packagePath: string
): CopiedFile[] => {
  const source = path.join(repoRoot, MOD_FOLDER);
  const target = `${packagePath}/${MOD_FOLDER}`;
  const wanted = listFiles(source).map((name) => ({
    content: readFileSync(path.join(source, name), 'utf8'),
    file: `${target}/${name}`,
  }));

  return [
    ...wanted,
    ...planPluginCopyRemoval(repoRoot, packagePath).filter(
      (held) => !wanted.some(({file}) => file === held.file)
    ),
  ];
};
