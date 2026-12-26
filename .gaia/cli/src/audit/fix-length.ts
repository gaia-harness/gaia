/**
 * Which part of a failed gate step is file length alone: the harness line
 * limit, read from the runner's own JSON line, and ESLint's `max-lines`.
 */
import path from 'node:path';
import type {LengthLimit} from '../util/length-exemption.js';
import {isLintExempt} from '../util/length-exemption.js';
import {runBoundedAsync} from './bounded-run.js';
import {CLI_FOLDER} from './fix-generated.js';
import type {FixSession} from './fix-session.js';
import {changedPaths} from './fix-session.js';
import {lintStep, maintainerFixTierSteps} from './gate.js';
import type {FlowContext} from './state.js';
import {isRecord, parseJson, showAt, stringOrEmpty} from './step-helpers.js';

export type LengthFailure = {
  /** Whether nothing but length failed the step. */
  isAlone: boolean;
  /** Files whose ESLint exemption no longer excuses anything. */
  stale: readonly string[];
  tooLong: readonly TooLong[];
  /** A log of the step less what it says of length, for the repair of whatever else failed. */
  withoutLength: (log: string) => string;
};

/** A file the fix left over a length limit. */
export type TooLong = {file: string; limit: LengthLimit};

const LINE_LIMIT_CHECK = 'line-limit';

// The runner's one line of JSON (`verify_print_new_failures` in
// `.gaia/tests/helpers/verify-harness-modes-lib.sh`).
const FAILURES_PREFIX = 'FAILURES  ';

const MAX_LINES_RULE = 'max-lines';

// ESLint names the rules an unused directive disables, each in quotes.
const UNUSED_MAX_LINES_DISABLE = /^Unused eslint-disable.*'max-lines'/;

const LINT_TIMEOUT_SECONDS = 900;

const NOTHING_OF_LENGTH: LengthFailure = {
  isAlone: false,
  stale: [],
  tooLong: [],
  withoutLength: (log) => log,
};

// The log without the runner's lines on the line limit, and without the two
// that count or list every failure.
const withoutLineLimit = (log: string): string => {
  let isInBlock = false;

  return log
    .split('\n')
    .filter((line) => {
      if (line.startsWith(`FAIL  ${LINE_LIMIT_CHECK} (`)) {
        isInBlock = true;
      } else if (!line.startsWith('  ')) {
        isInBlock = false;
      }

      return (
        !isInBlock &&
        !line.startsWith(FAILURES_PREFIX) &&
        !line.startsWith('VERDICT  ')
      );
    })
    .join('\n');
};

const withoutMaxLines = (log: string): string =>
  log
    .split('\n')
    .filter((line) => !line.trimEnd().endsWith(` ${MAX_LINES_RULE}`))
    .join('\n');

const readHarness = (
  session: FixSession,
  failedStep: string,
  log: string
): LengthFailure => {
  const listed = log
    .split('\n')
    .findLast((line) => line.startsWith(FAILURES_PREFIX));
  const failures = parseJson(listed?.slice(FAILURES_PREFIX.length) ?? '');

  if (!isRecord(failures)) return NOTHING_OF_LENGTH;

  const {[LINE_LIMIT_CHECK]: long, ...others} = failures;
  const files = Array.isArray(long) ? long.map(stringOrEmpty) : [];
  const changed = new Set(changedPaths(session.context));

  // The length of a file the fix did not change is not the fix's to answer, so
  // the whole step is repaired as any other.
  if (files.length === 0 || files.some((file) => !changed.has(file))) {
    return NOTHING_OF_LENGTH;
  }

  return {
    // Another step's failure is named first when it ran beside this one.
    isAlone:
      Object.keys(others).length === 0 &&
      maintainerFixTierSteps.some(({name}) => name === failedStep),
    stale: [],
    tooLong: files.map((file) => ({file, limit: 'harness'})),
    withoutLength: withoutLineLimit,
  };
};

const runCliLint = async (
  context: FlowContext,
  args: readonly string[],
  input?: string
): Promise<unknown> => {
  const {stdout} = await runBoundedAsync(context, LINT_TIMEOUT_SECONDS, {
    argv: ['pnpm', '-C', CLI_FOLDER, '--silent', ...args, '--format', 'json'],
    input,
  });

  return parseJson(stdout);
};

// The lint step runs every workspace member's lint, and a split made while
// another member still fails would be undone at the next gate run.
const areOtherMembersClean = async (context: FlowContext): Promise<boolean> => {
  const {exitCode} = await runBoundedAsync(context, LINT_TIMEOUT_SECONDS, {
    argv: [
      'pnpm',
      '-r',
      '--filter',
      `!./${CLI_FOLDER}`,
      '--if-present',
      '--no-bail',
      'run',
      'lint',
    ],
  });

  return exitCode === 0;
};

type LintMessage = {file: string; isMaxLines: boolean; isStale: boolean};

// Undefined when the output is not ESLint's, which proves nothing.
const lintMessages = (
  context: FlowContext,
  report: unknown
): LintMessage[] | undefined =>
  Array.isArray(report) && report.every(isRecord) ?
    report.flatMap(({filePath, messages}) =>
      (Array.isArray(messages) ? messages : [])
        .filter(isRecord)
        .map((found) => {
          const file = path.relative(context.root, stringOrEmpty(filePath));

          return {
            file,
            isMaxLines: found.ruleId === MAX_LINES_RULE,
            isStale:
              UNUSED_MAX_LINES_DISABLE.test(stringOrEmpty(found.message)) &&
              isLintExempt(
                context.effects.readFile(path.join(context.root, file)) ?? ''
              ),
          };
        })
    )
  : undefined;

// Whether the author had pushed `file` over ESLint's limit before the audit. A
// copy that cannot be checked counts as over, so its length is never read as
// the audit's own.
const wasOverLint = async (
  context: FlowContext,
  file: string
): Promise<boolean> => {
  const text = showAt(context, context.preAuditHead, file);

  if (text === undefined) return false;

  const report = await runCliLint(
    context,
    [
      'exec',
      'eslint',
      '--stdin',
      '--stdin-filename',
      path.posix.relative(CLI_FOLDER, file),
    ],
    text
  );

  return (
    lintMessages(context, report)?.some(({isMaxLines}) => isMaxLines) ?? true
  );
};

const readLint = async (
  session: FixSession,
  log: string
): Promise<LengthFailure> => {
  const {context} = session;

  if (!context.isMaintainerRepo || !log.includes(MAX_LINES_RULE)) {
    return NOTHING_OF_LENGTH;
  }

  const found = lintMessages(
    context,
    await runCliLint(context, ['run', 'lint'])
  );

  if (found === undefined) return NOTHING_OF_LENGTH;

  const changed = new Set(changedPaths(context));
  const long = found.filter(({isMaxLines}) => isMaxLines);
  const stale = found.filter(({isStale}) => isStale);
  const isAuthors = await Promise.all(
    long.map(
      async ({file}) => !changed.has(file) || (await wasOverLint(context, file))
    )
  );

  if (long.length + stale.length === 0 || isAuthors.includes(true)) {
    return NOTHING_OF_LENGTH;
  }

  return {
    isAlone:
      found.every(({isMaxLines, isStale}) => isMaxLines || isStale) &&
      (await areOtherMembersClean(context)),
    stale: stale.map(({file}) => file),
    tooLong: long.map(({file}) => ({file, limit: 'lint'})),
    withoutLength: withoutMaxLines,
  };
};

/** What of the failed step's `log` is length alone. A log that does not say reads as holding none, so the step is repaired as any other. */
export const readLengthFailure = async (
  session: FixSession,
  failedStep: string,
  log: string
): Promise<LengthFailure> =>
  failedStep === lintStep.name ?
    readLint(session, log)
  : readHarness(session, failedStep, log);
