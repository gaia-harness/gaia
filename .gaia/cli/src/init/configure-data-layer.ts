/**
 * `gaia init configure-data-layer [--casing <c>] [--query <bool>] [--layer <f>]`
 * handler.
 *
 * Codifies the data-layer questions of `/gaia-init` Step 2, and also serves a
 * later rerun after init has finalized (for example `--query true` to add
 * TanStack Query to an existing project), when no orchestrating skill exists.
 *
 *   --query true     Pins TanStack Query in `package.json`, writes the Query
 *                    runtime files, and makes one anchored edit each in
 *                    `app/state/index.tsx`, `.storybook/preview.ts`,
 *                    `vite.config.ts`, and `vitest.config.ts`.
 *   --casing snake   Sets `isSnakeCaseEnabled: true` on the domain layer's
 *                    `create()` call.
 *
 * Additive and idempotent: `--query false` and `--casing camel` change
 * nothing, and each edit is skipped when its result is already in the file.
 * Every edit is planned and anchor-checked in memory before any file is
 * written, so a missing anchor leaves the tree untouched. This step never runs
 * pnpm; it reports what to run next.
 *
 * Stdout: one JSON line, `{changed, next}`. Exit codes: see HELP_TEXT.
 */
import path from 'node:path';
import {EXIT_CODES} from '../exit.js';
import {ensureDir} from '../scaffold/fs.js';
import {resolveLayer} from '../scaffold/layer.js';
import {structuredError} from '../stderr.js';
import {takeValue} from '../util/argv.js';
import {atomicWriteFileSync} from '../util/atomic-write.js';
import {resolveWebTarget} from '../util/package-target.js';
import {
  isAnchorMiss,
  planOptimizeDeps,
  planPackageJson,
  planPreview,
  planSnakeApi,
  planStateIndex,
  planTemplateFiles,
  queriesOnlyHints,
} from './configure-data-layer-plan.js';
import type {
  AnchorMiss,
  Plan,
  PlannedWrite,
} from './configure-data-layer-plan.js';
import {markStepCompleted} from './util/state.js';

const HELP_TEXT = `Usage: gaia init configure-data-layer [--casing <c>] [--query <bool>] [--layer <folder>]

  Configure the data layer from the user's answers. Also runnable after init
  has finalized, for example "--query true" to add TanStack Query later.
  Additive and idempotent: it never removes or reverts anything.

  Flags (at least one of --casing, --query is required):
    --casing <c>         API field casing: camel or snake.
                         Only "snake" changes a file (isSnakeCaseEnabled: true).
    --query <bool>       "true" pins TanStack Query and wires its runtime.
    --layer <folder>     Domain-layer folder under app/services/ (needed only
                         for --casing snake when there is not exactly one).

  This is the one init step that writes to stdout: a single JSON line,
  {"changed": [<paths>], "next": [<commands to run>]}. It never runs pnpm.

  Exit codes:
    0  success (one JSON line on stdout)
    1  user-correctable error (bad flags, missing anchor; nothing written)
    2  unexpected (filesystem failure)
    30 the package registry (.gaia/packages.json) cannot resolve the frontend
       package
`;

const HELP_TOKENS = new Set(['--help', '-h', 'help']);
const UNEXPECTED_EXIT = 2;
const STEP_NAME = 'configure-data-layer';
const SUBCOMMAND = 'init configure-data-layer';

const CASINGS = ['camel', 'snake'] as const;

type Casing = (typeof CASINGS)[number];

type FlagParseResult = {flags: Flags; ok: true} | {message: string; ok: false};

type Flags = {
  casing: Casing | null;
  layer: null | string;
  query: boolean | null;
};

type FlagStep =
  {message: string; ok: false} | {ok: true; patch: Partial<Flags>};

const isCasing = (value: string): value is Casing =>
  (CASINGS as readonly string[]).includes(value);

const readCasing = (value: string): FlagStep =>
  isCasing(value) ?
    {ok: true, patch: {casing: value}}
  : {
      message: `--casing must be one of ${CASINGS.join(', ')}`,
      ok: false,
    };

const readQuery = (value: string): FlagStep => {
  if (value === 'true') return {ok: true, patch: {query: true}};

  if (value === 'false') return {ok: true, patch: {query: false}};

  return {message: '--query must be "true" or "false"', ok: false};
};

const FLAG_READERS = new Map<string, (value: string) => FlagStep>([
  ['--casing', readCasing],
  ['--layer', (value) => ({ok: true, patch: {layer: value}})],
  ['--query', readQuery],
]);

const parseFlags = (argv: readonly string[]): FlagParseResult => {
  const flags: Flags = {casing: null, layer: null, query: null};

  for (let index = 0; index < argv.length; index += 2) {
    const token = argv[index] ?? '';
    const reader = FLAG_READERS.get(token);

    if (reader === undefined) {
      return {message: `unknown flag: ${token}`, ok: false};
    }

    const taken = takeValue(argv, index + 1, token);

    if (!taken.ok) return taken;
    const step = reader(taken.value);

    if (!step.ok) return step;
    Object.assign(flags, step.patch);
  }

  if (flags.casing === null && flags.query === null) {
    return {
      message: 'at least one of --casing, --query is required',
      ok: false,
    };
  }

  return {flags, ok: true};
};

type PlanResult =
  {miss: AnchorMiss; ok: false} | {ok: true; writes: PlannedWrite[]};

const collect = (plans: readonly Plan[]): PlanResult => {
  const writes: PlannedWrite[] = [];

  for (const plan of plans) {
    if (isAnchorMiss(plan)) return {miss: plan, ok: false};

    if (plan !== null) writes.push(plan);
  }

  return {ok: true, writes};
};

const planQueryOn = (packageDir: string): Plan[] => [
  planPackageJson(packageDir),
  planStateIndex(packageDir),
  planPreview(packageDir),
  planOptimizeDeps(packageDir, 'vite.config.ts'),
  planOptimizeDeps(packageDir, 'vitest.config.ts'),
  ...planTemplateFiles(packageDir),
];

type RunOptions = {
  cwd?: string;
};

const fail = (code: string, message: string): number => {
  structuredError({code, message, subcommand: SUBCOMMAND});

  return EXIT_CODES.UNKNOWN_SUBCOMMAND;
};

const resolveSnakePlan = (
  packageDir: string,
  layer: null | string
): {error: string} | {plan: Plan} => {
  const resolved = resolveLayer(packageDir, layer ?? undefined);

  if ('error' in resolved) return resolved;

  return {plan: planSnakeApi(packageDir, resolved.layer)};
};

const buildResult = (
  flags: Flags,
  packageDir: string
): {code: string; error: string} | {next: string[]; writes: PlannedWrite[]} => {
  const plans: Plan[] = [];

  if (flags.casing === 'snake') {
    const snake = resolveSnakePlan(packageDir, flags.layer);

    if ('error' in snake) {
      return {code: 'invalid_arguments', error: snake.error};
    }

    plans.push(snake.plan);
  }

  if (flags.query === true) plans.push(...planQueryOn(packageDir));

  const collected = collect(plans);

  if (!collected.ok) {
    return {code: 'data_layer_anchor_missing', error: collected.miss.message};
  }

  const {writes} = collected;
  const packageFile = path.join(packageDir, 'package.json');
  const next: string[] = [];

  if (writes.some((write) => write.file === packageFile)) {
    next.push('pnpm install');
  }

  if (flags.query === true) next.push(...queriesOnlyHints(packageDir));

  return {next, writes};
};

export const run = (
  argv: readonly string[],
  options: RunOptions = {}
): number => {
  const [first] = argv;

  if (first !== undefined && HELP_TOKENS.has(first)) {
    process.stdout.write(HELP_TEXT);

    return EXIT_CODES.OK;
  }

  const parsed = parseFlags(argv);

  if (!parsed.ok) return fail('invalid_arguments', parsed.message);

  const cwd = options.cwd ?? process.cwd();
  const target = resolveWebTarget(cwd);

  if (!target.ok) {
    structuredError({
      code: 'gaia_packages',
      message: target.message,
      subcommand: SUBCOMMAND,
    });

    return EXIT_CODES.CONFIG_INVALID;
  }

  const built = buildResult(parsed.flags, target.packageDir);

  if ('error' in built) return fail(built.code, built.error);

  try {
    for (const write of built.writes) {
      ensureDir(path.dirname(write.file));
      atomicWriteFileSync(write.file, write.content);
    }

    markStepCompleted(cwd, STEP_NAME, {
      casing: parsed.flags.casing,
      layer: parsed.flags.layer,
      query: parsed.flags.query,
    });
  } catch (error) {
    structuredError({
      code: 'configure_data_layer_failed',
      message: error instanceof Error ? error.message : String(error),
      subcommand: SUBCOMMAND,
    });

    return UNEXPECTED_EXIT;
  }

  const changed = built.writes
    .map((write) => path.relative(target.repoRoot, write.file))
    .toSorted((a, b) => a.localeCompare(b));

  process.stdout.write(`${JSON.stringify({changed, next: built.next})}\n`);

  return EXIT_CODES.OK;
};
