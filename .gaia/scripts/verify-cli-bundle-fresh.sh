#!/usr/bin/env bash
# verify-cli-bundle-fresh.sh: assert the committed CLI bundles are exactly
# what rebuilding from .gaia/cli/src produces.
#
# The committed .gaia/cli/gaia and .gaia/cli/gaia-maintainer bundles are what
# the runtime and the release tarball actually execute, so a commit that edits
# .gaia/cli/src/** without rebuilding them carries a stale binary. Rebuilding is
# deterministic (esbuild), so a fresh bundle that differs from the committed one
# means the commit is stale; the bundle is idempotent and fast.
#
# One script with several callers, rather than a copy of the same step in each. A
# comment asking a human to hold the copies in lockstep is not an enforcement
# mechanism, and the callers are far enough apart that a gap in one surfaces
# only when another is the last thing standing between a defect and a publish:
#
#   * .github/workflows/cli-tests.yml -- the PR-time gate. A required check, so
#     what it misses merges.
#   * .github/workflows/release.yml   -- the tag-push gate, the last check
#     before a tarball publishes.
#   * the audit driver -- runs the merge base's copy to decide whether a rerun,
#     or the review of a fix, may skip the whole branch for a changed bundle.
#   * .gaia/tests/distribution/lib/build-local-bundle.sh -- refuses to package a
#     stale bundle.
#
# This script is maintainer-only and release-excluded: it rebuilds from
# .gaia/cli/src, which an adopter clone does not have. The driver does ship,
# and where the script is absent a changed bundle means the whole branch is read.
#
# Run from the repository root. The rebuild goes to this script's own temporary
# folder, never over the committed bundles, so a check that fails or is killed
# part way leaves the checkout as it was. A checkout whose bundle command
# predates GAIA_BUNDLE_DIRECTORY ignores it and builds in place; no bundle then
# reaches the folder, and the check fails.
set -euo pipefail

# TMPDIR is spelled out because macOS mktemp ignores it without a template, and
# an audit cleans up only its own TMPDIR after killing a check.
work_directory="$(mktemp -d "${TMPDIR:-/tmp}/verify-cli-bundle.XXXXXX")"
trap 'rm -rf "${work_directory}"' EXIT

# On stale packages this fails instead of rebuilding with them, which could match
# a bundle the lockfile no longer describes. pnpm's own default installs first,
# and that install could rewrite the lockfile of the tree under audit. pnpm turns
# the setting off through the environment of every script it runs, and that beats
# the flag, so a caller started by pnpm would skip the check.
unset pnpm_config_verify_deps_before_run PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN
GAIA_BUNDLE_DIRECTORY="${work_directory}" \
  pnpm --config.verify-deps-before-run=error -C .gaia/cli bundle

for bundle in gaia gaia-maintainer; do
  if [ ! -f "${work_directory}/${bundle}" ]; then
    echo "::error::the bundle command in .gaia/cli/package.json wrote no ${bundle} to GAIA_BUNDLE_DIRECTORY, so .gaia/cli/${bundle} could not be checked." >&2
    exit 1
  fi
  if ! cmp -s "${work_directory}/${bundle}" ".gaia/cli/${bundle}"; then
    echo "::error::.gaia/cli/${bundle} is stale against src. Run pnpm -C .gaia/cli bundle and commit the result." >&2
    exit 1
  fi
done
