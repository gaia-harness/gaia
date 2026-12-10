# shellcheck shell=bash
# File-wide: the runner's globals are assigned and read in the runner.
# shellcheck disable=SC2154,SC2034
#
# Private to .gaia/tests/verify-harness.sh: the steps only one mode takes, the
# release-bookkeeping replacement run in branch mode and round mode's delta.
# Sourced by that runner after verify-harness-lib.sh, whose helpers it calls.
# Defines functions only.
#
# Maintainer-only: .gaia/tests is release-excluded wholesale.

# verify_run_release_check <classification>: run `release manifest --check` in
# place of the full verification, and report every other step skipped.
verify_run_release_check() {
  local release_output release_start_seconds release_skipped_step
  printf 'RELEASE  %s: the release consistency check replaces the full verification\n' "$1"
  release_output="$run_temporary_directory/release-manifest-check"
  release_start_seconds="$SECONDS"
  verify_step_begin
  if (cd "$verified_root" && node .gaia/cli/gaia-maintainer release manifest --check) >"$release_output" 2>&1; then
    printf 'PASS  release manifest --check (%ss)\n' "$((SECONDS - release_start_seconds))"
    verify_step_end 'release manifest --check' pass
  else
    printf 'FAIL  release manifest --check (%ss)\n' "$((SECONDS - release_start_seconds))"
    verify_print_raw_detail "$release_output"
    printf '  reproduce: node .gaia/cli/gaia-maintainer release manifest --check\n'
    new_failure_count=$((new_failure_count + 1))
    printf 'release manifest --check\tnew\trelease manifest --check\n' >>"$verify_failures_file"
    verify_step_end 'release manifest --check' fail
  fi
  for release_skipped_step in shell-lint line-limit 'distribution checks'; do
    verify_skip "$release_skipped_step" "release bookkeeping only"
  done
}

# verify_prepare_round_delta: set verify_round_delta_file to the NUL-delimited
# file of the round's changed paths, which shell-lint narrows to, or to "" when
# it must cover the whole tree, and verify_changed_path_count to their number.
verify_prepare_round_delta() {
  local round_delta_arguments delta_description delta_path delta_path_count
  if [ -n "$(verify_git diff --name-only HEAD -- 2>/dev/null)" ]; then
    round_delta_arguments=(HEAD)
    delta_description="uncommitted tracked changes against HEAD"
  elif verify_git rev-parse -q --verify 'HEAD~1^{commit}' >/dev/null 2>&1; then
    round_delta_arguments=(HEAD~1 HEAD)
    delta_description="the HEAD commit"
  else
    round_delta_arguments=("$verify_empty_tree_object" HEAD)
    delta_description="the root commit"
  fi
  verify_round_delta_file="$run_temporary_directory/round-delta"
  if ! verify_git -c core.quotepath=false diff --name-only --no-renames -z \
    ${round_delta_arguments[@]+"${round_delta_arguments[@]}"} -- >"$verify_round_delta_file" 2>/dev/null; then
    # Fail wide: an unread delta lints the whole tree rather than nothing.
    printf 'WARN  the round delta could not be read; shell-lint covers the whole tree\n'
    verify_round_delta_file=""
    : >"$run_temporary_directory/round-delta"
  elif verify_delta_names_shell_lint_input "$verify_round_delta_file"; then
    printf 'NOTE  the round delta changes an input of shell-lint'\''s own verdict; shell-lint covers the whole tree\n'
    verify_round_delta_file=""
  fi
  delta_path_count=0
  while IFS= read -r -d '' delta_path; do
    delta_path_count=$((delta_path_count + 1))
  done <"$run_temporary_directory/round-delta"
  verify_changed_path_count="$delta_path_count"
  printf 'DELTA  %s: %s path(s)\n' "$delta_description" "$delta_path_count"
}
