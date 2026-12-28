/** The rebuild check that lets a review skip the whole branch for a changed CLI bundle. */
import path from 'node:path';
import {runBounded} from './bounded-run.js';
import {MANIFEST_CLI} from './gate-manifest.js';
import {CLI_BUNDLE_CHECK} from './machinery.js';
import {logEvent} from './state.js';
import type {FlowContext} from './state.js';

/** The CLI bundles this repository commits. */
export const CLI_BUNDLES: readonly string[] = ['.gaia/cli/gaia', MANIFEST_CLI];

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

/**
 * Whether rebuilding the CLI from HEAD's source gives exactly the committed
 * bundles, by the merge base's copy of the check. A merge base without the
 * check, as every adopter's is, cannot say so.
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

  return false;
};
