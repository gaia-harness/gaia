import type {LabelAudience} from '../schemas/labels.js';
import {structuredError} from '../stderr.js';
import {runGh} from '../util/run-process.js';
import {
  classifyGhResult,
  enforcesBlocked,
  resolveBlocked,
} from './sync-mutation.js';
import type {
  DegradeSource,
  LiveLabel,
  SyncAction,
  SyncFlags,
} from './sync-types.js';

export const EXIT_GH_FAILED = 1;

/**
 * Per-surface carrier-count query cap. Only the zero / non-zero split gates a
 * deletion, so the cap costs the gate nothing; it does make the total a floor
 * rather than an exact figure past the cap, which is why the report says "or
 * more" instead of naming a number it cannot stand behind.
 */
const CARRIER_COUNT_LIMIT = 200;

const parseLiveLabels = (stdout: string): LiveLabel[] => {
  const parsed: unknown = JSON.parse(stdout);

  if (!Array.isArray(parsed)) {
    throw new TypeError('gh label list did not return a JSON array');
  }

  return parsed.flatMap((value: unknown) => {
    if (typeof value !== 'object' || value === null) return [];
    const record = value as Record<string, unknown>;

    if (typeof record.name !== 'string') return [];

    return [
      {
        color: typeof record.color === 'string' ? record.color : '',
        description:
          typeof record.description === 'string' ? record.description : '',
        name: record.name,
      },
    ];
  });
};

/** Rows one `gh <surface> list --label` returns, null when uncountable. */
const countOnSurface = (
  surface: 'issue' | 'pr',
  name: string,
  repoArgs: readonly string[]
): null | number => {
  const result = runGh([
    surface,
    'list',
    ...repoArgs,
    '--label',
    name,
    '--state',
    'all',
    '--limit',
    String(CARRIER_COUNT_LIMIT),
    '--json',
    'number',
  ]);

  if (result.exitCode !== 0) return null;

  try {
    const parsed: unknown = JSON.parse(result.stdout);

    return Array.isArray(parsed) ? parsed.length : null;
  } catch {
    return null;
  }
};

/**
 * Carriers across both surfaces. `gh issue list` excludes pull requests, so a
 * label carried only by pull requests counts zero on the issue surface alone,
 * clears the enforcement gate, and is deleted, which strips it from every pull
 * request carrying it with no way back. Either query failing makes the total
 * null, and an uncountable label is never deleted.
 */
const countCarriers = (
  name: string,
  repoArgs: readonly string[]
): null | number => {
  const issues = countOnSurface('issue', name, repoArgs);

  if (issues === null) return null;

  const pulls = countOnSurface('pr', name, repoArgs);

  return pulls === null ? null : issues + pulls;
};

export const enforceBlockedActions = (
  actions: readonly SyncAction[],
  options: {
    audience: LabelAudience;
    flags: SyncFlags;
    repoArgs: readonly string[];
  }
): readonly SyncAction[] => {
  if (!enforcesBlocked(options.audience, options.flags)) {
    return actions;
  }

  return actions.map((action) => {
    if (action.kind !== 'blocked-present') return action;

    const carrierCount = countCarriers(action.name, options.repoArgs);

    // An uncountable label is never deleted: refusing is the safe direction.
    // Say so in the report; silence here is indistinguishable from a run that
    // never enforced at all.
    if (carrierCount === null) return {...action, countUnavailable: true};

    return resolveBlocked(action, {
      audience: options.audience,
      carrierCount,
      flags: options.flags,
    });
  });
};

type LiveFetch =
  {code: number} | {degradedAt: DegradeSource | null; live: LiveLabel[]};

export const fetchLive = (repoArgs: readonly string[]): LiveFetch => {
  const listed = runGh([
    'label',
    'list',
    ...repoArgs,
    '--limit',
    '200',
    '--json',
    'name,color,description',
  ]);
  const outcome = classifyGhResult(listed);

  if (outcome === 'failed') {
    structuredError({
      code: 'gh_invocation_failed',
      exit_code: listed.exitCode,
      message:
        listed.stderr.trim() || `gh label list exited ${listed.exitCode}`,
      subcommand: 'labels sync',
    });

    return {code: EXIT_GH_FAILED};
  }

  // A token that cannot read labels cannot write them either, so the plan is
  // computed against an empty repository and every owed mutation becomes a
  // manual command. That is the useful answer on a fresh repo, and it keeps
  // setup from failing on a scope it cannot grant itself. It is not the
  // remainder on an established one, which is why the source is recorded
  // rather than collapsed into a boolean.
  if (outcome === 'degraded') return {degradedAt: 'read', live: []};

  try {
    return {degradedAt: null, live: parseLiveLabels(listed.stdout)};
  } catch (error) {
    structuredError({
      code: 'gh_response_unparseable',
      message: error instanceof Error ? error.message : String(error),
      subcommand: 'labels sync',
    });

    return {code: EXIT_GH_FAILED};
  }
};
