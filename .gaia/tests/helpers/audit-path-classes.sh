#!/usr/bin/env bash
# Shared bats primitive for giving a sandbox repository the live audit path
# classes.
#
# Sourced from a suite's `setup()`, from any bats directory, by the same
# repo-root-absolute path `path.sh` documents:
#
#   . "$REPO_ROOT/.gaia/tests/helpers/audit-path-classes.sh"
#
# audit_scope_init has no fallback definition: a root with no readable
# .gaia/audit/path-classes.json fails closed. A sandbox that exercises the
# resolver, the light router, or the merge gate therefore needs the file
# seeded, and seeding the committed one means the suite exercises the classes
# that ship rather than a mirror of them.

# seed_audit_path_classes <sandbox_directory>
#   Copies this repository's .gaia/audit/path-classes.json into
#   <sandbox_directory>/.gaia/audit/, and the two owners the classifier reads
#   `audited` globs from (.gaia/autonomy-protected-paths.json and
#   .gaia/scripts/audit-fix-verify-state-lib.sh) to their own paths. Returns
#   non-zero when the classes are missing or do not parse, so a seed that
#   copied nothing fails the setup.
seed_audit_path_classes() {
  local sandbox_directory="$1" root
  root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
  jq -e '.schema == 1' "$root/.gaia/audit/path-classes.json" >/dev/null 2>&1 || {
    echo "seed_audit_path_classes: no readable $root/.gaia/audit/path-classes.json" >&2
    return 1
  }
  mkdir -p "$sandbox_directory/.gaia/audit"
  cp "$root/.gaia/audit/path-classes.json" "$sandbox_directory/.gaia/audit/path-classes.json" || return 1
  mkdir -p "$sandbox_directory/.gaia/scripts"
  cp "$root/.gaia/autonomy-protected-paths.json" "$sandbox_directory/.gaia/autonomy-protected-paths.json" || return 1
  cp "$root/.gaia/scripts/audit-fix-verify-state-lib.sh" "$sandbox_directory/.gaia/scripts/audit-fix-verify-state-lib.sh"
}
