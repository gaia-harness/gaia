#!/usr/bin/env bats

# Tests for .claude/hooks/pr-merge-audit-check-approval.sh in a project that
# works as a team. GitHub holds a merge there for a teammate's review, so the
# merge gate asks the person only about one with --admin, which goes past that,
# and about one that GitHub neither holds for a review nor shows as approved.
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
  edit_record '.reviewDecision = "REVIEW_REQUIRED"'
}

# bats test_tags=protected
@test "where GitHub holds the merge for a review, only --admin is asked about, in each spelling gh reads as on (case table)" {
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
@test "a headless session is asked about every merge with --admin and about no other, whatever the setting (case table)" {
  local entrypoint expected flags project
  edit_record '.headRefName = "wiki/2027-01-03-0100"'
  while IFS='|' read -r entrypoint expected flags project; do
    echo "case: $entrypoint, $project, $flags -> $expected"
    origin_holds main "$project"
    CLAUDE_CODE_ENTRYPOINT="$entrypoint" run_step "12 --squash --match-head-commit HEAD $flags"
    assert_decision "$expected" || return 1
  done <<'CASES'
sdk-cli|ask|--admin|{"project_mode":"team","merge_approval":true}
sdk-cli|ask|--admin|{"project_mode":"solo","merge_approval":true}
sdk-cli|ask|--admin|{
sdk-cli|ask|--admin|{}
claude-desktop|ask|--admin|{}
sdk-cli|allow||{}
sdk-cli|allow||{"project_mode":"team","merge_approval":true}
sdk-cli|allow|--admin=false|{}
cli|allow|--admin|{}
CASES
  CLAUDE_CODE_ENTRYPOINT=sdk-cli run_step '12 --squash --admin --match-head-commit HEAD'
  [ "$(reason)" = "Merge pull request #12, \"feat: x\"? --admin merges past the rules GitHub has for the branch. Review it: $PULL_REQUEST_URL. Without your approval it stays open." ]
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
ask|--match-head-commit HEAD|{
CASES
}

# bats test_tags=protected
@test "in a team a merge is asked about unless GitHub holds it for a review or has an approval, and the question says why (case table)" {
  local expected decision
  origin_holds main "$TEAM"
  while IFS='|' read -r expected decision; do
    echo "case: $decision -> $expected"
    edit_record ".reviewDecision = $decision"
    run_step '12 --squash --match-head-commit HEAD'
    assert_decision "$expected" || return 1
  done <<'CASES'
allow|"REVIEW_REQUIRED"
allow|"APPROVED"
ask|"CHANGES_REQUESTED"
ask|null
ask|""
CASES
  [ "$(reason)" = "Merge pull request #12, \"feat: x\"? This project wants a teammate's approval before a merge. GitHub shows none on this pull request and does not say that it holds the merge for one. Review it: $PULL_REQUEST_URL. Without your approval it stays open." ] || return 1

  run_step '12 --squash'
  assert_decision deny || return 1
  reason | grep -qF -- "--match-head-commit $HEAD_SHA" || return 1

  # The pull request the command names decides, not the current branch's own.
  edit_record '.number = 31 | .reviewDecision = "REVIEW_REQUIRED"' numbered-record.json
  run_step '31 --squash'
  assert_decision allow || return 1

  rm "$MGF_STUB_DIRECTORY"/*record.json
  run_step '12 --squash --match-head-commit HEAD'
  assert_decision ask
}

# bats test_tags=protected
@test "an unattended run never merges with --admin, and where a teammate may have to approve only what GitHub holds or has approved (case table)" {
  local expected flags decision project
  mkdir -p "$REPO/.gaia/local/protected"
  echo '{"enabled":true,"expires_at":"2999-01-01T00:00:00Z","may_merge":true}' > "$REPO/.gaia/local/protected/autonomy.json"
  while IFS='|' read -r expected flags decision project; do
    echo "case: $project, review ${decision:-none}, $flags -> $expected"
    origin_holds main "$project"
    edit_record ".reviewDecision = \"$decision\""
    run_step "12 --squash --match-head-commit HEAD $flags"
    assert_decision "$expected" || return 1
  done <<'CASES'
allow||REVIEW_REQUIRED|{"project_mode":"team","merge_approval":true}
allow||APPROVED|{"project_mode":"team","merge_approval":true}
deny||CHANGES_REQUESTED|{"project_mode":"team","merge_approval":true}
deny|||{"project_mode":"team","merge_approval":true}
allow||REVIEW_REQUIRED|{
deny|||{
allow|||{"project_mode":"solo","merge_approval":true}
allow|||{}
deny|--admin|APPROVED|{"project_mode":"team","merge_approval":true}
deny|--admin|APPROVED|{
deny|--admin||{"project_mode":"solo","merge_approval":true}
deny|--admin||{}
CASES

  origin_holds main "$TEAM"
  edit_record '.reviewDecision = "CHANGES_REQUESTED"'
  run_step '12 --squash --match-head-commit HEAD'
  reason | grep -qF -- 'report that the pull request waits for a new review, and stop' || return 1
  reason | grep -qF -- 'autonomy-park.sh' && return 1
  edit_record '.reviewDecision = ""'
  run_step '12 --squash --match-head-commit HEAD'
  reason | grep -qF -- 'autonomy-park.sh --reason merge-ready --pr <n> --root'
}
