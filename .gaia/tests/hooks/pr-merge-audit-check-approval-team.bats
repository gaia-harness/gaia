#!/usr/bin/env bats

# Tests for .claude/hooks/pr-merge-audit-check-approval.sh in a project that
# works as a team. GitHub holds each merge there for a teammate's review, so the
# merge gate asks the person only about a merge that goes past it with --admin.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/pr-merge-audit-check-approval-team.bats < /dev/null
# Assertion style: .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

TEAM='{"project_mode":"team","merge_approval":true}'
PULL_REQUEST_URL='https://github.com/test-owner/test-repo/pull/12'

setup() {
  . "$BATS_TEST_DIRNAME/helpers/merge-gate-cases.sh"
  . "$BATS_TEST_DIRNAME/helpers/merge-approval-step.sh"
  step_setup
}

# bats test_tags=protected
@test "in a team only a merge with --admin is asked about, in each spelling gh reads as on (case table)" {
  local expected flags
  origin_holds main "$TEAM"
  while IFS='|' read -r expected flags; do
    echo "case: $flags -> $expected"
    run_step "12 --squash --match-head-commit HEAD $flags"
    assert_decision "$expected" || return 1
  done <<'CASES'
allow|
allow|--auto
allow|--admin=false
allow|--admin=0
allow|--admin --admin=false
allow|--subject --admin
ask|--admin
ask|--admin=true
ask|--admin=false --admin
CASES
}

@test "the question about --admin says what it goes past, and a maintenance branch gets it too" {
  origin_holds main "$TEAM"
  edit_record '.headRefName = "wiki/2027-01-03-0100"'
  run_step '12 --squash --admin --match-head-commit HEAD'
  assert_decision ask || return 1
  [ "$(reason)" = "Merge pull request #12, \"feat: x\"? This project wants a teammate's approval before a merge, and --admin merges without waiting for it. Review it: $PULL_REQUEST_URL. Without your approval it stays open." ]
}

# bats test_tags=protected
@test "a merge with --admin names its head, and a project without required approval is not asked about it (case table)" {
  local expected project flags
  while IFS='|' read -r expected flags project; do
    echo "case: $project, $flags -> $expected"
    origin_holds main "$project"
    run_step "12 --squash --admin $flags"
    assert_decision "$expected" || return 1
  done <<'CASES'
deny||{"project_mode":"team","merge_approval":true}
allow||{"project_mode":"team","merge_approval":false}
allow||{}
ask|--match-head-commit HEAD|{"project_mode":"solo","merge_approval":true}
CASES
}

# bats test_tags=protected
@test "an unattended run never merges past a teammate's review, even with may_merge true (case table)" {
  local expected flags project
  mkdir -p "$REPO/.gaia/local/protected"
  echo '{"enabled":true,"expires_at":"2999-01-01T00:00:00Z","may_merge":true}' > "$REPO/.gaia/local/protected/autonomy.json"
  while IFS='|' read -r expected flags project; do
    echo "case: $project, $flags -> $expected"
    origin_holds main "$project"
    run_step "12 --squash --match-head-commit HEAD $flags"
    assert_decision "$expected" || return 1
  done <<'CASES'
allow||{"project_mode":"team","merge_approval":true}
deny|--admin|{"project_mode":"team","merge_approval":true}
deny|--admin|{
allow|--admin|{"project_mode":"solo","merge_approval":true}
allow|--admin|{"project_mode":"team"}
CASES
}
