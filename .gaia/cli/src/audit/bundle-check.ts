/** The rebuild check that lets a review skip the whole branch for a changed CLI bundle. */
import path from 'node:path';
import {porcelainZPaths} from '../util/git-status.js';
import {unfinishedPark} from './audit-stop.js';
import {runBounded} from './bounded-run.js';
import {MANIFEST_CLI} from './gate-manifest.js';
import {CLI_BUNDLE_CHECK} from './machinery.js';
import {logEvent} from './state.js';
import type {FlowContext} from './state.js';
import {git, lines} from './step-helpers.js';

/** The CLI bundles this repository commits. */
export const CLI_BUNDLES: readonly string[] = ['.gaia/cli/gaia', MANIFEST_CLI];

const BUNDLE_INTERMEDIATES = CLI_BUNDLES.map((bundle) => `${bundle}.tmp`);

// The rebuild takes about a second; the bound is for a hung package manager,
// and the run cannot be interrupted until it ends.
const BUNDLE_CHECK_TIMEOUT_SECONDS = 60;

// pnpm installs before a script by default, which could rewrite the audited
// lockfile, and the merge base's copy of the check may not turn that off. Both
// spellings, so none inherited from a parent pnpm survives.
const NO_INSTALL_ENVIRONMENT = {
  PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: 'error',
  pnpm_config_verify_deps_before_run: 'error',
};

const isGitDone = (context: FlowContext, ...args: string[]): boolean =>
  git(context, ...args).exitCode === 0;

// Puts the committed bundles back after a failed check, or stops the audit: a
// review of the tree it could not restore would read the check's own output.
const restoreBundles = (context: FlowContext): void => {
  const listed = git(
    context,
    'ls-tree',
    '--name-only',
    'HEAD',
    '--',
    ...CLI_BUNDLES
  );
  // git refuses to check out a bundle the branch deleted.
  const held = lines(listed.stdout);
  const isRestored =
    listed.exitCode === 0 &&
    (held.length === 0 ||
      isGitDone(context, 'checkout', 'HEAD', '--', ...held)) &&
    // A build stopped part way leaves its intermediate file.
    isGitDone(context, 'clean', '-fq', '--', ...BUNDLE_INTERMEDIATES);

  if (isRestored) return;

  const outputs = [...CLI_BUNDLES, ...BUNDLE_INTERMEDIATES];
  const status = git(
    context,
    'status',
    '--porcelain',
    '--untracked-files=all',
    '-z',
    '--',
    ...outputs
  );
  const changed =
    status.exitCode === 0 ? porcelainZPaths(status.stdout) : outputs;

  if (changed.length === 0) return;

  throw unfinishedPark(
    `the CLI bundle check may have left ${changed.join(', ')} changed in the audited checkout, and git could not put the committed files back: restore the bundles with \`git checkout HEAD -- <file>\`, delete any .tmp file, and run the audit again`
  );
};

/**
 * Whether rebuilding the CLI from HEAD's source gives exactly the committed
 * bundles, by the merge base's copy of the check. A merge base without the
 * check, as every adopter's is, cannot say so. A merge base's check, or a
 * branch's bundle command, from before the build had its own output folder
 * rebuilds in place, so after a failure the committed files are put back for
 * the review to read.
 */
export const isBundleRebuilt = (context: FlowContext): boolean => {
  const script = path.join(context.machineryRoot, CLI_BUNDLE_CHECK);

  if (context.effects.readFile(script) === undefined) return false;

  const checked = runBounded(context, BUNDLE_CHECK_TIMEOUT_SECONDS, {
    argv: ['bash', script],
    env: {...process.env, ...NO_INSTALL_ENVIRONMENT},
  });

  if (checked.exitCode === 0) return true;

  logEvent(context, {
    exitCode: checked.exitCode,
    kind: 'bundle-check-failed',
    output: `${checked.stdout}${checked.stderr}`.trim().slice(-500),
  });
  restoreBundles(context);

  return false;
};
