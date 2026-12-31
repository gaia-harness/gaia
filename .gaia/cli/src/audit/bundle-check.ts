/** The rebuild check of the committed CLI bundles. */
import path from 'node:path';
import {runBounded} from './bounded-run.js';
import {MANIFEST_CLI} from './gate-manifest.js';
import {CLI_BUNDLE_CHECK} from './machinery.js';
import {logEvent} from './state.js';
import type {FlowContext} from './state.js';
import {git} from './step-helpers.js';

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

const rebuild = (context: FlowContext): boolean => {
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

// Keyed on the run's state: the follow-up plan and the rerun it hands the run
// to both ask about one commit.
const answers = new WeakMap<
  FlowContext['state'],
  {head: string; isRebuilt: boolean}
>();

// `planReplayRun` (audit-floor/tape.ts) plans with no state, and its tapes
// answer only what a recorded run asked.
const stateOf = ({
  state,
}: Partial<Pick<FlowContext, 'state'>>): FlowContext['state'] | undefined =>
  state;

/**
 * Whether rebuilding the CLI from HEAD's source gives exactly the committed
 * bundles, by the merge base's copy of the check, run once per run and HEAD. A
 * merge base without the check, as every adopter's is, cannot say so.
 */
export const isBundleRebuilt = (context: FlowContext): boolean => {
  const state = stateOf(context);

  if (state === undefined) return rebuild(context);

  const asked = git(context, 'rev-parse', 'HEAD');
  const head = asked.exitCode === 0 ? asked.stdout.trim() : '';

  if (head === '') return rebuild(context);

  const kept = answers.get(state);

  if (kept?.head === head) return kept.isRebuilt;

  const isRebuilt = rebuild(context);

  answers.set(state, {head, isRebuilt});

  return isRebuilt;
};
