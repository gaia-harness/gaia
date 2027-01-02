#!/usr/bin/env bash
# merge-gate-cases.sh: the setup, assertions and pull-request rows the
# pr-merge-audit-check*.bats suites share. Source it from `setup`, then call
# merge_gate_cases_setup.
# shellcheck disable=SC2154 # bats' `run` assigns status and output

merge_gate_cases_setup() {
  . "$BATS_TEST_DIRNAME/helpers/run-hook.sh"
  . "$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)/.gaia/tests/helpers/audit-path-classes.sh"
  . "$BATS_TEST_DIRNAME/helpers/merge-gate-fixture.sh"
  . "$BATS_TEST_DIRNAME/helpers/package-fixture.sh"
  export MGF_PLANT_REVIEW=1
  mgf_init
  write_builtin_descriptor "$REPO"
}

# reason: the reason text of a deny or an ask, empty on an allow.
reason() {
  [ -n "$output" ] || return 0
  jq -r '.hookSpecificOutput.permissionDecisionReason' <<<"$output"
}

assert_allowed() {
  [ "$status" -eq 0 ] || return 1
  [ -z "$output" ] || { printf 'expected an allow, got: %s\n' "$output" >&2; return 1; }
}

assert_denied() {
  [ "$status" -eq 0 ] || return 1
  [ "$(jq -r '.hookSpecificOutput.permissionDecision' <<<"$output")" = deny ] || { printf 'expected a deny, got: %s\n' "$output" >&2; return 1; }
}

# An in-scope pull request 12 whose head is REPO's HEAD.
in_scope_pr() {
  mgf_commit "apps/web/app/x.ts" "export const x = 1"
  mgf_record 12 false "feat: x" "apps/web/app/x.ts"
}

# chore_deps_row <title> <commit path> <record paths...>: one chore(deps) case.
chore_deps_row() {
  local title="$1" commit_path="$2"
  shift 2
  rm -rf "$REPO" "$BATS_TEST_TMPDIR/gh-stub" "$CATCHUP_ORIGIN"
  export MGF_PLANT_REVIEW=1
  mgf_init
  write_builtin_descriptor "$REPO"
  cp "$MGF_REPO_ROOT/.gaia/scripts/chore-deps-skip.sh" "$REPO/.gaia/scripts/"
  cp "$MGF_LIBRARY_DIRECTORY/gaia-packages.sh" "$REPO/.claude/hooks/lib/"
  cp "$MGF_LIBRARY_DIRECTORY/safe-read.sh" "$REPO/.claude/hooks/lib/"
  mgf_commit "$commit_path" "{}"
  mgf_record 12 false "$title" "$@"
}
