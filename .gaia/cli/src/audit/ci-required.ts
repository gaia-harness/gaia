/** The checks and workflows the pull request's base branch requires. */
import {runBounded} from './bounded-run.js';
import type {CiReadContext} from './ci-workflows.js';
import {requiredLibrary} from './ci-workflows.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {GH_TIMEOUT_SECONDS, isRecord} from './step-helpers.js';

// The audit's own status is not a CI check: the driver's publish step posts
// it after the flow ends.
export const AUDIT_STATUS = 'GAIA-Audit';

/** The strings of a workflow value that may be one string or a list. */
export const asList = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [value]).filter(
    (entry): entry is string => typeof entry === 'string'
  );

// A branch glob is not followed: only the base's own name or `**` shows a match,
// and a `!` pattern can take it back.
const isNamed = (
  branches: readonly string[],
  baseBranch: string | undefined
): boolean =>
  !branches.some((branch) => branch.startsWith('!')) &&
  branches.some((branch) => branch === '**' || branch === baseBranch);

/** A pull request's base branch; undefined when it cannot be read. */
export type PullRequestTarget = {baseBranch: string | undefined};

/**
 * Whether a workflow's `on` value starts it for every commit of a pull request.
 * A filter that can keep it from starting, on this pull request or on the commit
 * the audit pushes, means no. A `branches` filter is read only with `into`.
 */
export const isStartedByPullRequest = (
  triggers: unknown,
  into?: PullRequestTarget
): boolean => {
  if (!isRecord(triggers)) return asList(triggers).includes('pull_request');

  if (!Object.hasOwn(triggers, 'pull_request')) return false;

  const options = triggers.pull_request;

  if (!isRecord(options)) return true;

  return (
    !['branches-ignore', 'paths', 'paths-ignore'].some(
      (filter) => filter in options
    ) &&
    (!('types' in options) || asList(options.types).includes('synchronize')) &&
    (into === undefined ||
      !('branches' in options) ||
      isNamed(asList(options.branches), into.baseBranch))
  );
};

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

type DeclaredChecks = {
  /**
   * GitHub offers the repository no required checks, so `names` holds GAIA's own
   * CI jobs. It is empty when the base branch has none, or when their workflow
   * does not run for a pull request into it.
   */
  isStandIn: boolean;
  /**
   * Every required context the base branch declares, the audit's own included,
   * and every workflow a ruleset requires there.
   */
  names: string[];
};

const readDeclared = (context: CiReadContext): DeclaredChecks | undefined => {
  const baseBranch = readBaseBranch(context);

  if (baseBranch === undefined) return undefined;

  // The script's gh runs as a grandchild, so only a group stop bounds it.
  const declared = runBounded(context, GH_TIMEOUT_SECONDS, [
    'bash',
    '-c',
    String.raw`REPO=""; . "$1" && resolve_declared_required "$2" && { is_stand_in=$CHECKS_STAND_IN; [ "$DECLARED_REQUIRED" != "[]" ] || is_stand_in=$RULES_ARE_UNAVAILABLE; printf "%s\n%s\n%s" "$DECLARED_REQUIRED" "$is_stand_in" "$REQUIRED_WORKFLOWS"; }`,
    'read-required',
    requiredLibrary(context),
    baseBranch,
  ]);

  if (declared.exitCode !== 0) return undefined;

  try {
    const [checks = '', isStandIn, ...workflows] = declared.stdout.split('\n');
    const parsed: unknown = JSON.parse(checks);

    if (!Array.isArray(parsed)) return undefined;

    // Two rules, or a rule and branch protection, can require the same name.
    const names = new Set([
      ...parsed.filter((name): name is string => typeof name === 'string'),
      ...workflows.filter((name) => name !== ''),
    ]);

    return {isStandIn: isStandIn === 'yes', names: [...names]};
  } catch {
    return undefined;
  }
};

/**
 * What a wait that proved nothing means where no check is there to wait for;
 * undefined where one is, or when that cannot be read. Where GitHub offers the
 * repository no required checks, nobody can register one, so the run goes on.
 */
export const readNothingRequired = (
  context: FlowContext
): 'green' | 'nothing-required' | undefined => {
  const declared = readDeclared(context);

  if (declared?.names.length !== 0) return undefined;

  if (!declared.isStandIn) return 'nothing-required';

  logEvent(context, {kind: 'ci-not-read', why: 'no check can be required'});

  return 'green';
};

const FAILING = '(.bucket == "fail" or .bucket == "cancel")';

/**
 * Whether gh shows no required check but the audit's own status failing on the
 * pull request now, by the read the wait script fails on. It does not cover the
 * workflows a ruleset requires, which the rows do. Undefined when the read does
 * not tell.
 */
export const isNoneFailingNow = (
  context: CiReadContext
): boolean | undefined => {
  const count = (filter: string, ...flags: string[]): boolean | undefined => {
    const read = context.effects.run(
      'gh',
      [
        'pr',
        'checks',
        String(context.pr),
        ...flags,
        '--json',
        'bucket,name',
        '--jq',
        `map(select(${FAILING} and ${filter})) | length`,
      ],
      {cwd: context.root, timeoutSeconds: GH_TIMEOUT_SECONDS}
    );
    const failing = read.stdout.trim();

    if (!/^\d+$/.test(failing)) return undefined;

    if (failing !== '0') return false;

    return read.exitCode === 0 ? true : undefined;
  };
  const isNoneFailing = count(`.name != "${AUDIT_STATUS}"`, '--required');

  if (isNoneFailing !== undefined) return isNoneFailing;

  // gh lists no required check where others stand in for them.
  const declared = readDeclared(context);

  return declared?.isStandIn === true ?
      count(
        `(.name | IN(${declared.names.map((name) => JSON.stringify(name)).join(', ')}))`
      )
    : undefined;
};

/** What the base branch requires that CI answers for. */
export const readRequiredNames = (
  context: CiReadContext
): string[] | undefined =>
  readDeclared(context)?.names.filter((name) => name !== AUDIT_STATUS);
