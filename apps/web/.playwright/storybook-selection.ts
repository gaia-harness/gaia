import ts from 'typescript';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import {isBuiltin} from 'node:module';
import path from 'node:path';

// Decides whether a `pnpm pw` run needs a fresh Storybook build. Whatever is
// unclear counts as needing one: a slow run beats a test that passes on old code.

type ListedSuite = {file: string};

type TestList = {
  config: {rootDir: string};
  errors: unknown[];
  suites: ListedSuite[];
};

// Reading its port or its folder is how a file reaches the built Storybook.
const STORYBOOK_USE = /storybook[-_]?(?:base[-_]?)?(?:port|static)|\b6006\b/i;
// Defines the port for every server, so importing it says nothing.
const PORTS_MODULE = 'dev-ports.ts';

/** The spec files Playwright itself selects for these arguments. */
const listSelectedFiles = (
  packageDirectory: string,
  playwrightArguments: string[]
): string[] => {
  const output = execFileSync(
    path.join(packageDirectory, 'node_modules/.bin/playwright'),
    // First, so that a reporter among the arguments wins and the output then
    // does not parse.
    ['test', '--list', '--reporter=json', ...playwrightArguments],
    {
      cwd: packageDirectory,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    }
  );
  const {config, errors, suites} = JSON.parse(output) as TestList;
  if (errors.length > 0) throw new Error('Playwright could not list the tests');

  return suites.map(({file}) => path.join(config.rootDir, file));
};

const readCompilerOptions = (packageDirectory: string): ts.CompilerOptions => {
  const configFile = path.join(packageDirectory, 'tsconfig.json');
  const config: unknown = ts.readConfigFile(configFile, ts.sys.readFile).config;

  // Only the options are read, so no source file is searched for.
  return ts.parseJsonConfigFileContent(
    config,
    {...ts.sys, readDirectory: () => []},
    packageDirectory
  ).options;
};

/** The project files a file imports; throws for an import it cannot find. */
const findImportedFiles = (
  file: string,
  text: string,
  options: ts.CompilerOptions
): string[] =>
  ts
    .preProcessFile(text)
    .importedFiles.filter(({fileName}) => !isBuiltin(fileName))
    .flatMap(({fileName}) => {
      const {resolvedModule} = ts.resolveModuleName(
        fileName,
        file,
        options,
        ts.sys
      );

      if (resolvedModule === undefined) {
        throw new Error(`Cannot find ${fileName}, imported by ${file}`);
      }

      return resolvedModule.isExternalLibraryImport === true ?
          []
        : [resolvedModule.resolvedFileName];
    });

/** Whether a file, or any project file it imports, uses the built Storybook. */
const usesStorybook = (
  specFiles: string[],
  options: ts.CompilerOptions
): boolean => {
  const files = new Set(specFiles);

  // A set also visits what is added while it is walked.
  for (const file of files) {
    if (path.basename(file) !== PORTS_MODULE) {
      const text = fs.readFileSync(file, 'utf8');
      if (STORYBOOK_USE.test(text)) return true;

      for (const imported of findImportedFiles(file, text, options)) {
        files.add(imported);
      }
    }
  }

  return false;
};

export const needsStorybookBuild = (
  packageDirectory: string,
  playwrightArguments: string[]
): boolean => {
  // No selection takes every spec, and in UI mode the person selects later.
  if (
    playwrightArguments.length === 0 ||
    playwrightArguments.some((argument) => argument.startsWith('--ui'))
  ) {
    return true;
  }

  try {
    return usesStorybook(
      listSelectedFiles(packageDirectory, playwrightArguments),
      readCompilerOptions(packageDirectory)
    );
  } catch {
    return true;
  }
};
