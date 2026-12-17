import type {LabelAudience} from '../schemas/labels.js';
import type {ProcessResult} from '../util/run-process.js';
import type {
  BlockedPresentAction,
  SyncAction,
  SyncFlags,
} from './sync-types.js';

/**
 * Refines a planned `blocked-present` once its carrier count is known.
 *
 * `planSync` is pure and cannot count carriers, so the enforcement decision
 * lands here instead of inside the plan. On an adopter repository this is
 * always the identity: an adopter's labels are the adopter's business, so a
 * blocked entry is advisory there whatever the flags say.
 */
export const enforcesBlocked = (
  audience: LabelAudience,
  flags: SyncFlags
): boolean => audience === 'maintainer' && flags.enforceBlocked;

export const resolveBlocked = (
  action: BlockedPresentAction,
  options: {audience: LabelAudience; carrierCount: number; flags: SyncFlags}
): SyncAction => {
  if (!enforcesBlocked(options.audience, options.flags)) {
    return action;
  }

  return options.carrierCount === 0 ?
      {kind: 'blocked-removed', name: action.name}
    : {...action, carrierCount: options.carrierCount};
};

/** A rename's argv, recoloring in the same call when it carries a color. */
const renameMutation = (
  action: Extract<SyncAction, {kind: 'rename'}>
): readonly string[] => {
  const rename = ['label', 'edit', action.from, '--name', action.to];

  return action.registryColor === null ?
      rename
    : [...rename, '--color', action.registryColor];
};

/** The `gh` argv an action owes under `flags`, or null when report-only. */
export const mutationFor = (
  action: SyncAction,
  flags: SyncFlags
): null | readonly string[] => {
  if (action.kind === 'create') {
    return [
      'label',
      'create',
      action.entry.name,
      '--color',
      action.entry.color ?? '',
      '--description',
      action.entry.description,
    ];
  }

  if (action.kind === 'rename') return renameMutation(action);

  if (action.kind === 'drift-description') {
    return [
      'label',
      'edit',
      action.name,
      '--description',
      action.registryDescription,
    ];
  }

  if (action.kind === 'drift-color') {
    return flags.adopt ?
        ['label', 'edit', action.name, '--color', action.registryColor]
      : null;
  }

  if (action.kind === 'unknown') {
    return flags.adoptPalette && action.suggestedColor !== null ?
        ['label', 'edit', action.name, '--color', action.suggestedColor]
      : null;
  }

  if (action.kind === 'prune') {
    return flags.pruneDeprecated ?
        ['label', 'delete', action.name, '--yes']
      : null;
  }

  if (action.kind === 'blocked-removed') {
    return ['label', 'delete', action.name, '--yes'];
  }

  return null;
};

/**
 * A missing label-write scope reaches us as a non-zero exit with an HTTP 403
 * in stderr. Every other non-zero exit is a real failure and stays one.
 */
export const classifyGhResult = (
  result: ProcessResult
): 'degraded' | 'failed' | 'ok' => {
  if (result.exitCode === 0) return 'ok';

  return /403|Resource not accessible/u.test(result.stderr) ? 'degraded' : (
      'failed'
    );
};

const SAFE_ARGUMENT = /^[\w./:=@-]+$/u;
const QUOTE_ESCAPE = String.raw`'\''`;

const shellQuote = (value: string): string =>
  SAFE_ARGUMENT.test(value) ? value : (
    `'${value.replaceAll("'", QUOTE_ESCAPE)}'`
  );

export const commandLine = (argv: readonly string[]): string =>
  ['gh', ...argv].map(shellQuote).join(' ');

/**
 * The uncountable case is announced rather than rendered as the plain
 * advisory. An operator who passed `--enforce-blocked` and got a count the
 * queries could not supply otherwise reads output byte-identical to a run that
 * never asked for enforcement, at the same zero exit, and re-runs forever
 * without learning that a missing scope is what withheld the delete.
 */
const describeBlockedPresent = (action: BlockedPresentAction): string => {
  const carried =
    action.countUnavailable ?
      ' (carrier count unavailable, so it was not removed)'
    : action.carrierCount === null ? ''
    : ` (carried by ${action.carrierCount} or more issues and pull requests, so it was not removed)`;

  return `blocked but present: ${action.name}${carried}. ${action.reason}`;
};

/** One report line per planned action. */
export const describeAction = (action: SyncAction): string => {
  if (action.kind === 'create') return `create ${action.entry.name}`;

  if (action.kind === 'rename') {
    const renamed = `rename ${action.from} to ${action.to}`;

    return action.registryColor === null ?
        renamed
      : `${renamed}, recoloring to ${action.registryColor}`;
  }

  if (action.kind === 'prune') return `deprecated and present: ${action.name}`;
  if (action.kind === 'manual-command') return `manual: ${action.command}`;
  if (action.kind === 'blocked-present') return describeBlockedPresent(action);

  if (action.kind === 'blocked-removed') {
    return `blocked removed: ${action.name}`;
  }

  if (action.kind === 'drift-color') {
    return `color drift on ${action.name}: live ${action.live.color}, registry ${action.registryColor}`;
  }

  if (action.kind === 'drift-description') {
    return `description drift on ${action.name}`;
  }

  const suggestion =
    action.suggestedColor === null ?
      'no namespace match'
    : `suggested color ${action.suggestedColor}`;

  return `unknown label ${action.name}: ${suggestion}`;
};
