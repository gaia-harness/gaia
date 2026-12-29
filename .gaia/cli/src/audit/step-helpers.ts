/**
 * Small helpers every audit flow step shares: git against the audited tree,
 * reading untyped model output, one model call, a temp directory, and waits.
 */
import type {z} from 'zod';
import path from 'node:path';
import {MAINTAINER_MARKER_PATH} from '../fitness/rules/line-limit.js';
import type {ProcessResult} from '../util/run-process.js';
import {AuditStop, unfinishedPark} from './audit-stop.js';
import type {CallResult, CallSpec} from './model.js';
import {spellings} from './repo-relative.js';
import type {FlowContext} from './state.js';

/** One GitHub round trip; a minute covers a slow API without hanging the caller. */
export const GH_TIMEOUT_SECONDS = 60;

/** `JSON.parse`, or undefined for text that is not JSON. */
export const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/**
 * A model reply read against `schema`: the structured output when it parses,
 * else the outermost `{...}` in the text; undefined when neither does.
 */
export const readStructuredReply = <Schema extends z.ZodType>(
  schema: Schema,
  structured: unknown,
  text: string
): undefined | z.infer<Schema> => {
  const fromStructured = schema.safeParse(structured);

  if (structured !== undefined && fromStructured.success) {
    return fromStructured.data;
  }

  const openBrace = text.indexOf('{');
  const closeBrace = text.lastIndexOf('}');
  const fromText = schema.safeParse(
    openBrace === -1 || closeBrace < openBrace ?
      undefined
    : parseJson(text.slice(openBrace, closeBrace + 1))
  );

  return fromText.success ? fromText.data : undefined;
};

export const git = (
  context: Pick<FlowContext, 'effects' | 'root'>,
  ...args: string[]
): ProcessResult => context.effects.run('git', ['-C', context.root, ...args]);

/** The commit id at HEAD, SHA-1 or SHA-256; empty when git cannot give one. */
export const headCommit = (
  context: Pick<FlowContext, 'effects' | 'root'>
): string => {
  const head = git(context, 'rev-parse', 'HEAD');
  const commit = head.stdout.trim();

  return head.exitCode === 0 && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit) ?
      commit
    : '';
};

/** A file's text at a revision; undefined when it does not exist there. */
export const showAt = (
  context: Pick<FlowContext, 'effects' | 'root'>,
  revision: string,
  file: string
): string | undefined => {
  const shown = git(context, 'show', `${revision}:${file}`);

  return shown.exitCode === 0 ? shown.stdout : undefined;
};

/**
 * Whether the audited repository is GAIA's own. Read at the merge base, like
 * the rest of the machinery: a branch that deleted the marker would otherwise
 * audit itself without the maintainer checklists and gate steps.
 */
export const isMaintainerRepository = (
  context: Pick<FlowContext, 'base' | 'effects' | 'root'>
): boolean =>
  git(context, 'cat-file', '-e', `${context.base}:${MAINTAINER_MARKER_PATH}`)
    .exitCode === 0;

/** A git read the step cannot go on without; a failure is a driver error. */
export const gitText = (context: FlowContext, ...args: string[]): string => {
  const result = git(context, ...args);

  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
  }

  return result.stdout.trim();
};

/**
 * The result, or a throw of `<label> failed: <stderr>`, carrying `cause`, on a
 * non-zero exit; `exit <code>` stands in for an empty stderr.
 */
export const succeeded = (
  label: string,
  result: ProcessResult,
  cause?: unknown
): ProcessResult => {
  if (result.exitCode !== 0) {
    const stderr = result.stderr.trim();
    const reason = stderr === '' ? `exit ${result.exitCode}` : stderr;

    throw new Error(`${label} failed: ${reason}`, {cause});
  }

  return result;
};

export const lines = (text: string): string[] =>
  text.split('\n').filter((line) => line !== '');

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export const stringOrEmpty = (value: unknown): string =>
  typeof value === 'string' ? value : '';

/** Whether a review classes `entry` as security by its category, flag or none. */
export const isSecurityCategory = ({
  category,
}: Record<string, unknown>): boolean =>
  stringOrEmpty(category).trim().toLowerCase() === 'security';

/** The strings of a list; empty for anything that is not one. */
export const stringList = (value: unknown): string[] =>
  Array.isArray(value) ?
    value.filter((item): item is string => typeof item === 'string')
  : [];

export const parseArray = (candidate: string): undefined | unknown[] => {
  try {
    const value: unknown = JSON.parse(candidate);

    return Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

/** The files each call of `steps` leaves in the audit folder. */
export const callFiles = (
  auditFolder: string,
  steps: readonly string[]
): string[] =>
  steps.flatMap((name) =>
    ['prompt.txt', 'out.json', 'stderr.txt'].map((suffix) =>
      path.join(auditFolder, 'calls', `${name}.${suffix}`)
    )
  );

/**
 * One model call, told what runs beside it (`FlowContext.beside`); one still
 * refused by a rate limit stops the audit as interrupted.
 */
export const callStep = async (
  context: FlowContext,
  spec: Omit<CallSpec, 'beside' | 'deadlineSeconds'>
): Promise<CallResult> => {
  const {beside} = context;
  const result = await context.call({
    ...spec,
    ...(beside === undefined ? {} : {beside}),
  });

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
 * inside the run's temp root so the run's end removes it (unless `--keep-temp`,
 * or a hook script that may use the root outlasts the wait).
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
    throw unfinishedPark(`could not make a temp directory for ${purpose}`);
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

// `sh` or `bash`, its options, then the absolute path it runs and that script's
// arguments. An editor or pager holding a script open is not running it.
const SHELL_COMMAND = /^(?:\S*\/)?(?:ba)?sh(?: -\S+)* (\/.*)$/u;
// Ends at the first `.sh` that closes a word, since a root can hold spaces.
const SCRIPT_PATH = /^.*?\.sh(?= |$)/u;

/**
 * Whether process `pid` runs with its `TMPDIR` at or under one of `roots`, or
 * hides its environment. Linux exposes a process's environment as a file;
 * macOS `ps -E` appends it to the command line, space-separated. A process `ps`
 * no longer lists has exited, so it is not this run's.
 */
const runsInRoot = (
  effects: FlowContext['effects'],
  pid: string,
  roots: string[]
): boolean => {
  const environment = effects.readFile(`/proc/${pid}/environ`);

  // A trailing slash, or a folder a child makes under the root, is still the
  // root's.
  if (environment !== undefined) {
    return environment
      .split('\0')
      .some(
        (entry) =>
          entry.startsWith('TMPDIR=') &&
          roots.some((root) =>
            `${entry.slice('TMPDIR='.length)}/`.startsWith(`${root}/`)
          )
      );
  }

  const commandLine = (flags: string[]): string =>
    effects
      .run('ps', [...flags, '-ww', '-o', 'command=', '-p', pid])
      .stdout.trim();
  const plain = commandLine([]);

  if (plain === '') return false;

  const withEnvironment = commandLine(['-E']);

  // macOS shows no environment for a platform binary, such as the stock
  // /bin/bash the hooks run under when it is first on PATH, and procps `ps` on
  // Linux, reached only when a process's environ cannot be read, has no `-E`
  // at all. Such a
  // process counts as this run's, so the wait errs toward keeping the root,
  // never toward removing it under a script; another session's script can then
  // hold this run's cleanup. An empty `-E` from a process that exited between
  // the two reads is told apart by asking again.
  if (withEnvironment === '') return commandLine([]) !== '';
  if (withEnvironment === plain) return true;

  return roots.some(
    (root) =>
      ` ${withEnvironment} `.includes(` TMPDIR=${root} `) ||
      ` ${withEnvironment}`.includes(` TMPDIR=${root}/`)
  );
};

/**
 * Waits for the scripts a model child's hooks leave running with this run's
 * temp root as `TMPDIR`; returns the command lines of any still running when
 * the wait gives up. Found by command line, since each hook leads a process
 * group of its own and the child's group never holds them: a shell running the
 * machinery copy's usage-flush.sh or the main checkout's state-reaper.sh or
 * notebook/reconcile.sh, whether the command line spells that root by its
 * symlink or its real path. A match is waited for only when the process's own
 * `TMPDIR` is at or under this root or cannot be read, so another session's
 * reaper or another run's flusher holds this one only when its environment is
 * hidden.
 */
export const waitForHookScripts = async (
  effects: FlowContext['effects'],
  {
    machineryRoot,
    mainRoot,
    temporaryRoot,
  }: {machineryRoot: string; mainRoot: string; temporaryRoot: string}
): Promise<string[]> => {
  const under = (root: string, ...scripts: string[]): string[] =>
    spellings(root).flatMap((spelled) =>
      scripts.flatMap((script) => spellings(path.join(spelled, script)))
    );
  const hookScripts = new Set([
    ...under(machineryRoot, '.gaia/scripts/usage-flush.sh'),
    ...under(
      mainRoot,
      '.gaia/scripts/state-reaper.sh',
      '.gaia/scripts/notebook/reconcile.sh'
    ),
  ]);
  const roots = spellings(temporaryRoot);

  const isHookScript = (line: string): boolean => {
    const operand = SHELL_COMMAND.exec(line)?.[1] ?? '';
    const script = SCRIPT_PATH.exec(operand)?.[0];

    return (
      script !== undefined &&
      spellings(script).some((spelled) => hookScripts.has(spelled))
    );
  };
  // A pid's environment never changes, so each is read once.
  const isOurs = new Map<string, boolean>();
  const poll = (): string[] =>
    // `-ww` keeps a long command line whole.
    effects
      .run('ps', ['-A', '-ww', '-o', 'pid=,args='])
      .stdout.split('\n')
      .flatMap((line) => {
        const trimmed = line.trim();
        const gap = trimmed.indexOf(' ');
        const pid = trimmed.slice(0, gap);
        const args = trimmed.slice(gap + 1);

        if (gap < 1 || !isHookScript(args)) return [];
        if (!isOurs.has(pid)) isOurs.set(pid, runsInRoot(effects, pid, roots));

        return isOurs.get(pid) === true ? [args] : [];
      });
  // The last poll is the answer, so a script that exits during the final
  // sleep is not named.
  let running = poll();

  for (
    let polls = 1;
    running.length > 0 && polls < MAXIMUM_BACKGROUND_POLLS;
    polls += 1
  ) {
    // eslint-disable-next-line no-await-in-loop -- each poll follows the last
    await sleep({effects}, BACKGROUND_POLL_MILLISECONDS);
    running = poll();
  }

  return running;
};
