/**
 * Every model call the audit makes: one `claude -p` child per call, in its own
 * process group, under a deadline, with `GAIA_AUDIT_CHILD=1` so it cannot park
 * the run (`.gaia/scripts/autonomy-park.sh` refuses any caller carrying it).
 * Never set that variable for an in-process subagent, which shares the
 * driver's environment.
 */
import path from 'node:path';
import type {Effects} from './effects.js';
import {agentDefinitionArgument} from './machinery.js';
import {usageBuckets} from './model-usage.js';
import type {Finding, ModelCallRecord} from './state.js';
import {appendEvent} from './state.js';
import type {ChildRegistry} from './supervise.js';
import {superviseChild} from './supervise.js';

export type CallResult = {
  isOk: boolean;
  isRateLimited: boolean;
  record: ModelCallRecord;
  result: string;
  structured: unknown;
};

export type CallSpec = {
  agent?: string;
  /** Deadline in seconds; `deadlineSecondsFor` gives the per-kind default. */
  deadlineSeconds: number;
  jsonSchema?: object;
  /** The log label: review, distiller, fixer, ... */
  kind: string;
  /** The step's display name; the progress status shows its stage part (`stageOf`). */
  label: string;
  model?: string;
  prompt: string;
  /** A session id to continue, for a fixer or writer continuation. */
  resume?: string;
  shape: CallShape;
  /** The file stem under `calls/`, unique per call in one audit. */
  step: string;
  tools?: string;
};

/** The settings and instructions files every child shape draws on. */
export type ChildFiles = Pick<
  ModelContext,
  | 'auditFolder'
  | 'instructionsFile'
  | 'readOnlySettingsFile'
  | 'writeSettingsFile'
>;

export type ModelContext = {
  auditFolder: string;
  children: ChildRegistry;
  effects: Effects;
  /** The merge base's CLAUDE.md and rules, appended to every child's prompt. */
  instructionsFile?: string;
  /** The merge-base copy of the trusted machinery, where agent definitions load from. */
  machineryRoot: string;
  /** Told of each call's record before the tree check can park the audit. */
  onRecord?: (record: ModelCallRecord) => void;
  /** The read-only rows from `print_child_settings` over the base's settings. */
  readOnlySettingsFile: string;
  /** The audited worktree: every child's cwd. */
  root: string;
  /** The base's project settings, for the children that write. */
  writeSettingsFile: string;
};

/** The child shapes: what a call may touch decides its flags. */
type CallShape = 'agentRead' | 'agentWrite' | 'readOnly';

/**
 * Thrown to stop the audit: `parked` with a park reason, or `interrupted` by
 * a rate limit or a signal to the driver. A park that stopped on findings
 * names them, so a person can accept each as by design. `isUnfinishedOnly`
 * marks a park whose reason does not itself block the merge; on any other the
 * summary comment never says nothing does. `isReasonShown` marks one whose
 * reason the comment gives beside its findings.
 */
export class AuditStop extends Error {
  readonly isReasonShown: boolean = false;

  readonly isUnfinishedOnly: boolean = false;

  constructor(
    readonly verdict: 'interrupted' | 'parked',
    message: string,
    readonly stopping: readonly Finding[] = []
  ) {
    super(message);
  }
}

/** A park on no finding, for a reason that kept the audit from finishing and does not itself block the merge. */
export const unfinishedPark = (reason: string): AuditStop =>
  Object.assign(new AuditStop('parked', reason), {isUnfinishedOnly: true});

/** A park on findings whose reason says what their rows cannot. It is published, so it never describes a security finding. */
export const explainedPark = (
  reason: string,
  stopping: readonly Finding[]
): AuditStop =>
  Object.assign(new AuditStop('parked', reason, stopping), {
    isReasonShown: true,
  });

// Fix steps edit, run tests and re-run the gate, so they get twice the
// default; every other non-review call reads and reasons only.
const FIX_DEADLINE_SECONDS = 1800;
const DEFAULT_DEADLINE_SECONDS = 900;
const FIX_KINDS = new Set(['fixer', 'security-writer']);

const LIMIT_PATTERN =
  /rate[ _-]?limit|usage limit|hit your (?:[\w-]+ )?limit|\b429\b/i;
const OVERLOAD_ERROR = 'overloaded_error';

/**
 * The review child's deadline: twice the longer of the 271 second
 * whole-branch capture and the 9 minute whole-tree benchmark. The review's
 * cost grows with the diff, and a kill at this bound costs the attempt, not
 * the branch.
 */
const REVIEW_TIMEOUT_SECONDS = 1080;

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
  const {
    auditFolder,
    instructionsFile,
    readOnlySettingsFile,
    writeSettingsFile,
  } = files;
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

type ChildOutput = {
  api_error?: unknown;
  api_error_status?: unknown;
  api_error_type?: unknown;
  is_error?: boolean;
  modelUsage?: unknown;
  result?: unknown;
  session_id?: string;
  structured_output?: unknown;
  total_cost_usd?: number;
};

/** A child's `--output-format json` result; unreadable text reads as an empty one. */
export const parseChildOutput = (text: string | undefined): ChildOutput => {
  try {
    const parsed: unknown = JSON.parse(text ?? '');

    return parsed !== null && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
};

/**
 * What refused a failed child: a rate or usage limit, an overloaded API, or
 * neither. The API error fields decide when the output has any; its text
 * decides only without them, since another error's text can mention a limit.
 */
export const refusalOf = ({
  api_error: error,
  api_error_status: status,
  api_error_type: type,
  result,
}: ChildOutput): 'limit' | 'overload' | undefined => {
  const hasFields = [error, status, type].some(
    (field) => (field ?? null) !== null
  );
  const text = !hasFields && typeof result === 'string' ? result : '';

  if (type === OVERLOAD_ERROR || text.includes(OVERLOAD_ERROR)) {
    return 'overload';
  }

  return (
      status === 429 ||
        type === 'rate_limit_error' ||
        error === 'usage_limit_reached' ||
        LIMIT_PATTERN.test(text)
    ) ?
      'limit'
    : undefined;
};

/**
 * Branch, HEAD, tree and porcelain: a read-only call must leave all four.
 * `untracked: 'no'` leaves out untracked files, for a call allowed to run
 * tests that write their own output.
 */
export const snapshotTree = (
  effects: Effects,
  root: string,
  untracked: 'all' | 'no' = 'all'
): string =>
  [
    ['branch', '--show-current'],
    ['rev-parse', 'HEAD'],
    ['rev-parse', 'HEAD^{tree}'],
    ['status', '--porcelain', `--untracked-files=${untracked}`],
  ]
    .map((args) => effects.run('git', ['-C', root, ...args]).stdout)
    .join('\0');

/** One supervised model call, its files under `calls/<step>.*`. */
export const callModel = async (
  context: ModelContext,
  spec: CallSpec
): Promise<CallResult> => {
  const {auditFolder, effects, machineryRoot, root} = context;
  const base = path.join(auditFolder, 'calls', spec.step);
  const isReading = spec.shape !== 'agentWrite';
  const before = isReading ? snapshotTree(effects, root) : '';
  const started = effects.now().getTime();

  effects.mkdir(path.dirname(base));
  effects.writeFile(`${base}.prompt.txt`, spec.prompt);

  const argv = [
    '-p',
    spec.prompt,
    '--output-format',
    'json',
    '--strict-mcp-config',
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
  const exitCode = await superviseChild(
    context,
    () =>
      effects.spawnDetached({
        args: argv,
        command: 'claude',
        cwd: root,
        env: {...process.env, GAIA_AUDIT_CHILD: '1'},
        stderrFile: `${base}.stderr.txt`,
        stdoutFile: `${base}.out.json`,
      }),
    spec.deadlineSeconds
  );
  const output = parseChildOutput(effects.readFile(`${base}.out.json`));
  const result = typeof output.result === 'string' ? output.result : '';
  const record: ModelCallRecord = {
    cliCostUsd: output.total_cost_usd ?? 0,
    exitCode,
    kind: spec.kind,
    label: spec.label,
    model: spec.model ?? (spec.agent ? `agent:${spec.agent}` : 'default'),
    sessionId: output.session_id ?? '',
    step: spec.step,
    usageByModel: usageBuckets(output.modelUsage),
    wallSeconds: Math.round((effects.now().getTime() - started) / 1000),
  };

  appendEvent(effects, auditFolder, {
    ...record,
    callKind: record.kind,
    kind: 'model-call',
  });
  context.onRecord?.(record);

  if (isReading && snapshotTree(effects, root) !== before) {
    throw unfinishedPark('a read-only step changed the tree');
  }

  const isError = exitCode !== 0 || output.is_error === true;

  return {
    isOk: !isError,
    isRateLimited: isError && refusalOf(output) !== undefined,
    record,
    result,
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
