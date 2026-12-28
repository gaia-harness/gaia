/** The checks the pull request's base branch requires. */
import path from 'node:path';
import {runBounded} from './gate.js';
import type {FlowContext} from './state.js';
import {GH_TIMEOUT_SECONDS} from './step-helpers.js';

// The audit's own status is not a CI check: the driver's publish step posts
// it after the flow ends.
export const AUDIT_STATUS = 'GAIA-Audit';

/** What the CI reads need, which the preflight has before any flow starts. */
export type CiReadContext = Pick<
  FlowContext,
  'effects' | 'machineryRoot' | 'pr' | 'root'
>;

/** The branch the pull request merges into; undefined when it cannot be read. */
export const readBaseBranch = (context: CiReadContext): string | undefined => {
  const base = context.effects.run(
    'gh',
    [
      'pr',
      'view',
      String(context.pr),
      '--json',
      'baseRefName',
      '--jq',
      '.baseRefName',
    ],
    {cwd: context.root, timeoutSeconds: GH_TIMEOUT_SECONDS}
  );
  const branch = base.stdout.trim();

  return base.exitCode !== 0 || branch === '' ? undefined : branch;
};

/**
 * Every required context the base branch declares, the audit's own included,
 * read by the wait script's own library so the set has one reader.
 */
export const readDeclaredNames = (
  context: CiReadContext
): string[] | undefined => {
  const baseBranch = readBaseBranch(context);

  if (baseBranch === undefined) return undefined;

  // The script's gh runs as a grandchild, so only a group stop bounds it.
  const declared = runBounded(context, GH_TIMEOUT_SECONDS, [
    'bash',
    '-c',
    'REPO=""; . "$1" && resolve_declared_required "$2" && printf "%s" "$DECLARED_REQUIRED"',
    'read-required',
    path.join(
      context.machineryRoot,
      '.gaia/scripts/pr-wait-merge-green-lib.sh'
    ),
    baseBranch,
  ]);

  if (declared.exitCode !== 0) return undefined;

  try {
    const parsed: unknown = JSON.parse(declared.stdout);

    return Array.isArray(parsed) ?
        parsed.filter((name): name is string => typeof name === 'string')
      : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Whether gh shows no required check but the audit's own status failing on the
 * pull request now, by the read the wait script fails on. gh does not list the
 * checks of a workflow a ruleset requires. Undefined when the read does not tell.
 */
export const isNoneFailingNow = (
  context: CiReadContext
): boolean | undefined => {
  const read = context.effects.run(
    'gh',
    [
      'pr',
      'checks',
      String(context.pr),
      '--required',
      '--json',
      'bucket,name',
      '--jq',
      `map(select((.bucket == "fail" or .bucket == "cancel") and .name != "${AUDIT_STATUS}")) | length`,
    ],
    {cwd: context.root, timeoutSeconds: GH_TIMEOUT_SECONDS}
  );

  const count = read.stdout.trim();

  if (!/^\d+$/.test(count)) return undefined;

  if (count !== '0') return false;

  return read.exitCode === 0 ? true : undefined;
};

/** The declared contexts CI answers for. */
export const readRequiredNames = (
  context: CiReadContext
): string[] | undefined =>
  readDeclaredNames(context)?.filter((name) => name !== AUDIT_STATUS);
