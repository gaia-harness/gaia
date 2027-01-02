#!/usr/bin/env bash
# The sandbox and driver that call the merge gate's approval step on its own,
# for pr-merge-audit-check-approval.bats, which defines the edit_record that
# step_setup calls. Source it from `setup()`.
#
# The suite reads the variables set here, which the linter cannot see.
# shellcheck disable=SC2034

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
