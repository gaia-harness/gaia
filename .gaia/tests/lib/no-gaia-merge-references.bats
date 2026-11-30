#!/usr/bin/env bats
#
# Repo-wide check: no tracked file outside the allowed set mentions the retired
# conflict-patch folder. A conflict is answered during the run, so a shipped
# instruction, script, rule or wiki page that still names the folder describes
# behavior that no longer exists. The allowed set is the history ledgers, the
# migration note that tells an adopter to delete a leftover folder, and test
# infrastructure, which builds the folder as a fixture to prove it is now an
# ordinary directory.

# shellcheck disable=SC2034 # read by the sourced helpers/retired-name-scan.sh
RETIRED_NAMES=('.gaia-merge')

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  # The repository the helpers scan.
  # shellcheck disable=SC2034 # read by the sourced helpers/retired-name-scan.sh
  SCAN_ROOT="$REPO_ROOT"
  # shellcheck source=helpers/retired-name-scan.sh
  . "$BATS_TEST_DIRNAME/helpers/retired-name-scan.sh"
}

# Whether a tracked path is exempt from the check.
is_allowed_path() {
  case "$1" in
    CHANGELOG.md | wiki/meta/* | .gaia/migrations/2.0.0.md) return 0 ;;
    .gaia/tests/* | .gaia/scripts/tests/* | *.test.ts) return 0 ;;
  esac
  return 1
}

# bats test_tags=whole-tree
@test "no tracked shipped file names the retired folder" {
  run run_check
  if [ "$status" -ne 0 ]; then
    printf 'offending paths:\n%s\n' "$output" >&2
    return 1
  fi
}
