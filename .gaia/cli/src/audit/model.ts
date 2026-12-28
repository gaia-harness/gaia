/**
 * Every model call the audit makes: one `claude -p` child per call, in its own
 * process group, under a deadline, with `GAIA_AUDIT_CHILD=1` so it cannot park
 * the run (`.gaia/scripts/autonomy-park.sh` refuses any caller carrying it).
 * Never set that variable for an in-process subagent, which shares the
 * driver's environment.
 */
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {unfinishedPark} from './audit-stop.js';
import {judgeExit, outputOf, parseChildOutput} from './child-output.js';
import type {Effects} from './effects.js';
import {instructionsFor} from './instructions.js';
import {agentDefinitionArgument} from './machinery.js';
import {recordedModel} from './model-name.js';
import {ownSpend, usageBuckets} from './model-usage.js';
import type {ModelCallRecord} from './state.js';
import {appendEvent} from './state.js';
import type {ChildRegistry} from './supervise.js';
import {DEADLINE_EXIT_CODE, superviseChild} from './supervise.js';
import {setAsideStrayFiles, snapshotTree} from './tree-check.js';

/**
 * What runs beside a reading call. It may write to the tree for a moment, so
 * the tree after the call is compared with how it stood before this started,
 * and a changed one is compared once more after this settles. It must never
 * wait on the call.
 */
export type Beside = {
  /** The files it writes in the audit folder, which the PR review's guard must not take for the reviewer's. */
  files?: readonly string[];
  /**
   * Whether its failure says it changed the tree itself, so the call keeps its
   * own answer instead of parking for that change.
   */
  isOwnTreeChange?: (failure: unknown) => boolean;
  settled: Promise<unknown>;
  /** `snapshotTree` from before it started. */
  treeBefore: string;
};

export type CallResult = {
  /** Set when a call that was stopped, or ended with no result, left a process running, or when that could not be ruled out. */
  hasSurvivors?: boolean;
  /** Set when the child printed no result: it was stopped, died partway or exited 0 without one. */
  isCutOff?: boolean;
  isOk: boolean;
  isRateLimited: boolean;
  /** Set when this is the second try of a call whose first one failed (`callWithRetry`): its caller makes no other. */
  isRetried?: boolean;
  /** Set when the call was stopped at its deadline, or for writing nothing, before it printed a successful result. */
  isTimedOut?: boolean;
  /** When the limit that refused the call ends, in milliseconds since the epoch, if the call was told. */
  limitResetsAt?: number;
  record: ModelCallRecord;
  result: string;
  structured: unknown;
};

export type CallSpec = {
  agent?: string;
  beside?: Beside;
  /** Deadline in seconds; `deadlineSecondsFor` gives the per-kind default. */
  deadlineSeconds: number;
  /** Set on a caller's own second try, which is never tried again. */
  isFinalTry?: boolean;
  jsonSchema?: object;
  /** The log label: review, distiller, fixer, ... */
  kind: string;
  /** The step's display name; the progress status shows its stage part (`stageOf`). */
  label: string;
  model?: string;
  /** Set when the caller itself tries again a call that ran out of time or died with no result. */
  ownsTimeoutRetry?: boolean;
  /**
   * Undoes what a failed first try left behind and returns the second try's
   * prompt. Every call that writes to the tree needs one.
   */
  prepareRetry?: () => string;
  prompt: string;
  /** A session id to continue, for a fixer or writer continuation. */
  resume?: string;
  shape: CallShape;
  /** The file stem under `calls/`, unique per call in one audit. */
  step: string;
  tools?: string;
  /**
   * `snapshotTree` of the tree a reading call must leave, taken once for
   * both tries of a call, or for all the calls that run together. By default
   * the call takes its own.
   */
  treeBefore?: string;
};

/** The settings and instructions files every child shape draws on. */
export type ChildFiles = Pick<
  ModelContext,
  | 'auditFolder'
  | 'instructionsFile'
  | 'readOnlySettingsFile'
  | 'rootInstructionsFile'
  | 'writeSettingsFile'
>;

export type ModelContext = {
  auditFolder: string;
  children: ChildRegistry;
  effects: Effects;
  /** The merge base's CLAUDE.md files and the rules that apply, appended to a child's prompt. */
  instructionsFile?: string;
  /** The merge-base copy of the trusted machinery, where agent definitions load from. */
  machineryRoot: string;
  /** Whether a published reason may name a file; absent, none may. */
  mayNameFiles?: () => boolean;
  /** Told of each call's record before the tree check can park the audit. */
  onRecord?: (record: ModelCallRecord) => void;
  /** The read-only rows from `print_child_settings` over the base's settings. */
  readOnlySettingsFile: string;
  /** The audited worktree: every child's cwd. */
  root: string;
  /** `instructionsFile` without any app's own, for the kinds `instructionsFor` picks. */
  rootInstructionsFile?: string;
  /** The base's project settings, for the children that write. */
  writeSettingsFile: string;
};

/** The child shapes: what a call may touch decides its flags. */
type CallShape = 'agentRead' | 'agentWrite' | 'readOnly';

const TREE_CHANGED = 'a read-only step changed the tree';

// The default is a chosen bound, not a measured one. Most calls under it read
// and reason only, but some, such as the PR review, run commands too. Fix steps
// edit, run tests and re-run the gate, so they get twice the default.
const FIX_DEADLINE_SECONDS = 1800;
const DEFAULT_DEADLINE_SECONDS = 900;
const FIX_KINDS = new Set(['fixer', 'security-writer']);

/**
 * The review child's deadline: twice the longer of the 271 second
 * whole-branch capture and the 9 minute whole-tree benchmark. The review's
 * cost grows with the diff, and a kill at this bound costs the attempt, not
 * the branch.
 */
const REVIEW_TIMEOUT_SECONDS = 1080;

/**
 * How long a call that streams may write nothing before it counts as hung. One
 * command can hold a call for ten minutes, Claude Code's own limit, and a
 * version that prints no progress meanwhile is silent for all of them.
 */
export const SILENCE_LIMIT_SECONDS = 720;

/**
 * The oldest `claude` the audit runs on: `--max-findings` and the
 * tool-registration fix for a restricted launch both shipped by this version.
 */
export const CLAUDE_VERSION_FLOOR = '2.1.296';

/** The deadline for one call kind, in seconds. */
export const deadlineSecondsFor = (kind: string): number => {
  if (kind === 'review') return REVIEW_TIMEOUT_SECONDS;

  return FIX_KINDS.has(kind) ? FIX_DEADLINE_SECONDS : DEFAULT_DEADLINE_SECONDS;
};

const versionParts = (version: string): number[] =>
  (/\d+(?:\.\d+)*/.exec(version)?.[0] ?? '')
    .split('.')
    .filter((part) => part !== '')
    .map(Number);

/** True when `claude --version` output is at or above `floor`. */
export const isVersionAtLeast = (version: string, floor: string): boolean => {
  const have = versionParts(version);
  const need = versionParts(floor);

  if (have.length === 0 || need.length === 0) return false;

  for (const [index, element] of need.entries()) {
    const difference = (have[index] ?? 0) - element;

    if (difference !== 0) return difference > 0;
  }

  return true;
};

/**
 * The shape's flags, after the shared `-p <prompt>` head. Every shape loads
 * user setting sources only, so nothing the audited branch adds to its
 * project instructions, settings or hooks reaches a child; the base's copies
 * come in through `--settings` and the instructions file.
 */
export const shapeArguments = (spec: CallSpec, files: ChildFiles): string[] => {
  const {auditFolder, readOnlySettingsFile, writeSettingsFile} = files;
  const instructionsFile = instructionsFor(spec.kind, files);
  // The audit folder holds the brief and the distiller's input. It sits in
  // the main checkout, outside an audited worktree, and `--restricted` and
  // `dontAsk` confine file tools to the working directories, so without it a
  // worktree audit reads no requirements.
  const argv: string[] = [
    '--setting-sources',
    'user',
    '--add-dir',
    auditFolder,
  ];

  if (instructionsFile !== undefined) {
    argv.push('--append-system-prompt-file', instructionsFile);
  }

  if (spec.model !== undefined) argv.push('--model', spec.model);
  if (spec.agent !== undefined) argv.push('--agent', spec.agent);
  if (spec.resume !== undefined) argv.push('--resume', spec.resume);

  if (spec.jsonSchema !== undefined) {
    // Zod's draft 2020-12 `$schema` key makes the CLI refuse the whole
    // schema: it resolves no meta-schema by that URI.
    const schema = Object.fromEntries(
      Object.entries(spec.jsonSchema).filter(([key]) => key !== '$schema')
    );

    argv.push('--json-schema', JSON.stringify(schema));
  }

  if (spec.shape === 'readOnly') {
    argv.push(
      '--permission-mode',
      'dontAsk',
      '--restricted',
      '--tools',
      'Read,Grep,Glob,Bash',
      '--settings',
      readOnlySettingsFile
    );

    return argv;
  }

  if (spec.shape === 'agentRead') {
    argv.push(
      '--permission-mode',
      'dontAsk',
      '--settings',
      readOnlySettingsFile
    );
  } else {
    argv.push(
      '--permission-mode',
      'bypassPermissions',
      '--settings',
      writeSettingsFile
    );
  }

  if (spec.tools !== undefined) argv.push('--tools', spec.tools);

  return argv;
};

/** One supervised model call, its files under `calls/<step>.*`. */
export const callModel = async (
  context: ModelContext,
  spec: CallSpec
): Promise<CallResult> => {
  const {auditFolder, effects, machineryRoot, root} = context;
  const base = path.join(auditFolder, 'calls', spec.step);
  const isReading = spec.shape !== 'agentWrite';
  const before =
    isReading ?
      (spec.treeBefore ??
      spec.beside?.treeBefore ??
      snapshotTree(effects, root))
    : '';
  const started = effects.now().getTime();

  effects.mkdir(path.dirname(base));
  effects.writeFile(`${base}.prompt.txt`, spec.prompt);

  const printing = outputOf(spec.kind);
  // A call stopped before it prints names no session, yet its transcript still
  // reaches the usage ledger. The CLI takes no chosen id on a resume.
  const newSessionId = spec.resume === undefined ? randomUUID() : undefined;
  const argv = [
    '-p',
    spec.prompt,
    ...printing.argv,
    '--strict-mcp-config',
    ...(newSessionId === undefined ? [] : ['--session-id', newSessionId]),
    ...shapeArguments(spec, context),
    ...(spec.agent === undefined ?
      []
    : [
        '--agents',
        agentDefinitionArgument(effects, {
          machineryRoot,
          name: spec.agent,
        }),
      ]),
  ];
  const outputFile = `${base}.out.json`;
  const stopped = {isSilent: false, survivors: new Set<number>()};
  const exitCode = await superviseChild(
    {
      ...context,
      hasResult: () => !parseChildOutput(effects.readFile(outputFile)).isCutOff,
      ...(printing.isStreamed && {
        silence: {
          onStop: () => {
            stopped.isSilent = true;
          },
          seconds: SILENCE_LIMIT_SECONDS,
          written: () => effects.readFile(outputFile)?.length ?? 0,
        },
      }),
      survivors: stopped.survivors,
    },
    (callEnvironment) =>
      effects.spawnDetached({
        args: argv,
        command: 'claude',
        cwd: root,
        env: {
          ...process.env,
          ...callEnvironment,
          // Calls almost never pause for 5 minutes between requests, and a
          // 1-hour cache write, the default on a subscription, costs more. A
          // lifetime in the user's settings would beat
          // CLAUDE_CODE_PROMPT_CACHE_TTL set here.
          FORCE_PROMPT_CACHING_5M: '1',
          GAIA_AUDIT_CHILD: '1',
        },
        stderrFile: `${base}.stderr.txt`,
        stdoutFile: outputFile,
      }),
    spec.deadlineSeconds
  );
  const printed = effects.readFile(outputFile);
  const output = parseChildOutput(printed);
  const sessionId = output.session_id ?? '';
  const record: ModelCallRecord = {
    ...ownSpend(
      context,
      {
        cliCostUsd: output.total_cost_usd ?? 0,
        usageByModel: usageBuckets(output.modelUsage),
      },
      {resumed: spec.resume, sessionId}
    ),
    exitCode,
    kind: spec.kind,
    label: spec.label,
    model: recordedModel(spec),
    sessionId,
    ...(output.session_id === undefined &&
      newSessionId !== undefined && {unreportedSessionId: newSessionId}),
    step: spec.step,
    wallSeconds: Math.round((effects.now().getTime() - started) / 1000),
  };

  appendEvent(effects, auditFolder, {
    ...record,
    callKind: record.kind,
    kind: 'model-call',
    ...(stopped.isSilent && {isSilent: true}),
  });
  context.onRecord?.(record);

  const isTreeChanged = (): boolean =>
    isReading && snapshotTree(effects, root) !== before;
  let isChanged = isTreeChanged();
  // A failed call beside this one stops the audit whatever happens here.
  let isRetryUseful = true;

  if (isChanged && spec.beside !== undefined) {
    const [beside] = await Promise.allSettled([spec.beside.settled]);

    isRetryUseful = beside.status === 'fulfilled';
    isChanged =
      !(
        beside.status === 'rejected' &&
        spec.beside.isOwnTreeChange?.(beside.reason) === true
      ) && isTreeChanged();
  }

  if (isChanged) {
    throw Object.assign(unfinishedPark(TREE_CHANGED), {
      isStrayFilesOnly:
        isRetryUseful && setAsideStrayFiles(context, {before, step: spec.step}),
    });
  }

  return {
    ...judgeExit(output, {
      exitCode,
      isStopped: exitCode === DEADLINE_EXIT_CODE,
      printed,
    }),
    hasSurvivors: stopped.survivors.size > 0,
    record,
    result: typeof output.result === 'string' ? output.result : '',
    structured: output.structured_output,
  };
};

/**
 * Reads `.gaia/audit/prompts/<name>.md` from the trusted machinery copy and
 * fills each `{{KEY}}`. A placeholder left unfilled throws: a prompt that
 * names a value the driver never supplies would send the model a literal
 * `{{KEY}}`.
 */
export const readPrompt = (
  {effects, machineryRoot}: {effects: Effects; machineryRoot: string},
  name: string,
  values: Readonly<Record<string, string>>
): string => {
  const file = path.join(machineryRoot, '.gaia/audit/prompts', `${name}.md`);
  const template = effects.readFile(file);

  if (template === undefined) {
    throw new Error(`cannot read the ${name} prompt`);
  }

  // Checked on the template, not the result: a filled value may itself
  // contain braces.
  const missing = [...template.matchAll(/\{\{([A-Z_]+)\}\}/g)].find(
    ([, key]) => key === undefined || !(key in values)
  );

  if (missing !== undefined) {
    throw new Error(`the ${name} prompt needs a value for ${missing[1]}`);
  }

  return template.replaceAll(
    /\{\{([A-Z_]+)\}\}/g,
    (_whole, key: string) => values[key] ?? ''
  );
};
