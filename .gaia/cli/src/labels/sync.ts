import {EXIT_CODES} from '../exit.js';
import type {
  LabelAudience,
  LabelFeature,
  LabelRegistry,
} from '../schemas/labels.js';
import {structuredError} from '../stderr.js';
import {resolveRepoRoot} from '../util/repo-root.js';
/**
 * `gaia labels sync` reconciles a repository's labels against
 * `.gaia/labels.json`.
 *
 * `planSync` holds the whole decision table and is pure; `run` does all the
 * I/O around it.
 *
 * # Two contracts other files key on
 *
 * **Exit codes.** `0` on success AND on the degraded path, `1` on a real `gh`
 * failure, `2` on a usage or environment error. A caller cannot tell "sync did
 * the job" from "sync could not" by exit code alone, because degrading is a
 * success: `sync || gh label create` would never reach its fallback in exactly
 * the situation the fallback exists for. The degraded path therefore prints
 * the literal line `labels-sync: degraded, manual commands follow` on stdout
 * (on stderr under `--json`, which owns stdout), and a fallback keys on that
 * line rather than on the exit code. Which refusal degraded the run is a
 * second thing a caller cannot infer, and it changes what the manual list is:
 * `--json` carries it as `degradedAt`, and the plain path prints it.
 *
 * **Report versus write.** Several rows of the decision table report by
 * default and write only when the operator opts in. The action is planned
 * either way so the report names it, and `mutationFor` is the single place
 * that turns an action into a `gh` invocation. `drift-color` (operator wins,
 * `--adopt` overrides) and `prune` (never delete without `--prune-deprecated`)
 * both work this way, so "planned" never means "will be written".
 *
 * `rename` is the one write that carries a color under no flag at all. Nothing
 * here can tell a registry recolor from an operator's own, so a leftover on a
 * renamed entry would sit unreconciled indefinitely; the rename resolves that
 * ambiguity in the registry's favour. The cost is real and accepted: an
 * operator's recolor of the old name does not survive the rename.
 */
import {runGh} from '../util/run-process.js';
import {readRegistry, resolveAudience, resolveFeatures} from './registry.js';
import {EXIT_USAGE, parseArgs} from './sync-args.js';
import {enforceBlockedActions, EXIT_GH_FAILED, fetchLive} from './sync-live.js';
import {
  classifyGhResult,
  commandLine,
  describeAction,
  mutationFor,
} from './sync-mutation.js';
import {planSync} from './sync-plan.js';
import type {
  DegradeSource,
  SyncAction,
  SyncFlags,
  SyncPlan,
  SyncReport,
} from './sync-types.js';

const HELP_TEXT = `Usage: gaia labels sync [--repo <owner/name>] [--repo-root <path>] [--dry-run]
                        [--adopt] [--adopt-palette] [--prune-deprecated]
                        [--enforce-blocked] [--json]
                        [--audience adopter|maintainer] [--feature <key>]...

  Reconciles the target repository's labels against .gaia/labels.json.
  --repo defaults to the current repository (gh resolves it).
`;

const HELP_TOKENS = new Set(['--help', '-h', 'help']);

/** Printed verbatim when a scopeless token turns the plan into manual work. */
export const DEGRADED_LINE = 'labels-sync: degraded, manual commands follow';

/**
 * What the manual list is a list of, per refusal. A refused *read* leaves the
 * plan computed against an assumed-empty repository, so the list is the whole
 * registry rather than the outstanding work; only a refused *write* leaves a
 * genuine remainder. Which one happened is not recoverable from the list, so
 * the degraded output says it outright and `--json` carries it as
 * `degradedAt`.
 */
const DEGRADE_NOTES: Readonly<Record<DegradeSource, string>> = {
  read: 'the label list could not be read, so the commands below are the whole registry, not the work remaining; a create for a label that already exists fails harmlessly.',
  write:
    'the commands below are the mutations still owed; any applied before the refusal is not repeated.',
};

type Execution =
  {code: number} | {degradedAt: DegradeSource | null; manual: SyncAction[]};

const executePlan = (
  actions: readonly SyncAction[],
  options: {
    degradedAt: DegradeSource | null;
    flags: SyncFlags;
    repoArgs: readonly string[];
  }
): Execution => {
  // A drift edit on a label this run deletes is wasted, and on a token
  // without write scope it would land in the manual list ahead of the delete.
  const deletedNames = new Set(
    options.flags.pruneDeprecated ?
      actions.flatMap((action) =>
        action.kind === 'prune' ? [action.name] : []
      )
    : []
  );
  const owed = actions.flatMap((action) => {
    const mutation =
      (
        (action.kind === 'drift-color' ||
          action.kind === 'drift-description') &&
        deletedNames.has(action.name)
      ) ?
        null
      : mutationFor(action, options.flags);

    return mutation === null ?
        []
      : [{action, argv: [...mutation, ...options.repoArgs]}];
  });

  const manual: SyncAction[] = [];
  let {degradedAt} = options;

  for (const {action, argv} of owed) {
    if (degradedAt === null) {
      const result = runGh(argv);
      const outcome = classifyGhResult(result);

      if (outcome === 'failed') {
        structuredError({
          code: 'gh_invocation_failed',
          exit_code: result.exitCode,
          message: result.stderr.trim() || `gh ${commandLine(argv)} failed`,
          subcommand: 'labels sync',
        });

        return {code: EXIT_GH_FAILED};
      }

      if (outcome === 'degraded') degradedAt = 'write';
    }

    if (degradedAt !== null) {
      manual.push({
        command: commandLine(argv),
        kind: 'manual-command',
        why: describeAction(action),
      });
    }
  }

  return {degradedAt, manual};
};

const report = (options: {
  degradedAt: DegradeSource | null;
  json: boolean;
  manual: readonly SyncAction[];
  plan: SyncPlan;
}): void => {
  if (options.json) {
    const envelope: SyncReport = {
      ...options.plan,
      degradedAt: options.degradedAt,
    };

    process.stdout.write(`${JSON.stringify(envelope)}\n`);

    if (options.degradedAt !== null) {
      process.stderr.write(`${DEGRADED_LINE}\n`);
    }

    return;
  }

  for (const action of options.plan.actions) {
    if (action.kind !== 'manual-command') {
      process.stdout.write(`${describeAction(action)}\n`);
    }
  }

  if (options.degradedAt === null) return;

  process.stdout.write(`${DEGRADED_LINE}\n`);
  process.stdout.write(`${DEGRADE_NOTES[options.degradedAt]}\n`);

  for (const action of options.manual) {
    if (action.kind === 'manual-command') {
      process.stdout.write(`${action.command}\n`);
    }
  }
};

export const run = (argv: readonly string[]): number => {
  const first = argv[0];

  if (first !== undefined && HELP_TOKENS.has(first)) {
    process.stdout.write(HELP_TEXT);

    return EXIT_CODES.OK;
  }

  const parsed = parseArgs(argv);

  if ('code' in parsed) return parsed.code;

  const {dryRun, features, flags, json, repo} = parsed;
  const repoArgs = repo === undefined ? [] : ['--repo', repo];

  let registry: LabelRegistry;
  let audience: LabelAudience;
  let enabledFeatures: readonly LabelFeature[];

  try {
    const repoRoot = parsed.repoRoot ?? resolveRepoRoot();

    registry = readRegistry(repoRoot);
    audience = parsed.audience ?? resolveAudience(repoRoot);
    enabledFeatures =
      features.length > 0 ? features : resolveFeatures(repoRoot);
  } catch (error) {
    structuredError({
      code: 'labels_sync_environment',
      message: error instanceof Error ? error.message : String(error),
      subcommand: 'labels sync',
    });

    return EXIT_USAGE;
  }

  const fetched = fetchLive(repoArgs);

  if ('code' in fetched) return fetched.code;

  const planned = planSync({
    audience,
    enabledFeatures,
    flags,
    live: fetched.live,
    registry,
  });
  const actions = enforceBlockedActions(planned.actions, {
    audience,
    flags,
    repoArgs,
  });

  const executed =
    dryRun ?
      {degradedAt: fetched.degradedAt, manual: []}
    : executePlan(actions, {degradedAt: fetched.degradedAt, flags, repoArgs});

  if ('code' in executed) return executed.code;

  report({
    degradedAt: executed.degradedAt,
    json,
    manual: executed.manual,
    plan: {actions: [...actions, ...executed.manual], repo: repo ?? null},
  });

  return EXIT_CODES.OK;
};
