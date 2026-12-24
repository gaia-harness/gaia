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
#   * the audit's tier plan -- runs the merge base's copy to decide whether a
#     rerun may skip the full audit for a changed bundle.
#   * .gaia/tests/distribution/lib/build-local-bundle.sh -- refuses to package a
#     stale bundle.
#
# This script is maintainer-only and release-excluded: it rebuilds from
# .gaia/cli/src, which an adopter clone does not have. The tier plan does ship,
# and where the script is absent a changed bundle gets the full audit.
#
# Run from the repository root. Reads the tree, writes only inside its own temp
# directory and whatever `pnpm bundle` regenerates in place.
set -euo pipefail

work_directory="$(mktemp -d)"
trap 'rm -rf "${work_directory}"' EXIT

cp .gaia/cli/gaia "${work_directory}/gaia-committed"
cp .gaia/cli/gaia-maintainer "${work_directory}/gaia-maintainer-committed"

# On stale packages this fails instead of rebuilding with them, which could match
# a bundle the lockfile no longer describes. pnpm's own default installs first,
# and that install could rewrite the lockfile of the tree under audit. pnpm turns
# the setting off through the environment of every script it runs, and that beats
# the flag, so a caller started by pnpm would skip the check.
unset pnpm_config_verify_deps_before_run PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN
pnpm --config.verify-deps-before-run=error -C .gaia/cli bundle

if ! cmp -s "${work_directory}/gaia-committed" .gaia/cli/gaia; then
  echo "::error::.gaia/cli/gaia is stale against src. Run pnpm -C .gaia/cli bundle and commit the result." >&2
  exit 1
fi
if ! cmp -s "${work_directory}/gaia-maintainer-committed" .gaia/cli/gaia-maintainer; then
  echo "::error::.gaia/cli/gaia-maintainer is stale against src. Run pnpm -C .gaia/cli bundle and commit the result." >&2
  exit 1
fi
