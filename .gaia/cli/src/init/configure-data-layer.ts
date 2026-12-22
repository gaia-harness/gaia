/**
 * `gaia init configure-data-layer --query <bool>` handler.
 *
 * Codifies the TanStack Query question of `/gaia-init` Step 2, and also serves a
 * later rerun after init has finalized (for example `--query true` to add
 * TanStack Query to an existing project), when no orchestrating skill exists.
 *
 *   --query true     Pins TanStack Query in `package.json`, writes the Query
 *                    runtime files, and makes one anchored edit each in
 *                    `app/state/index.tsx`, `.storybook/preview.ts`,
 *                    `vite.config.ts`, and `vitest.config.ts`.
 *
 * Additive and idempotent: `--query false` changes nothing, and each edit is
 * skipped when its result is already in the file.
 * Every edit is planned and anchor-checked in memory before any file is
 * written, so a missing anchor leaves the tree untouched. This step never runs
 * pnpm; it reports what to run next.
 *
 * Stdout: one JSON line, `{changed, next}`. Exit codes: see HELP_TEXT.
 */
import path from 'node:path';
import {EXIT_CODES} from '../exit.js';
import {ensureDir} from '../scaffold/fs.js';
import {structuredError} from '../stderr.js';
import {takeValue} from '../util/argv.js';
import {atomicWriteFileSync} from '../util/atomic-write.js';
import {resolveWebTarget} from '../util/package-target.js';
import {
  isAnchorMiss,
  planOptimizeDeps,
  planPackageJson,
  planPreview,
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

const HELP_TEXT = `Usage: gaia init configure-data-layer --query <bool>

  Configure the data layer from the user's answer. Also runnable after init
  has finalized, for example "--query true" to add TanStack Query later.
  Additive and idempotent: it never removes or reverts anything.

  Flags:
    --query <bool>       Required. "true" pins TanStack Query and wires its
                         runtime; "false" changes nothing.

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

type FlagParseResult =
  {message: string; ok: false} | {ok: true; query: boolean};

const parseFlags = (argv: readonly string[]): FlagParseResult => {
  let query: string | undefined;

  for (let index = 0; index < argv.length; index += 2) {
    const token = argv[index] ?? '';

    if (token !== '--query') {
      return {message: `unknown flag: ${token}`, ok: false};
    }

    const taken = takeValue(argv, index + 1, token);

    if (!taken.ok) return taken;
    query = taken.value;
  }

  if (query === undefined) return {message: '--query is required', ok: false};

  if (query !== 'true' && query !== 'false') {
    return {message: '--query must be "true" or "false"', ok: false};
  }

  return {ok: true, query: query === 'true'};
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

const buildResult = (
  isQueryEnabled: boolean,
  packageDir: string
): {error: string} | {next: string[]; writes: PlannedWrite[]} => {
  const collected = collect(isQueryEnabled ? planQueryOn(packageDir) : []);

  if (!collected.ok) {
    return {error: collected.miss.message};
  }

  const {writes} = collected;
  const packageFile = path.join(packageDir, 'package.json');
  const next: string[] = [];

  if (writes.some((write) => write.file === packageFile)) {
    next.push('pnpm install');
  }

  if (isQueryEnabled) next.push(...queriesOnlyHints(packageDir));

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

  const built = buildResult(parsed.query, target.packageDir);

  if ('error' in built) return fail('data_layer_anchor_missing', built.error);

  try {
    for (const write of built.writes) {
      ensureDir(path.dirname(write.file));
      atomicWriteFileSync(write.file, write.content);
    }

    markStepCompleted(cwd, STEP_NAME, {
      query: parsed.query,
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
