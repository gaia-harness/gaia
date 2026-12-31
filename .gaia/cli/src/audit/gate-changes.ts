/** What changed for each tier of the audit's gate, and whether it can affect a step. */
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {DATA_FOLDER, selectCodeChanges} from './comment-only.js';
import {selectGatePaths} from './gate-path-pattern.js';
import type {GateTier} from './gate-steps.js';
import type {FlowContext} from './state.js';
import {git} from './step-helpers.js';

/**
 * The maintainer frontend filter of `wiki/decisions/Quality Gate.md`: a path
 * under these folders is not the web app, so it never selects the final tier's web steps.
 */
const MAINTAINER_NON_FRONTEND_PATTERN = /^\.gaia\/(?:cli|tests|scripts)\//;

// Harness folders and the wiki, which hold nothing the web app is built from. `.gaia/scripts`
// and `.claude/hooks/lib` stay outside the match: the web steps run shell from
// both, such as the dev smoke test and the libraries it sources.
const HARNESS_PATTERN =
  /^(?:wiki|(?:.*\/)?\.(?:claude(?!\/hooks\/lib\/)|gaia(?!\/scripts\/)|githooks|github))\//s;

// Data a test can read outside a data folder, though the gate pattern does not
// match it.
export const DATA_EXTENSION = /\.(?:csv|jsonc?|toml|ya?ml)$/i;

// The head each run's final tier last passed on, or the clean head a follow-up
// check starts from (`startFromPassedHead`).
const finalPassedHead = new WeakMap<FlowContext['state'], string>();

/**
 * The paths the tier judges: for the fix tier, the uncommitted delta
 * (tracked changes and new files); for the final tier, the whole audited
 * change, or after a pass the code changed since it. Undefined when git cannot
 * say, which runs every step.
 */
export const changedPaths = (
  context: FlowContext,
  tier: GateTier
): string[] | undefined => {
  if (tier === 'final') {
    const passed = finalPassedHead.get(context.state);
    const diff = git(
      context,
      ...gitZArgs('diff', [
        '--name-only',
        '--no-renames',
        passed === undefined ? `${context.base}...HEAD` : `${passed}..HEAD`,
      ])
    );

    if (diff.exitCode !== 0) return undefined;

    const paths = splitZStream(diff.stdout);

    return passed === undefined ? paths : (
        selectCodeChanges(context, paths, {since: passed, until: 'HEAD'})
      );
  }

  const tracked = git(
    context,
    ...gitZArgs('diff', ['--name-only', '--no-renames', 'HEAD'])
  );
  const untracked = git(
    context,
    ...gitZArgs('ls-files', ['--others', '--exclude-standard'])
  );

  if (tracked.exitCode !== 0 || untracked.exitCode !== 0) return undefined;

  return [...splitZStream(tracked.stdout), ...splitZStream(untracked.stdout)];
};

/** The paths among `paths` that can affect a step of the tier. */
const affectingPaths = (
  context: FlowContext,
  tier: GateTier,
  paths: readonly string[]
): string[] => {
  // After a pass the final tier's paths are already only the code changed since
  // it, and a file outside the gate pattern there can still change the build,
  // unless `HARNESS_PATTERN` matches it.
  const affecting =
    tier === 'final' && finalPassedHead.has(context.state) ?
      paths.filter(
        (file) =>
          !HARNESS_PATTERN.test(file) || selectGatePaths([file]).length > 0
      )
    : selectGatePaths(paths);

  if (tier === 'final' && context.isMaintainerRepo) {
    return affecting.filter(
      (file) => !MAINTAINER_NON_FRONTEND_PATTERN.test(file)
    );
  }

  return affecting;
};

export const isGateAffecting = (
  context: FlowContext,
  tier: GateTier,
  paths: readonly string[] | undefined
): boolean =>
  paths === undefined || affectingPaths(context, tier, paths).length > 0;

/**
 * Whether the uncommitted fix changed code. Ask it at a step's turn, since the
 * lint before can rewrite some. For a fix the gate pattern does not match
 * (`isAffecting` false), only a change to data a test reads counts.
 */
export const hasCodeChange = (
  context: FlowContext,
  {isAffecting = true}: {isAffecting?: boolean} = {}
): boolean => {
  const paths = changedPaths(context, 'fix');

  return (
    paths === undefined ||
    selectCodeChanges(context, paths, {since: 'HEAD'}).some(
      (file) =>
        isAffecting || DATA_FOLDER.test(file) || DATA_EXTENSION.test(file)
    )
  );
};

// The runs whose final tier left Playwright to CI, and the head each run's
// Playwright last passed on here.
const playwrightLeft = new WeakSet<FlowContext['state']>();
const playwrightPassedHead = new WeakMap<FlowContext['state'], string>();

export const markPlaywrightLeft = ({state}: FlowContext): void => {
  playwrightLeft.add(state);
};

export const recordPlaywrightPass = (context: FlowContext): void => {
  const head = git(context, 'rev-parse', 'HEAD').stdout.trim();

  if (head !== '') playwrightPassedHead.set(context.state, head);
};

/**
 * Whether Playwright was left to CI and has not passed here, or a code change
 * that can affect the final tier came after it passed here or, when it never
 * had to run, after the final tier passed. A diff git cannot make counts as
 * such a change.
 */
export const isPlaywrightStillLeft = (context: FlowContext): boolean => {
  const {state} = context;
  const playwrightPassed = playwrightPassedHead.get(state);

  if (playwrightPassed === undefined && playwrightLeft.has(state)) return true;

  const passed = playwrightPassed ?? finalPassedHead.get(state);

  if (passed === undefined) return false;
  if (git(context, 'rev-parse', 'HEAD').stdout.trim() === passed) return false;

  const diff = git(
    context,
    ...gitZArgs('diff', ['--name-only', '--no-renames', `${passed}..HEAD`])
  );

  return (
    diff.exitCode !== 0 ||
    isGateAffecting(
      context,
      'final',
      selectCodeChanges(context, splitZStream(diff.stdout), {
        since: passed,
        until: 'HEAD',
      })
    )
  );
};

/** Has the final tier judge only what changed since `head`, which a run left clean. Its final tier may have passed on an earlier commit, with only the fix tier run on the ones after. */
export const startFromPassedHead = (
  {state}: FlowContext,
  head: string
): void => {
  finalPassedHead.set(state, head);
};

/** Has the final tier judge the whole audited change again, as with no pass. */
export const forgetPassedHead = ({state}: FlowContext): void => {
  finalPassedHead.delete(state);
};

/** Records that the final tier passed on the head as it stands, and whether it ran Playwright. */
export const recordFinalPass = (
  context: FlowContext,
  {isPlaywrightRun}: {isPlaywrightRun: boolean}
): void => {
  if (isPlaywrightRun) recordPlaywrightPass(context);

  const head = git(context, 'rev-parse', 'HEAD').stdout.trim();

  if (head !== '') finalPassedHead.set(context.state, head);
};
