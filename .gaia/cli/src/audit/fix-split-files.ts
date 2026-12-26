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

const isHarnessRound = (failedStep: string): boolean =>
  maintainerFixTierSteps.some((step) => step.name === failedStep);

// The files the harness round's output in `log` names as failing its
// line-limit check; empty when that check passed or the round did not run.
const overLimitFiles = (log: string): readonly string[] => {
  const lines = log.split('\n');

  return lines
    .slice(...lineLimitBlock(lines))
    .flatMap((line) => OFFENDING_FILE.exec(line)?.[1] ?? []);
};

// The over-limit files `log` names when the fixer may split them: none when one
// is not TypeScript, since no other kind is split, or is a file the fix did not
// change, since its length is not the fixer's to answer for.
const splittableFiles = (
  {context}: FixSession,
  log: string
): readonly string[] => {
  const files = overLimitFiles(log);

  if (files.length === 0) return [];

  const changed = new Set([
    ...trackedChanges(context),
    ...untrackedPaths(context),
  ]);

  return files.every((file) => isTypeScript(file) && changed.has(file)) ? files
    : [];
};

/**
 * The over-limit files `log` names, for the fixer to split; empty when they are
 * no split's to answer, and the step is then repaired as any other. Empty too
 * while another check, or a step that ran beside the round, fails: after a split,
 * any later failure but the release manifest's drops the fix, so that one is
 * repaired first
 * (`withoutDeferredSplit`).
 */
export const filesToSplit = (
  session: FixSession,
  failedStep: string,
  log: string
): readonly string[] =>
  !isHarnessRound(failedStep) || OTHER_FAILED_CHECK.test(log) ?
    []
  : splittableFiles(session, log);

/**
 * `log` without its line-limit failure and the count of failed checks, when
 * another check or step failed too and a split follows that one's repair: shown
 * the length, that repair would answer it with no check that code only moved.
 * Otherwise `log` as it stands.
 */
export const withoutDeferredSplit = (
  session: FixSession,
  failedStep: string,
  log: string
): string => {
  if (
    (isHarnessRound(failedStep) && !OTHER_FAILED_CHECK.test(log)) ||
    splittableFiles(session, log).length === 0
  ) {
    return log;
  }

  const lines = log.split('\n');
  const [from, to] = lineLimitBlock(lines);

  return [...lines.slice(0, from - 1), ...lines.slice(to)]
    .filter((line) => !line.startsWith('VERDICT  '))
    .join('\n');
};
