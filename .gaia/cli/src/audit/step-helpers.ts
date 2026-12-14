/**
 * Small helpers every audit flow step shares: git against the audited tree,
 * reading untyped model output, one model call, a temp directory, and waits.
 */
import path from 'node:path';
import type {ProcessResult} from '../util/run-process.js';
import type {CallResult, CallSpec} from './model.js';
import {AuditStop} from './model.js';
import type {FlowContext} from './state.js';

/** One GitHub round trip; a minute covers a slow API without hanging the audit. */
export const GH_TIMEOUT_SECONDS = 60;

/** `JSON.parse`, or undefined for text that is not JSON. */
export const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

export const git = (
  context: Pick<FlowContext, 'effects' | 'root'>,
  ...args: string[]
): ProcessResult => context.effects.run('git', ['-C', context.root, ...args]);

/** A file's text at a revision; undefined when it does not exist there. */
export const showAt = (
  context: Pick<FlowContext, 'effects' | 'root'>,
  revision: string,
  file: string
): string | undefined => {
  const shown = git(context, 'show', `${revision}:${file}`);

  return shown.exitCode === 0 ? shown.stdout : undefined;
};

/** A git read the step cannot go on without; a failure is a driver error. */
export const gitText = (context: FlowContext, ...args: string[]): string => {
  const result = git(context, ...args);

  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
  }

  return result.stdout.trim();
};

/**
 * The result, or a throw of `<label> failed: <stderr>` on a non-zero exit;
 * `exit <code>` stands in for an empty stderr.
 */
export const succeeded = (
  label: string,
  result: ProcessResult
): ProcessResult => {
  if (result.exitCode !== 0) {
    const stderr = result.stderr.trim();
    const cause = stderr === '' ? `exit ${result.exitCode}` : stderr;

    throw new Error(`${label} failed: ${cause}`);
  }

  return result;
};

export const lines = (text: string): string[] =>
  text.split('\n').filter((line) => line !== '');

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export const stringOrEmpty = (value: unknown): string =>
  typeof value === 'string' ? value : '';

export const parseArray = (candidate: string): undefined | unknown[] => {
  try {
    const value: unknown = JSON.parse(candidate);

    return Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

/** One model call; a rate-limited child stops the audit as interrupted. */
export const callStep = async (
  context: FlowContext,
  spec: Omit<CallSpec, 'deadlineSeconds'>
): Promise<CallResult> => {
  const result = await context.call(spec);

  if (result.isRateLimited) {
    throw new AuditStop('interrupted', `${spec.step} hit a rate limit`);
  }

  return result;
};

/** `mktemp -d` on `template`; undefined when it made none. */
export const mktempDirectory = (
  effects: Pick<FlowContext['effects'], 'run'>,
  template: string
): string | undefined => {
  const made = effects.run('mktemp', ['-d', template]);
  const directory = made.stdout.trim();

  return made.exitCode === 0 && directory !== '' ? directory : undefined;
};

/**
 * A fresh temp directory outside `.gaia/local`, which some scripts refuse,
 * inside the run's temp root so the run's end removes it (unless `--keep-temp`).
 * A template, not `TMPDIR`: macOS `mktemp -d` ignores `TMPDIR`.
 */
export const makeTempDirectory = (
  context: Pick<FlowContext, 'effects' | 'temporaryRoot'>,
  purpose: string
): string => {
  const directory = mktempDirectory(
    context.effects,
    path.join(context.temporaryRoot, 'tmp.XXXXXXXX')
  );

  if (directory === undefined) {
    throw new AuditStop(
      'parked',
      `could not make a temp directory for ${purpose}`
    );
  }

  return directory;
};

/** Resolves after `milliseconds` on the flow's clock. */
export const sleep = async (
  context: Pick<FlowContext, 'effects'>,
  milliseconds: number
): Promise<void> =>
  new Promise((resolve) => {
    context.effects.setTimer(milliseconds, resolve);
  });

const BACKGROUND_POLL_MILLISECONDS = 100;

// A minute: room for a flush of a long transcript, while a wedged script cannot
// hold the run open for good.
const MAXIMUM_BACKGROUND_POLLS = 600;

/**
 * Waits for the scripts a model child's hooks leave running with the temp root
 * as `TMPDIR`. Found by command line: each hook leads a process group of its
 * own, so the child's group never holds them. The flusher runs from the
 * machinery copy; the reaper and reconcile run from the main checkout.
 */
export const waitForHookScripts = async (
  effects: FlowContext['effects'],
  {machineryRoot, mainRoot}: {machineryRoot: string; mainRoot: string}
): Promise<void> => {
  const fromMain = [
    '.gaia/scripts/state-reaper.sh',
    '.gaia/scripts/notebook/reconcile.sh',
  ].map((script) => path.join(mainRoot, script));
  const isHookScript = (line: string): boolean =>
    (line.includes(`${machineryRoot}/`) &&
      line.includes('/.gaia/scripts/usage-flush.sh')) ||
    fromMain.some((script) => line.includes(script));

  for (let poll = 0; poll < MAXIMUM_BACKGROUND_POLLS; poll += 1) {
    // `-ww` keeps a long command line whole.
    const listed = effects.run('ps', ['-A', '-ww', '-o', 'args=']);

    if (!listed.stdout.split('\n').some(isHookScript)) return;

    // eslint-disable-next-line no-await-in-loop -- each poll follows the last
    await sleep({effects}, BACKGROUND_POLL_MILLISECONDS);
  }
};
