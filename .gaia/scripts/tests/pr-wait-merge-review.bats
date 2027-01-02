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

# stub_view_records <json> ...: the n-th `gh pr view` answers the n-th record, and
# the last one from then on. Like gh, it runs the caller's --jq over only the
# fields the caller's --json names. Call it after stub_required, which answers the rest.
stub_view_records() {
  printf '%s\n' "$@" >"$TEMPORARY_DIRECTORY/records.jsonl"
  rm -f "$TEMPORARY_DIRECTORY/argv.log"
  mv "$TEMPORARY_DIRECTORY/bin/gh" "$TEMPORARY_DIRECTORY/gh-other"
  cat >"$TEMPORARY_DIRECTORY/bin/gh" <<'EOF'
#!/usr/bin/env bash
[ "$1 $2" = "pr view" ] || exec bash "$STUB_DIRECTORY/gh-other" "$@"
printf '%s\n' "$*" >>"$STUB_DIRECTORY/argv.log"
record=$(sed -n "$(grep -c 'pr view' "$STUB_DIRECTORY/argv.log")p" "$STUB_DIRECTORY/records.jsonl")
[ -n "$record" ] || record=$(tail -n 1 "$STUB_DIRECTORY/records.jsonl")
while [ "$#" -gt 0 ]; do
  case "$1" in --json) fields="$2" ;; --jq) filter="$2" ;; esac
  shift
done
jq -c --arg fields "$fields" '($fields | split(",")) as $names | with_entries(select(.key as $key | $names | index($key)))' <<<"$record" | jq -r "$filter"
EOF
  chmod +x "$TEMPORARY_DIRECTORY/bin/gh"
}

# The record of an open pull request into main.
view_record() { # <merge state> <review decision> <draft>
  jq -cn --arg merge_state "$1" --arg review "$2" --argjson draft "$3" \
    '{state: "OPEN", mergeable: "MERGEABLE", baseRefName: "main", isDraft: $draft, mergeStateStatus: $merge_state, reviewDecision: $review}'
}

@test "the wait asks GitHub for every field the review verdict reads, with and without --repo" {
  local arguments
  for arguments in '' '--repo owner/name'; do
    stub_required '' "$TWO_DECLARED" '' "$BOTH_PASSED"
    stub_view_records "$(view_record BLOCKED CHANGES_REQUESTED false)"
    # shellcheck disable=SC2086 # no argument or two
    run --separate-stderr bash "$WAIT" --pr 7 --interval 0 $arguments
    [ "$output" = AWAITING_REVIEW ] || { echo "'$arguments': $output $stderr"; return 1; }
    stub_required '' "$TWO_DECLARED" '' "$BOTH_PASSED"
    stub_view_records "$(view_record BLOCKED REVIEW_REQUIRED true)"
    # shellcheck disable=SC2086
    run --separate-stderr bash "$WAIT" --pr 7 --interval 0 --attempts 2 $arguments
    [ "$output" = TIMEOUT ] || { echo "draft, '$arguments': $output"; return 1; }
  done
}

@test "requested changes that no longer block once CI has passed do not end the wait" {
  stub_required '' "$TWO_DECLARED" '' "$BOTH_PASSED"
  stub_view_records "$(view_record BLOCKED CHANGES_REQUESTED false)" "$(view_record CLEAN CHANGES_REQUESTED false)"
  run --separate-stderr bash "$WAIT" --pr 7 --interval 0 --attempts 2
  [ "$output" = TIMEOUT ] || { echo "$output"; return 1; }
}

@test "on a branch that requires no check, requested changes that stop blocking let the wait go on until the merge lands" {
  stub_required '' '' '' '[]'
  stub_view_records "$(view_record BLOCKED CHANGES_REQUESTED false)" "$(view_record CLEAN APPROVED false)" \
    "$(view_record CLEAN APPROVED false | jq -c '.state = "MERGED"')"
  run --separate-stderr bash "$WAIT" --pr 7 --interval 0 --attempts 3
  [ "$output" = MERGED ] || { echo "$output $stderr"; return 1; }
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
