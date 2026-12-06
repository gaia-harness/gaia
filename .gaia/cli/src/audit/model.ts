/**
 * Every model call the audit makes: one `claude -p` child per call, in its own
 * process group, under a deadline, with `GAIA_AUDIT_CHILD=1` so it cannot park
 * the run (`.gaia/scripts/autonomy-park.sh` refuses any caller carrying it).
 * Never set that variable for an in-process subagent, which shares the
 * driver's environment.
 */
import path from 'node:path';
import type {Effects} from './effects.js';
import {baseProjectSettings, mergeSettings} from './isolation.js';
import {agentDefinitionArgument} from './machinery.js';
import type {ModelCallRecord, TokenBuckets} from './state.js';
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
  'instructionsFile' | 'readOnlySettingsFile' | 'writeSettingsFile'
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
 * a rate limit or a signal to the driver.
 */
export class AuditStop extends Error {
  constructor(
    readonly verdict: 'interrupted' | 'parked',
    message: string
  ) {
    super(message);
  }
}

// Fix steps edit, run tests and re-run the gate, so they get twice the
// default; every other non-review call reads and reasons only.
const FIX_DEADLINE_SECONDS = 1800;
const DEFAULT_DEADLINE_SECONDS = 900;
const FIX_KINDS = new Set(['fixer', 'security-writer']);

// The one owned pattern for a child that stopped on a rate or usage limit.
const RATE_LIMIT_PATTERN =
  /rate[ _-]?limit|usage limit|\b429\b|overloaded_error/i;

const REVIEW_SCRIPT = '.gaia/scripts/audit-code-review.sh';

/**
 * Reads `NAME=value` from the review script, which owns the review child's
 * version floor and deadline until the script is retired.
 */
export const readReviewConstant = (
  effects: Effects,
  root: string,
  name: 'REVIEW_TIMEOUT_SECONDS' | 'REVIEW_VERSION_FLOOR'
): string | undefined => {
  const text = effects.readFile(path.join(root, REVIEW_SCRIPT));
  const match = new RegExp(`^${name}=([0-9.]+)$`, 'm').exec(text ?? '');

  return match?.[1];
};

/** The deadline for one call kind, in seconds. */
export const deadlineSecondsFor = (
  kind: string,
  reviewTimeoutSeconds: number
): number => {
  if (kind === 'review') return reviewTimeoutSeconds;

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
  const {instructionsFile, readOnlySettingsFile, writeSettingsFile} = files;
  const argv: string[] = ['--setting-sources', 'user'];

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

type ModelUsageEntry = {
  cacheCreationEphemeral1hInputTokens?: number;
  cacheCreationEphemeral5mInputTokens?: number;
  cacheCreationInputTokens?: number;
  cacheReadInputTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
};

/** The child's per-model usage in the usage ledger's bucket names. */
export const usageBuckets = (
  modelUsage: unknown
): Record<string, TokenBuckets> => {
  if (modelUsage === null || typeof modelUsage !== 'object') return {};

  return Object.fromEntries(
    Object.entries(modelUsage as Record<string, ModelUsageEntry>).map(
      ([model, entry]) => {
        const oneHour = entry.cacheCreationEphemeral1hInputTokens ?? 0;
        const fiveMinutes =
          entry.cacheCreationEphemeral5mInputTokens ??
          (entry.cacheCreationInputTokens ?? 0) - oneHour;

        return [
          model,
          {
            cache_read: entry.cacheReadInputTokens ?? 0,
            cache_write_1h: oneHour,
            cache_write_5m: fiveMinutes,
            fresh_input: entry.inputTokens ?? 0,
            output: entry.outputTokens ?? 0,
          },
        ];
      }
    )
  );
};

type ChildOutput = {
  is_error?: boolean;
  modelUsage?: unknown;
  result?: unknown;
  session_id?: string;
  structured_output?: unknown;
  total_cost_usd?: number;
};

const parseChildOutput = (text: string | undefined): ChildOutput => {
  try {
    const parsed: unknown = JSON.parse(text ?? '');

    return parsed !== null && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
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
    throw new AuditStop('parked', 'a read-only step changed the tree');
  }

  const isError = exitCode !== 0 || output.is_error === true;

  return {
    isOk: !isError,
    isRateLimited: isError && RATE_LIMIT_PATTERN.test(result),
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

/**
 * Writes the read-only child settings from `print_child_settings`, the single
 * owner of the read-only allow rows and the guard hook.
 */
export const writeReadOnlySettings = (
  effects: Effects,
  {
    auditFolder,
    machineryRoot,
    root,
  }: {auditFolder: string; machineryRoot: string; root: string}
): string => {
  const library = path.join(
    machineryRoot,
    '.gaia/scripts/audit-code-review-child.sh'
  );
  const guard = path.join(
    machineryRoot,
    '.gaia/scripts/audit-code-review-guard.sh'
  );
  const attempt = path.join(auditFolder, 'read-only-attempt');
  const settingsFile = path.join(auditFolder, 'read-only-settings.json');

  effects.mkdir(attempt);

  const printed = effects.run('bash', [
    '-c',
    '. "$1" && print_child_settings "$2" "$3" "$4"',
    'print-child-settings',
    library,
    root,
    attempt,
    guard,
  ]);

  if (printed.exitCode !== 0 || printed.stdout.trim() === '') {
    throw new Error(
      `could not print the read-only child settings: ${printed.stderr.trim()}`
    );
  }

  effects.writeFile(
    settingsFile,
    `${JSON.stringify(
      mergeSettings(
        baseProjectSettings(effects, machineryRoot),
        JSON.parse(printed.stdout) as Record<string, unknown>
      ),
      undefined,
      2
    )}\n`
  );

  return settingsFile;
};
