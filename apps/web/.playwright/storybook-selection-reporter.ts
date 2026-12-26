import type {FullConfig, Reporter, Suite} from '@playwright/test/reporter';
import ts from 'typescript';
import fs from 'node:fs';

// Runs inside Playwright, which alone knows each project's resolved options;
// its own JSON reporter leaves them out. `storybook-selection.ts` reads the last
// line of the output, since a config can print before it. With no such line the
// selection counts as unclear.

export type TestSelection = {
  /** The selected spec files, and the global setup and teardown files. */
  files: string[];
  /** The `use` options of each project with a selected test. */
  projectOptions: unknown[];
};

/**
 * Whether the config gives this setup file as a plain quoted path. Playwright
 * shows a reporter only the first file of a list.
 */
const isOnlyFile = (
  key: 'globalSetup' | 'globalTeardown',
  config: FullConfig
): boolean => {
  if (config[key] === null) return true;
  if (config.configFile === undefined) return false;

  // A commented-out quoted path must not pass for the value in use.
  const source = ts.transpileModule(
    fs.readFileSync(config.configFile, 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        removeComments: true,
        target: ts.ScriptTarget.ESNext,
      },
    }
  ).outputText;

  return new RegExp(String.raw`\b${key}\s*:\s*['"]`).test(source);
};

export default class StorybookSelectionReporter implements Reporter {
  private isUnclear = false;

  private selection: TestSelection = {files: [], projectOptions: []};

  onBegin(config: FullConfig, suite: Suite): void {
    this.selection = {
      files: [
        ...suite.suites.flatMap((project) =>
          project.suites.flatMap(({location}) => location?.file ?? [])
        ),
        ...[config.globalSetup, config.globalTeardown].filter(
          (file) => file !== null
        ),
      ],
      projectOptions: suite.suites.map((project) => project.project()?.use),
    };
    // Playwright can take an unset `baseURL` from a web server's port, and a
    // function gives one only once a test runs.
    this.isUnclear ||=
      suite.suites.some(
        (project) => typeof project.project()?.use.baseURL !== 'string'
      ) ||
      !isOnlyFile('globalSetup', config) ||
      !isOnlyFile('globalTeardown', config);
  }

  onEnd(): void {
    if (this.isUnclear) return;
    process.stdout.write(`\n${JSON.stringify(this.selection)}\n`);
  }

  onError(): void {
    this.isUnclear = true;
  }
}
