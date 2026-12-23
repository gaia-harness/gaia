/** Which files a failed line-limit check leaves for the fixer to split. */
import type {FixSession} from './fix-session.js';
import {trackedChanges, untrackedPaths} from './fix-session.js';
import {isTypeScript} from './fix-split-lines.js';
import {maintainerFixTierSteps} from './gate.js';

const FAILED_CHECK = /^FAIL {2}line-limit \(/;

// An offending file under the FAIL line: with its position and rule, or alone
// when another file's failure was excused. The other lines there hold spaces.
const OFFENDING_FILE =
  /^ {2}([^\s/:]*\/[^\s:]+)(?::\d+ authoring\.harness\..*)?$/;

// The files the harness round's `log` names as failing its line-limit check;
// empty when that check passed or another step failed.
const overLimitFiles = (failedStep: string, log: string): readonly string[] => {
  if (!maintainerFixTierSteps.some((step) => step.name === failedStep)) {
    return [];
  }

  const lines = log.split('\n');
  const start = lines.findIndex((line) => FAILED_CHECK.test(line));

  if (start === -1) return [];

  const block = lines.slice(start + 1);
  const end = block.findIndex((line) => !line.startsWith('  '));

  return block
    .slice(0, end === -1 ? block.length : end)
    .flatMap((line) => OFFENDING_FILE.exec(line)?.[1] ?? []);
};

/**
 * The over-limit files `log` names, for the fixer to split. Empty when one of
 * them is not TypeScript, since no other kind is split, or is a file the fix
 * did not change, since its length is not the fixer's to answer for. The step
 * is then repaired as any other.
 */
export const filesToSplit = (
  {context}: FixSession,
  failedStep: string,
  log: string
): readonly string[] => {
  const files = overLimitFiles(failedStep, log);

  if (files.length === 0) return [];

  const changed = new Set([
    ...trackedChanges(context),
    ...untrackedPaths(context),
  ]);

  return files.every((file) => isTypeScript(file) && changed.has(file)) ? files
    : [];
};
