import ts from 'typescript';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import {isBuiltin} from 'node:module';
import path from 'node:path';
import {requireDevPorts} from '../dev-ports';
import type {TestSelection} from './storybook-selection-reporter';

// Decides whether a `pnpm pw` run needs a fresh Storybook build. Whatever is
// unclear counts as needing one: a slow run beats a test that passes on old code.

// Reading its port or its folder is how a file reaches the built Storybook.
const STORYBOOK_USE = /storybook[-_]?(?:base[-_]?)?(?:port|static)|\b6006\b/i;
// Defines the port for every server, so importing it says nothing.
const PORTS_MODULE = 'dev-ports.ts';
// An `import()` or `require()` of anything but a plain quoted path, which
// cannot be followed. It also matches in a comment, which only costs a build.
const COMPUTED_IMPORT =
  /\b(?:import|require)\s*\((?!\s*(?:'[^'\n]*'|"[^"\n]*")\s*[,)])/;

/** What Playwright itself selects for these arguments; throws when it cannot. */
const readSelection = (
  packageDirectory: string,
  playwrightArguments: string[]
): TestSelection => {
  const output = execFileSync(
    path.join(packageDirectory, 'node_modules/.bin/playwright'),
    // First, so that a reporter among the arguments wins and the output then
    // does not parse.
    [
      'test',
      '--list',
      `--reporter=${path.join(packageDirectory, '.playwright/storybook-selection-reporter.ts')}`,
      ...playwrightArguments,
    ],
    {
      cwd: packageDirectory,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    }
  );

  const selection = JSON.parse(
    output.trimEnd().split('\n').at(-1)!
  ) as null | Partial<TestSelection>;

  // With an unclear selection the reporter prints nothing, so the last line is
  // whatever the config printed, which can parse.
  if (
    !Array.isArray(selection?.files) ||
    !Array.isArray(selection.projectOptions)
  ) {
    throw new TypeError('Playwright reported no selection');
  }

  return selection as TestSelection;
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
    .preProcessFile(text, true, true)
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

      const {resolvedFileName} = resolvedModule;

      // Not `isExternalLibraryImport`, which is also set for a workspace package
      // linked into `node_modules`. A declaration stands for the JavaScript
      // beside it, which is what runs; with none there, reading it throws.
      return resolvedFileName.includes('/node_modules/') ?
          []
        : [resolvedFileName.replace(/\.d\.([cm]?)ts$/, '.$1js')];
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
      if (STORYBOOK_USE.test(text) || COMPUTED_IMPORT.test(text)) return true;

      for (const imported of findImportedFiles(file, text, options)) {
        files.add(imported);
      }
    }
  }

  return false;
};

/** Whether a selected project's options, such as `baseURL`, name this tree's Storybook port. */
const pointsAtStorybook = (
  projectOptions: unknown[],
  packageDirectory: string
): boolean => {
  const {storybookPort} = requireDevPorts(packageDirectory);

  return new RegExp(String.raw`\b${storybookPort}\b`).test(
    JSON.stringify(projectOptions)
  );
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
    const {files, projectOptions} = readSelection(
      packageDirectory,
      playwrightArguments
    );

    return (
      pointsAtStorybook(projectOptions, packageDirectory) ||
      usesStorybook(files, readCompilerOptions(packageDirectory))
    );
  } catch {
    return true;
  }
};
