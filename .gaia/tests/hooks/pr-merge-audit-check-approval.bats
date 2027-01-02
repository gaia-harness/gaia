#!/usr/bin/env bats

# Tests for .claude/hooks/pr-merge-audit-check-approval.sh, the last step of the
# merge gate: where project_mode is solo and merge_approval is true, a merge the
# gate would allow is answered with a permissionDecision ask, which Claude Code
# puts to the person. pr-merge-audit-check.bats says how every case drives the
# hook.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/pr-merge-audit-check-approval.bats < /dev/null
# Assertion style: .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

APPROVAL_ON='{"project_mode":"solo","merge_approval":true}'
PULL_REQUEST_URL='https://github.com/test-owner/test-repo/pull/12'

setup() {
  . "$BATS_TEST_DIRNAME/helpers/merge-gate-cases.sh"
  . "$BATS_TEST_DIRNAME/helpers/bypass-post-assertions.sh"
  merge_gate_cases_setup
}

# fresh_repository: the sandbox as setup builds it, for a case table's next row.
fresh_repository() {
  rm -rf "$REPO" "$BATS_TEST_TMPDIR/gh-stub" "$CATCHUP_ORIGIN"
  merge_gate_cases_setup
}

# set_project <json>: the default branch's .gaia/project.json, fetched, with the
# sandbox's branch starting from it.
set_project() {
  catchup_base_commit .gaia/project.json "$1"
  git -C "$REPO" merge --quiet --ff-only refs/remotes/origin/main
}

# edit_record <jq filter> [<target file>]: change what `gh pr view` answers.
edit_record() {
  jq -c "$1" "$MGF_STUB_DIRECTORY/record.json" > "$BATS_TEST_TMPDIR/record.next"
  mv "$BATS_TEST_TMPDIR/record.next" "$MGF_STUB_DIRECTORY/${2:-record.json}"
}

# reviewed_pr: an app change as pull request 12, with a link and a clean record.
reviewed_pr() {
  in_scope_pr
  edit_record ".url = \"$PULL_REQUEST_URL\""
  mgf_audit_record 12 clean >/dev/null
}

# assert_decision <ask|allow|deny>
assert_decision() {
  case "$1" in
    ask)
      [ "$status" -eq 0 ] || return 1
      [ "$(jq -r '.hookSpecificOutput.permissionDecision' <<<"$output")" = ask ] \
        || { printf 'expected an ask, got: %s\n' "${output:-an allow}" >&2; return 1; }
      ;;
    allow) assert_allowed ;;
    deny) assert_denied ;;
    *) return 1 ;;
  esac
}

# bats test_tags=protected
@test "a merge the gate allows is put to the person, and one it refuses is still refused" {
  set_project "$APPROVAL_ON"
  in_scope_pr
  edit_record ".url = \"$PULL_REQUEST_URL\""
  mgf_run_merge
  assert_decision deny || return 1
  mgf_audit_record 12 clean >/dev/null
  mgf_run_merge
  assert_decision ask || return 1
  [ "$(reason)" = "Merge pull request #12, \"feat: x\"? This project asks for your approval before each merge. Review it: $PULL_REQUEST_URL. Without your approval it stays open." ]
}

@test "the setting decides whether the gate asks (case table)" {
  local project expected
  while IFS='|' read -r expected project; do
    echo "case: ${project:-no file} -> $expected"
    fresh_repository
    [ -z "$project" ] || set_project "$project"
    reviewed_pr
    mgf_run_merge
    assert_decision "$expected" || return 1
  done <<'CASES'
allow|
allow|{}
allow|{"project_mode":"solo"}
allow|{"merge_approval":true}
allow|{"project_mode":"solo","merge_approval":false}
allow|{"project_mode":"team","merge_approval":false}
allow|{"project_mode":"team","merge_approval":true}
allow|{"project_mode":"solo","merge_approval":"true"}
ask|{"project_mode":"solo","merge_approval":true}
CASES
}

@test "a settings file that does not parse asks, and says so (case table)" {
  local project
  for project in '{"project_mode":"solo",' '[]' ' '; do
    echo "case: '$project'"
    fresh_repository
    set_project "$project"
    reviewed_pr
    mgf_run_merge
    assert_decision ask || return 1
    reason | grep -qF -- 'GAIA could not read .gaia/project.json' || return 1
  done
}

@test "the default branch's copy decides, and the checkout's only where that branch was never fetched (case table)" {
  local default_copy branch_copy fetched expected
  while IFS='|' read -r default_copy branch_copy fetched expected; do
    echo "case: default branch $default_copy, pull request $branch_copy, $fetched -> $expected"
    fresh_repository
    set_project "{\"project_mode\":\"solo\",\"merge_approval\":$default_copy}"
    mgf_commit .gaia/project.json "{\"merge_approval\":$branch_copy,\"project_mode\":\"solo\"}"
    reviewed_pr
    if [ "$fetched" = never-fetched ]; then
      # The record check needs a fetched base, so this pull request merges into
      # another branch.
      git -C "$CATCHUP_ORIGIN" branch release main
      git -C "$REPO" fetch --quiet origin
      edit_record '.baseRefName = "release"'
      git -C "$REPO" update-ref -d refs/remotes/origin/main
    fi
    mgf_run_merge
    assert_decision "$expected" || return 1
  done <<'CASES'
true|false|fetched|ask
false|true|fetched|allow
true|false|never-fetched|allow
false|true|never-fetched|ask
CASES
}

@test "every way the gate allows an ordinary merge asks (case table)" {
  local way command_line other_head='0123456789abcdef0123456789abcdef01234567'
  for way in exempt out-of-scope clean-record-beside-a-bypass another-pull-request dependency-update-with-code; do
    echo "case: $way"
    fresh_repository
    set_project "$APPROVAL_ON"
    command_line='gh pr merge 12 --squash'
    case "$way" in
      exempt)
        mgf_commit apps/web/app/x.ts '// a comment'
        mgf_record 12 false 'docs: comment' apps/web/app/x.ts
        plant_exempt_bundle "$REPO" exempt
        ;;
      dependency-update-with-code)
        cp "$MGF_REPO_ROOT/.gaia/scripts/chore-deps-skip.sh" "$REPO/.gaia/scripts/"
        cp "$MGF_LIBRARY_DIRECTORY/gaia-packages.sh" "$MGF_LIBRARY_DIRECTORY/safe-read.sh" "$REPO/.claude/hooks/lib/"
        mgf_commit package.json '{}' apps/web/app/x.ts 'export const x = 1'
        mgf_record 12 false 'chore(deps): bump' package.json apps/web/app/x.ts
        mgf_audit_record 12 clean >/dev/null
        ;;
      *)
        mgf_commit wiki/page.md doc
        mgf_record 12 false 'docs: page' wiki/page.md
        ;;
    esac
    case "$way" in
      clean-record-beside-a-bypass) mgf_audit_record 12 clean >/dev/null ;;
      another-pull-request)
        edit_record ".number = 31 | .title = \"feat: other\" | .headRefOid = \"$other_head\"" numbered-record.json
        mgf_record 12 false 'docs: page' wiki/page.md
        mgf_audit_record 31 clean "$other_head" >/dev/null
        command_line='gh pr merge 31 --squash'
        ;;
    esac
    mgf_run_merge "$command_line"
    assert_decision ask || return 1
    [ "$way" != another-pull-request ] || reason | grep -qF -- 'Merge pull request #31, "feat: other"?' || return 1
  done
}

@test "a maintenance branch's own merge goes on without asking, and no other branch's does (case table)" {
  local branch named_number expected
  while IFS='|' read -r branch named_number expected; do
    echo "case: $branch merges $named_number -> $expected"
    fresh_repository
    set_project "$APPROVAL_ON"
    git -C "$REPO" checkout --quiet -b "$branch"
    reviewed_pr
    if [ "$named_number" != 12 ]; then
      edit_record ".number = $named_number" numbered-record.json
      mgf_audit_record "$named_number" clean >/dev/null
      mgf_record 12 false 'feat: x' apps/web/app/x.ts
    fi
    mgf_run_merge "gh pr merge $named_number --squash"
    assert_decision "$expected" || return 1
  done <<'CASES'
wiki/2027-01-03-0100|12|allow
fitness/2027-01-03-0100|12|allow
cleanse/2027-01-03-0100|12|allow
residue/2027-01-03-0100|12|allow
wiki/2027-01-03-0100|31|ask
wiki/docs|12|ask
codify/2027-01-03-0100|12|ask
update/v2.6.0-2027-01-03-0100|12|ask
deps/2027-01-03-0100|12|ask
debt/12-x|12|ask
CASES
}

@test "a dependency update goes on without asking only while it changes nothing but manifests and says so in its title" {
  set_project "$APPROVAL_ON"
  cp "$MGF_REPO_ROOT/.gaia/scripts/chore-deps-skip.sh" "$REPO/.gaia/scripts/"
  cp "$MGF_LIBRARY_DIRECTORY/gaia-packages.sh" "$MGF_LIBRARY_DIRECTORY/safe-read.sh" "$REPO/.claude/hooks/lib/"
  mgf_commit package.json '{}'
  mgf_record 12 false 'chore(deps): bump' package.json pnpm-lock.yaml
  mgf_run_merge
  assert_decision allow || return 1
  mgf_record 12 false 'feat: bump' package.json pnpm-lock.yaml
  mgf_audit_record 12 clean >/dev/null
  mgf_run_merge
  assert_decision ask
}

# bats test_tags=protected
@test "while the unattended switch is live the switch decides, and the gate never asks (case table)" {
  local may_merge offset_seconds expected
  set_project "$APPROVAL_ON"
  reviewed_pr
  while IFS='|' read -r may_merge offset_seconds expected; do
    echo "case: may_merge $may_merge, expires in ${offset_seconds}s -> $expected"
    jq -n -c --argjson may_merge "$may_merge" --argjson offset "$offset_seconds" \
      '{enabled: true, expires_at: (now + $offset | floor | todate), may_merge: $may_merge}' \
      > "$REPO/.gaia/local/protected/autonomy.json"
    mgf_run_merge
    assert_decision "$expected" || return 1
  done <<'CASES'
true|3600|allow
false|3600|deny
true|-60|ask
false|-60|ask
CASES
}

@test "a pull request whose title and link gh does not give is asked about by its number" {
  set_project "$APPROVAL_ON"
  reviewed_pr
  edit_record 'del(.title, .url)'
  mgf_run_merge
  assert_decision ask || return 1
  [ "$(reason)" = 'Merge pull request #12? This project asks for your approval before each merge. Without your approval it stays open.' ]
}
