/** A package's generated copy of the root's usage mod. */
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';

/** The mod's folder, from the repository root and from a package alike. */
export const USAGE_MOD_FOLDER = '.claude/skills/gaia-usage';

type CopiedFile = {
  /** `undefined` for a file the root folder does not hold. */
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
export const planUsageCopyRemoval = (
  repoRoot: string,
  packagePath: string
): CopiedFile[] => {
  const target = `${packagePath}/${USAGE_MOD_FOLDER}`;

  return listFiles(path.join(repoRoot, target)).map((name) => ({
    content: undefined,
    file: `${target}/${name}`,
  }));
};

/**
 * Every file the package's copy must hold, and every one it must not. A
 * project that deleted the root folder keeps no copy either.
 */
export const planUsageCopy = (
  repoRoot: string,
  packagePath: string
): CopiedFile[] => {
  const source = path.join(repoRoot, USAGE_MOD_FOLDER);
  const target = `${packagePath}/${USAGE_MOD_FOLDER}`;
  const wanted = listFiles(source);

  return [
    ...wanted.map((name) => ({
      content: readFileSync(path.join(source, name), 'utf8'),
      file: `${target}/${name}`,
    })),
    ...planUsageCopyRemoval(repoRoot, packagePath).filter(
      ({file}) => !wanted.includes(file.slice(target.length + 1))
    ),
  ];
};
