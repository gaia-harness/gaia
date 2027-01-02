#!/usr/bin/env bash
# The sandbox and driver that call the merge gate's approval step on its own,
# and the assertions on its answer, for the pr-merge-audit-check-approval*.bats
# suites. Source it from `setup()`, after merge-gate-cases.sh.
#
# `status` and `output` are set by bats' own `run`, which the linter cannot see.
# shellcheck disable=SC2154

# step_setup: REPO, a repository with one commit whose origin has an empty main
# that origin/HEAD names, and pull request 12 as gh describes it.
step_setup() {
  unset CLAUDE_CODE_ENTRYPOINT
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
# as the gate reaches it once its unattended part has run and every check has
# allowed the merge. HEAD in the arguments stands for the pull request's head.
run_step() {
  # shellcheck disable=SC2016 # the inner bash expands its own variables
  run --separate-stderr bash -c '
    set -uo pipefail
    command_line="$1" tree_root="$2" _repository_root_directory="$3"
    gate_scope_note="" gate_arm_note="" input="{}"
    GAIA_HOOK_CWD="$2" GAIA_HOOK_SESSION_ID=s1
    hooks="$3/.claude/hooks" _jq_library_directory="$3/.claude/hooks/lib"
    cd "$2" || exit 9
    . "$hooks/lib/repo-scope.sh"
    for function_name in gate_emit_deny gate_emit_ask _gate_refuse_broken_exit; do
      eval "$(sed -n "/^$function_name() {/,/^}/p" "$hooks/pr-merge-audit-check.sh")"
    done
    . "$hooks/pr-merge-audit-check-unattended.sh"
    . "$hooks/pr-merge-audit-check-binding.sh"
    . "$hooks/pr-merge-audit-check-bypass.sh"
    . "$hooks/pr-merge-audit-check-approval.sh"
    gate_allow_merge
    exit 9
  ' _ "gh pr merge ${1//HEAD/$HEAD_SHA}" "$REPO" "$MGF_REPO_ROOT"
}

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

# set_project <json>: the default branch's .gaia/project.json, fetched, with the
# sandbox's branch starting from it.
set_project() {
  catchup_base_commit .gaia/project.json "$1"
  git -C "$REPO" merge --quiet --ff-only refs/remotes/origin/main
}

# manifest_only_pr: pull request 12 changes one dependency manifest.
manifest_only_pr() {
  cp "$MGF_REPO_ROOT/.gaia/scripts/chore-deps-skip.sh" "$REPO/.gaia/scripts/"
  cp "$MGF_LIBRARY_DIRECTORY/gaia-packages.sh" "$MGF_LIBRARY_DIRECTORY/safe-read.sh" "$REPO/.claude/hooks/lib/"
  mgf_commit package.json '{}'
  mgf_record 12 false 'chore(deps): bump' package.json
}

# run_gate <merge arguments>: the whole gate, in the sandbox of
# merge_gate_cases_setup.
run_gate() {
  mgf_run_merge "gh pr merge $1"
}
