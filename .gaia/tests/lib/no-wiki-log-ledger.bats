#!/usr/bin/env bats
#
# Repo-wide check: no tracked file outside the allowed set names the retired
# wiki change ledger or its CLI writer. Every writer inserted at one anchor of
# one shared file, so two branches that each wrote a line conflicted on merge;
# with no file to write, the conflict cannot recur. A shipped instruction,
# script, rule or wiki page that names the ledger again either writes it or
# describes a file that no longer exists. The allowed set is the history
# ledgers, the migration notes that move an adopter's leftover ledger, and test
# infrastructure.

# shellcheck disable=SC2034 # read by the sourced helpers/retired-name-scan.sh
RETIRED_NAMES=('wiki/log.md' 'log-prepend')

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
    CHANGELOG.md | wiki/meta/* | .gaia/migrations/*) return 0 ;;
    .gaia/tests/* | .gaia/scripts/tests/* | *.test.ts) return 0 ;;
  esac
  return 1
}

# bats test_tags=whole-tree
@test "no tracked shipped file names the retired wiki ledger or its writer" {
  run run_check
  if [ "$status" -ne 0 ]; then
    printf 'offending paths:\n%s\n' "$output" >&2
    return 1
  fi
}
