#!/usr/bin/env bats

# Tests for .claude/hooks/pr-merge-audit-check-approval.sh, the last step of the
# merge gate: where project_mode is solo and merge_approval is true, a merge the
# gate would allow is answered with a permissionDecision ask, which Claude Code
# puts to the person.
#
# Starting the whole gate costs seconds, so only the tests that prove each way
# through it ends in this step do that (`run_gate`, on the sandbox of
# pr-merge-audit-check.bats). Every other case calls gate_allow_merge itself
# (`run_step`), with the real libraries, git and a stubbed gh.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/pr-merge-audit-check-approval.bats < /dev/null
# Assertion style: .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

APPROVAL_ON='{"project_mode":"solo","merge_approval":true}'
APPROVAL_OFF='{"project_mode":"solo","merge_approval":false}'
PULL_REQUEST_URL='https://github.com/test-owner/test-repo/pull/12'
OTHER_HEAD='0123456789abcdef0123456789abcdef01234567'

setup() {
  . "$BATS_TEST_DIRNAME/helpers/merge-gate-cases.sh"
  . "$BATS_TEST_DIRNAME/helpers/bypass-post-assertions.sh"
}

# --- the step on its own ------------------------------------------------------

# step_setup: REPO, a repository with one commit whose origin has an empty main
# that origin/HEAD names, and pull request 12 as gh describes it.
step_setup() {
  . "$BATS_TEST_DIRNAME/helpers/merge-gate-fixture.sh"
  MGF_REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  REPO="$BATS_TEST_TMPDIR/repo"
  CATCHUP_ORIGIN="$BATS_TEST_TMPDIR/origin.git"
  git init --quiet --bare --initial-branch=main "$CATCHUP_ORIGIN"
  git init --quiet --initial-branch=feature "$REPO"
  git -C "$REPO" config user.email test@example.com
  git -C "$REPO" config user.name Test
  git -C "$REPO" config commit.gpgsign false
  git -C "$REPO" commit --quiet --allow-empty -m init
  git -C "$REPO" remote add origin "$CATCHUP_ORIGIN"
  origin_holds main ''
  git -C "$REPO" remote set-head origin main
  mgf_install_gh_stub
  mgf_record 12 false 'feat: x' apps/web/app/x.ts
  edit_record ".url = \"$PULL_REQUEST_URL\""
  HEAD_SHA="$(git -C "$REPO" rev-parse HEAD)"
}

# origin_holds <branch> <project.json content, or nothing for no file>: put the
# file on that branch of origin, fetched.
origin_holds() {
  local tree='' blob commit
  if [ -n "$2" ]; then
    blob="$(printf '%s' "$2" | git -C "$REPO" hash-object -w --stdin)"
    tree="$(printf '100644 blob %s\tproject.json\n' "$blob" | git -C "$REPO" mktree)"
    tree="$(printf '040000 tree %s\t.gaia\n' "$tree" | git -C "$REPO" mktree)"
  else
    tree="$(git -C "$REPO" mktree </dev/null)"
  fi
  commit="$(git -C "$REPO" commit-tree "$tree" -m "$1")"
  git -C "$REPO" push --quiet --force origin "$commit:refs/heads/$1"
}

# own_copy <json>: the checked-out branch's .gaia/project.json.
own_copy() {
  mkdir -p "$REPO/.gaia"
  printf '%s' "$1" > "$REPO/.gaia/project.json"
}

# run_step <merge arguments>: gate_allow_merge for `gh pr merge <arguments>`,
# as the gate reaches it once every check has allowed the merge. HEAD in the
# arguments stands for the pull request's head.
run_step() {
  # shellcheck disable=SC2016 # the inner bash expands its own variables
  run --separate-stderr bash -c '
    set -uo pipefail
    command_line="$1" tree_root="$2" _gate_payload_cwd="$2" _repository_root_directory="$3"
    gate_scope_note="" gate_arm_note=""
    hooks="$3/.claude/hooks"
    cd "$2" || exit 9
    . "$3/.gaia/scripts/autonomy-lib.sh"
    . "$hooks/lib/repo-scope.sh"
    eval "$(sed -n "/^gate_emit_deny() {/,/^}/p" "$hooks/pr-merge-audit-check.sh")"
    . "$hooks/pr-merge-audit-check-binding.sh"
    . "$hooks/pr-merge-audit-check-bypass.sh"
    . "$hooks/pr-merge-audit-check-approval.sh"
    gate_allow_merge
    exit 9
  ' _ "gh pr merge ${1//HEAD/$HEAD_SHA}" "$REPO" "$MGF_REPO_ROOT"
}

# --- the whole gate -----------------------------------------------------------

# set_project <json>: the default branch's .gaia/project.json, fetched, with the
# sandbox's branch starting from it.
set_project() {
  catchup_base_commit .gaia/project.json "$1"
  git -C "$REPO" merge --quiet --ff-only refs/remotes/origin/main
}

run_gate() {
  mgf_run_merge "gh pr merge $1"
}

# --- shared -------------------------------------------------------------------

# edit_record <jq filter> [<target file>]: change what `gh pr view` answers.
edit_record() {
  jq -c "$1" "$MGF_STUB_DIRECTORY/record.json" > "$BATS_TEST_TMPDIR/record.next"
  mv "$BATS_TEST_TMPDIR/record.next" "$MGF_STUB_DIRECTORY/${2:-record.json}"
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
@test "the gate puts a merge it allows to the person, once the command names the head, and still refuses what it refused" {
  local head
  merge_gate_cases_setup
  set_project "$APPROVAL_ON"
  mgf_commit .gaia/project.json "$APPROVAL_OFF"
  in_scope_pr
  edit_record ".url = \"$PULL_REQUEST_URL\""
  head="$(git -C "$REPO" rev-parse HEAD)"
  run_gate "12 --squash --match-head-commit $head"
  assert_decision deny || return 1
  reason | grep -qF 'has no audit record' || return 1
  mgf_audit_record 12 clean >/dev/null
  run_gate '12 --squash --delete-branch'
  assert_decision deny || return 1
  reason | grep -qxF -- "  gh pr merge 12 --squash --delete-branch --match-head-commit $head" || return 1
  mgf_run_merge "$(reason | sed -n 's/^  \(gh pr merge .*\)$/\1/p')"
  assert_decision ask || return 1
  [ "$(reason)" = "Merge pull request #12, \"feat: x\"? This project asks for your approval before each merge. Review it: $PULL_REQUEST_URL. Without your approval it stays open." ]
}

@test "every way through the gate ends in the approval step (case table)" {
  local way head saved="$BATS_TEST_TMPDIR/saved"
  merge_gate_cases_setup
  set_project "$APPROVAL_ON"
  mkdir "$saved"
  cp -Rp "$REPO" "$saved/repo"
  # The last three share one checkout: each adds to what the one before it left.
  for way in exempt dependency-update-with-code out-of-scope clean-record-beside-a-bypass another-pull-request; do
    echo "case: $way"
    case "$way" in
      exempt)
        mgf_commit apps/web/app/x.ts '// a comment'
        mgf_record 12 false 'docs: comment' apps/web/app/x.ts
        plant_exempt_bundle "$REPO" exempt
        ;;
      dependency-update-with-code)
        rm -rf "$REPO" && cp -Rp "$saved/repo" "$REPO"
        cp "$MGF_REPO_ROOT/.gaia/scripts/chore-deps-skip.sh" "$REPO/.gaia/scripts/"
        cp "$MGF_LIBRARY_DIRECTORY/gaia-packages.sh" "$MGF_LIBRARY_DIRECTORY/safe-read.sh" "$REPO/.claude/hooks/lib/"
        mgf_commit package.json '{}' apps/web/app/x.ts 'export const x = 1'
        mgf_record 12 false 'chore(deps): bump' package.json apps/web/app/x.ts
        mgf_audit_record 12 clean >/dev/null
        ;;
      out-of-scope)
        rm -rf "$REPO" && cp -Rp "$saved/repo" "$REPO"
        mgf_commit wiki/page.md doc
        mgf_record 12 false 'docs: page' wiki/page.md
        ;;
      clean-record-beside-a-bypass) mgf_audit_record 12 clean >/dev/null ;;
      another-pull-request)
        edit_record ".number = 31 | .title = \"feat: other\" | .headRefOid = \"$OTHER_HEAD\"" numbered-record.json
        mgf_audit_record 31 clean "$OTHER_HEAD" >/dev/null
        ;;
    esac
    head="$(git -C "$REPO" rev-parse HEAD)"
    if [ "$way" = another-pull-request ]; then
      run_gate "31 --squash --match-head-commit $OTHER_HEAD"
      reason | grep -qF -- 'Merge pull request #31, "feat: other"?' || return 1
    else
      run_gate "12 --squash --match-head-commit $head"
    fi
    assert_decision ask || return 1
  done
}

@test "the gate lets a maintenance run's merge through, and an unattended run's only where may_merge allows it" {
  merge_gate_cases_setup
  set_project "$APPROVAL_ON"
  git -C "$REPO" checkout --quiet -b wiki/2027-01-03-0100
  in_scope_pr
  mgf_audit_record 12 clean >/dev/null
  run_gate '12 --squash'
  assert_decision allow || return 1
  echo '{"enabled":true,"expires_at":"2999-01-01T00:00:00Z","may_merge":false}' > "$REPO/.gaia/local/protected/autonomy.json"
  run_gate '12 --squash'
  assert_decision deny
}

@test "the setting decides whether a merge is asked about (case table)" {
  local project expected
  step_setup
  while IFS='|' read -r expected project; do
    echo "case: ${project:-no file} -> $expected"
    origin_holds main "$project"
    run_step '12 --squash --match-head-commit HEAD'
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
  local project source
  step_setup
  for source in local github; do
    [ "$source" = local ] || git -C "$REPO" remote set-head origin --delete
    for project in '{"project_mode":"solo",' '[]' $'\n'; do
      echo "case: $source '$project'"
      origin_holds main "$project"
      run_step '12 --squash --match-head-commit HEAD'
      assert_decision ask || return 1
      reason | grep -qF -- 'GAIA could not read .gaia/project.json' || return 1
    done
  done
}

# What each state leaves the gate to find the default branch by:
# origin-head: this clone's origin/HEAD names it. no-origin-head: that is unset.
# gone: it names a branch this clone does not have. never-fetched: this clone has
# no default branch of origin's at all. leftover-main: the default branch is
# trunk, and an old main says the opposite. no-answer: unset, and GitHub fails.
# bats test_tags=protected
@test "the default branch's copy decides, never the pull request's own, and a copy nobody can read asks (case table)" {
  local default_copy other_copy state expected default_branch
  while IFS='|' read -r default_copy other_copy state expected; do
    echo "case: default branch $default_copy, pull request $other_copy, $state -> $expected"
    rm -rf "$REPO" "$CATCHUP_ORIGIN" "$BATS_TEST_TMPDIR/gh-stub"
    step_setup
    own_copy "{\"project_mode\":\"solo\",\"merge_approval\":$other_copy}"
    default_branch=main
    [ "$state" = origin-head ] || git -C "$REPO" remote set-head origin --delete
    case "$state" in
      gone) git -C "$REPO" symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/old-name ;;
      leftover-main)
        origin_holds main "{\"project_mode\":\"solo\",\"merge_approval\":$other_copy}"
        git -C "$CATCHUP_ORIGIN" symbolic-ref HEAD refs/heads/trunk
        default_branch=trunk
        ;;
      no-answer) touch "$MGF_STUB_DIRECTORY/graphql-fails" ;;
    esac
    origin_holds "$default_branch" "{\"project_mode\":\"solo\",\"merge_approval\":$default_copy}"
    [ "$state" != never-fetched ] || git -C "$REPO" update-ref -d refs/remotes/origin/main
    run_step '12 --squash --match-head-commit HEAD'
    assert_decision "$expected" || return 1
    # Only a clone that cannot name the branch itself pays for a GitHub read.
    if [ "$state" = origin-head ]; then
      grep -qF 'api graphql' "$MGF_GH_LOG" && return 1
    fi
  done <<'CASES'
true|false|origin-head|ask
false|true|origin-head|allow
true|false|no-origin-head|ask
false|true|no-origin-head|allow
true|false|gone|ask
false|true|gone|allow
true|false|never-fetched|ask
false|true|never-fetched|allow
true|false|leftover-main|ask
false|true|leftover-main|allow
false|false|no-answer|ask
CASES
}

# The allowed rows name no head: only a merge that is asked about needs one.
@test "a maintenance branch's own merge goes on without asking, and no other branch's does (case table)" {
  local branch named_number expected flags
  step_setup
  origin_holds main "$APPROVAL_ON"
  while IFS='|' read -r branch named_number expected; do
    echo "case: $branch merges $named_number -> $expected"
    edit_record ".headRefName = \"$branch\""
    edit_record ".number = $named_number" numbered-record.json
    flags=''
    [ "$expected" = allow ] || flags=' --match-head-commit HEAD'
    run_step "$named_number --squash$flags"
    assert_decision "$expected" || return 1
  done <<'CASES'
wiki/2027-01-03-0100|12|allow
fitness/2027-01-03-0100|12|allow
cleanse/2027-01-03-0100|12|allow
residue/2027-01-03-0100|12|allow
wiki/2027-01-03-0100|31|ask
wiki/docs|12|ask
wiki/2027-01-03-0100-notes|12|ask
fitness/step-counter|12|ask
cleanse/old-css|12|ask
residue/notes|12|ask
codify/2027-01-03-0100|12|ask
update/v2.6.0-2027-01-03-0100|12|ask
deps/2027-01-03-0100|12|ask
debt/12-x|12|ask
CASES
}

@test "a dependency update goes on without asking only while it changes nothing but manifests and says so in its title (case table)" {
  local title files expected
  step_setup
  origin_holds main "$APPROVAL_ON"
  mkdir -p "$REPO/.gaia/scripts" "$REPO/.claude/hooks/lib"
  cp "$MGF_REPO_ROOT/.gaia/scripts/chore-deps-skip.sh" "$REPO/.gaia/scripts/"
  . "$BATS_TEST_DIRNAME/helpers/package-fixture.sh"
  write_builtin_descriptor "$REPO"
  cp "$MGF_REPO_ROOT/.claude/hooks/lib/gaia-packages.sh" "$MGF_REPO_ROOT/.claude/hooks/lib/safe-read.sh" "$REPO/.claude/hooks/lib/"
  while IFS='|' read -r title files expected; do
    echo "case: $title, $files -> $expected"
    # shellcheck disable=SC2086 # one argument per path
    mgf_record 12 false "$title" $files
    run_step '12 --squash --match-head-commit HEAD'
    assert_decision "$expected" || return 1
  done <<'CASES'
chore(deps): bump|package.json pnpm-lock.yaml|allow
chore(deps): bump|package.json apps/web/app/x.ts|ask
feat: bump|package.json pnpm-lock.yaml|ask
CASES
}

# bats test_tags=protected
@test "while the unattended switch is live the step never asks, and an expired one changes nothing (case table)" {
  local may_merge offset_seconds expected
  step_setup
  origin_holds main "$APPROVAL_ON"
  mkdir -p "$REPO/.gaia/local/protected"
  while IFS='|' read -r may_merge offset_seconds expected; do
    echo "case: may_merge $may_merge, expires in ${offset_seconds}s -> $expected"
    jq -n -c --argjson may_merge "$may_merge" --argjson offset "$offset_seconds" \
      '{enabled: true, expires_at: (now + $offset | floor | todate), may_merge: $may_merge}' \
      > "$REPO/.gaia/local/protected/autonomy.json"
    run_step '12 --squash --match-head-commit HEAD'
    assert_decision "$expected" || return 1
  done <<'CASES'
true|3600|allow
true|-60|ask
false|-60|ask
CASES
}

@test "a pull request whose title and link gh does not give is asked about by its number" {
  step_setup
  origin_holds main "$APPROVAL_ON"
  edit_record 'del(.title, .url)'
  run_step '12 --squash --match-head-commit HEAD'
  assert_decision ask || return 1
  [ "$(reason)" = 'Merge pull request #12? This project asks for your approval before each merge. Without your approval it stays open.' ]
}

# bats test_tags=protected
@test "a merge that would be asked about is refused without the head of the pull request it names (case table)" {
  local arguments head
  step_setup
  origin_holds main "$APPROVAL_ON"
  edit_record ".number = 31 | .headRefOid = \"$OTHER_HEAD\"" numbered-record.json
  while IFS='|' read -r arguments head; do
    echo "case: $arguments"
    run_step "$arguments"
    assert_decision deny || return 1
    reason | grep -qxF -- "  gh pr merge $arguments --match-head-commit ${head//HEAD/$HEAD_SHA}" || return 1
  done <<CASES
12 --squash|HEAD
--squash|HEAD
31 --squash|$OTHER_HEAD
CASES
}

# bats test_tags=protected
@test "only a command that cancels a queued merge and does nothing else goes on without asking (case table)" {
  local flags expected
  step_setup
  origin_holds main "$APPROVAL_ON"
  while IFS='|' read -r expected flags; do
    echo "case: $flags -> $expected"
    run_step "$flags"
    assert_decision "$expected" || return 1
  done <<'CASES'
allow|12 --disable-auto
allow|--disable-auto 12
allow|--disable-auto
ask|12 --disable-auto=false --match-head-commit HEAD
ask|12 --disable-auto --disable-auto=false --match-head-commit HEAD
ask|12 --squash --subject --disable-auto --match-head-commit HEAD
ask|12 --squash --disable-auto --match-head-commit HEAD
CASES
}
