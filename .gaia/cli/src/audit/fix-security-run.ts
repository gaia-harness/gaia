/**
 * Runs one security test the writer wrote, by its path, under a time limit.
 */
import path from 'node:path';
import type {FixSession} from './fix-session.js';
import {runBoundedAsync} from './gate.js';
import {timeStep} from './progress-file.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';

// A browser suite or a bats file can take many minutes; a test past these is
// wedged and reads as red.
const SECURITY_TEST_TIMEOUT_SECONDS = 1800;

/** The nearest folder at or above `file` that holds a package.json, with `file` relative to it. */
const owningPackage = (
  context: FlowContext,
  file: string
): {directory: string; relative: string} => {
  let directory = path.dirname(file);

  while (directory !== '.' && directory !== '/') {
    if (
      context.effects.readFile(
        path.join(context.root, directory, 'package.json')
      ) !== undefined
    ) {
      return {directory, relative: path.relative(directory, file)};
    }

    directory = path.dirname(directory);
  }

  return {directory: '.', relative: file};
};

/** Runs one written test by its path: bats, Playwright or vitest. */
export const runSecurityTest = async (
  session: FixSession,
  file: string
): Promise<boolean> => {
  const {directory, relative} = owningPackage(session.context, file);
  const [command, args]: [string, string[]] =
    file.endsWith('.bats') ? ['pnpm', ['test:shell', file]]
    : /(?:^|\/)(?:e2e|playwright)\//.test(file) || file.includes('.e2e.') ?
      ['pnpm', ['-C', directory, 'exec', 'playwright', 'test', relative]]
    : ['pnpm', ['-C', directory, 'exec', 'vitest', 'run', relative]];
  const result = await timeStep(session.context, 'Security tests', async () =>
    runBoundedAsync(session.context, SECURITY_TEST_TIMEOUT_SECONDS, [
      command,
      ...args,
    ])
  );
  const isPassing = result.exitCode === 0;

  logEvent(session.context, {file, isPassing, kind: 'security-test'});

  return isPassing;
};
