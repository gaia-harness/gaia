#!/usr/bin/env bats
# Tests for the AWAITING_REVIEW verdict of .gaia/scripts/pr-wait-merge.sh: CI has
# passed, and GitHub holds the merge for a person's review. `gh` is the stub of
# helpers/pr-wait-merge-stub.sh, which runs the script's own check filters.
#
# Run: .gaia/scripts/bats5.sh .gaia/scripts/tests/pr-wait-merge-review.bats < /dev/null
# Assertion style: .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  WAIT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)/.gaia/scripts/pr-wait-merge.sh"
  # shellcheck disable=SC2034 # the stub helper reads it
  TEMPORARY_DIRECTORY="$BATS_TEST_TMPDIR"
  . "$BATS_TEST_DIRNAME/helpers/pr-wait-merge-stub.sh"
}

# The stub's view line for an open pull request into main.
open_with_review() { # <mergeable> <review decision>
  printf 'OPEN\t%s\tmain\t%s' "$1" "$2"
}

@test "once CI has passed and only a review is missing, the wait ends at the first read with exit 9" {
  stub_required "$(open_with_review MERGEABLE REVIEW_REQUIRED)" "$TWO_DECLARED" '' "$BOTH_PASSED"
  run --separate-stderr bash "$WAIT" --pr 7 --interval 0
  [ "$status" -eq 9 ] || { echo "status $status: $output"; return 1; }
  [ "$output" = AWAITING_REVIEW ] || return 1
  grep -qF 'until somebody other than the author' <<<"$stderr" || return 1
  [ "$(view_calls)" -eq 1 ]
}

@test "a review that asked for changes ends the wait too, and the message says so" {
  stub_required "$(open_with_review MERGEABLE CHANGES_REQUESTED)" "$TWO_DECLARED" '' "$BOTH_PASSED"
  run --separate-stderr bash "$WAIT" --pr 7 --interval 0
  [ "$status" -eq 9 ] || { echo "status $status: $output"; return 1; }
  grep -qF 'a reviewer asked' <<<"$stderr"
}

@test "a branch that requires a review and no check ends the wait too" {
  stub_required "$(open_with_review MERGEABLE REVIEW_REQUIRED)" '' '' '[]'
  run --separate-stderr bash "$WAIT" --pr 7 --interval 0
  [ "$status" -eq 9 ]
}

@test "the wait goes on while anything but a review is missing, and a failed check or a conflict still comes first (case table)" {
  local expected mergeable review checks
  while IFS='|' read -r expected mergeable review checks; do
    echo "case: $mergeable, review ${review:-none}, $checks -> $expected"
    case "$checks" in
      passed) checks="$BOTH_PASSED" ;;
      pending) checks='[{"name":"Shellcheck and bats","bucket":"pass"},{"name":"Audit CI Tests","bucket":"pending"}]' ;;
      absent) checks='[{"name":"Shellcheck and bats","bucket":"pass"}]' ;;
      failed) checks='[{"name":"Shellcheck and bats","bucket":"fail"}]' ;;
    esac
    stub_required "$(open_with_review "$mergeable" "$review")" "$TWO_DECLARED" '' "$checks"
    run --separate-stderr bash "$WAIT" --pr 7 --interval 0 --attempts 2
    [ "$output" = "$expected" ] || { echo "got $output"; return 1; }
  done <<'CASES'
TIMEOUT|MERGEABLE|REVIEW_REQUIRED|pending
TIMEOUT|MERGEABLE|REVIEW_REQUIRED|absent
TIMEOUT|UNKNOWN|REVIEW_REQUIRED|passed
TIMEOUT|MERGEABLE||passed
TIMEOUT|MERGEABLE|APPROVED|passed
CHECK_FAILED|MERGEABLE|REVIEW_REQUIRED|failed
CONFLICTING|CONFLICTING|REVIEW_REQUIRED|passed
CASES
}

@test "a required check that cannot be read never counts as passed" {
  stub_required "$(open_with_review MERGEABLE REVIEW_REQUIRED)" '-' '' "$BOTH_PASSED"
  run --separate-stderr bash "$WAIT" --pr 7 --interval 0 --attempts 2
  [ "$status" -eq 5 ]
}

@test "--until-green never ends for a missing review, since the audit waits for CI before anybody reviews" {
  stub_required "$(open_with_review MERGEABLE REVIEW_REQUIRED)" "$TWO_DECLARED" '' "$BOTH_PASSED"
  run --separate-stderr bash "$WAIT" --pr 7 --interval 0 --until-green
  [ "$status" -eq 0 ] || return 1
  [ "$output" = GREEN ] || return 1
  # The audit reads a branch that requires no check from this exit.
  stub_required "$(open_with_review MERGEABLE REVIEW_REQUIRED)" '' '' '[]'
  run --separate-stderr bash "$WAIT" --pr 7 --interval 0 --until-green
  [ "$status" -eq 5 ]
}
