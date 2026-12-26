/**
 * gaia-maintainer CLI entrypoint (maintainer-only binary).
 *
 * Carries the `release` and `truth` namespaces and the maintainer
 * `labels docs` command.
 * Bundles to `.gaia/cli/gaia-maintainer`, which
 * `.gaia/release-exclude` strips from the adopter tarball. Adopters never
 * see this binary or any of its commands; only GAIA's own
 * maintainer (and CI jobs running on the maintainer's clone) invokes it.
 */

import {run as runLabels} from './labels/maintainer.js';
import {run as runRelease} from './release/index.js';
import {run as runTruth} from './truth/index.js';
import {createSubcommandRouter, runWhenInvokedDirectly} from './util/router.js';
import type {SubcommandHandler} from './util/router.js';

const HELP_TEXT = `Usage: gaia-maintainer <subcommand> [args]

Maintainer-only binary. Adopters use 'gaia', which has none of these commands.

  labels docs [--repo-root <path>]

  release preflight|bump|changelog|manifest|scrub|runtime-deps|commit-and-tag|exclude-regex

  truth start|run|report|fix|fixed|charge|check|finish|abandon|calibrate
`;

const SUBCOMMAND_HANDLERS: Readonly<
  Partial<Record<string, SubcommandHandler>>
> = {
  labels: runLabels,
  release: runRelease,
  truth: runTruth,
};

export const run = createSubcommandRouter({
  handlers: SUBCOMMAND_HANDLERS,
  helpText: HELP_TEXT,
});

await runWhenInvokedDirectly(import.meta.url, run);
