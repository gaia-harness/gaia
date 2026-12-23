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

// The runner's verdict line for any other check it failed.
const OTHER_FAILED_CHECK = /^FAIL {2}(?!line-limit \().*\(\d+s\)$/m;

// Where the lines under the line-limit FAIL line start and end; an empty range
// when that check passed.
const lineLimitBlock = (lines: readonly string[]): [number, number] => {
  const failed = lines.findIndex((line) => FAILED_CHECK.test(line));

  if (failed === -1) return [0, 0];

  const end = lines.findIndex(
    (line, index) => index > failed && !line.startsWith('  ')
  );

  return [failed + 1, end === -1 ? lines.length : end];
};

// The files the harness round's `log` names as failing its line-limit check;
// empty when that check passed or another step failed.
const overLimitFiles = (failedStep: string, log: string): readonly string[] => {
  if (!maintainerFixTierSteps.some((step) => step.name === failedStep)) {
    return [];
  }

  const lines = log.split('\n');

  return lines
    .slice(...lineLimitBlock(lines))
    .flatMap((line) => OFFENDING_FILE.exec(line)?.[1] ?? []);
};

/**
 * `log` without its line-limit list when another check failed too, so a file
 * listed only for its length does not pick who repairs that other failure.
 */
export const withoutDeferredSplit = (log: string): string => {
  if (!OTHER_FAILED_CHECK.test(log)) return log;

  const lines = log.split('\n');
  const [from, to] = lineLimitBlock(lines);

  return [...lines.slice(0, from), ...lines.slice(to)].join('\n');
};

/**
 * The over-limit files `log` names, for the fixer to split. Empty when one of
 * them is not TypeScript, since no other kind is split, or is a file the fix
 * did not change, since its length is not the fixer's to answer for. Empty too
 * while another check fails: after a split, any later failure but the release
 * manifest's drops the fix, so that one is repaired first. The step is then
 * repaired as any other.
 */
export const filesToSplit = (
  {context}: FixSession,
  failedStep: string,
  log: string
): readonly string[] => {
  const files = overLimitFiles(failedStep, log);

  if (files.length === 0 || OTHER_FAILED_CHECK.test(log)) return [];

  const changed = new Set([
    ...trackedChanges(context),
    ...untrackedPaths(context),
  ]);

  return files.every((file) => isTypeScript(file) && changed.has(file)) ? files
    : [];
};
