# shellcheck shell=bash
# File-wide: the runner's globals are assigned and read in the runner, and the
# single-quoted reproduce text is shell text printed for a person.
# shellcheck disable=SC2154,SC2034,SC2016
#
# Private to .gaia/tests/verify-harness.sh: the steps only one mode takes (the
# release-bookkeeping replacement run in branch mode, round mode's delta and
# push mode's per-commit loop), the steps before the checks (the
# untracked-file warning and the tool probes) and the line-limit check.
# Sourced by that runner after verify-harness-lib.sh, whose helpers it calls.
# Defines functions only.
#
# Maintainer-only: .gaia/tests is release-excluded wholesale.

# verify_warn_untracked_harness_paths: name the untracked files under harness
# paths, which a run of the committed HEAD does not cover.
verify_warn_untracked_harness_paths() {
  local untracked_path untracked_harness_paths="" untracked_harness_count=0
  while IFS= read -r -d '' untracked_path; do
    if verify_is_harness_path "$untracked_path"; then
      untracked_harness_count=$((untracked_harness_count + 1))
      [ "$untracked_harness_count" -le 5 ] && untracked_harness_paths="$untracked_harness_paths $untracked_path"
    fi
  done < <(verify_git -c core.quotepath=false ls-files --others --exclude-standard -z 2>/dev/null)
  if [ "$untracked_harness_count" -gt 0 ]; then
    printf 'WARN  %s untracked file(s) under harness paths are not covered by this run:%s\n' \
      "$untracked_harness_count" "$untracked_harness_paths"
  fi
}

# verify_probe_tools: set each <tool>_missing flag and warn for what is missing.
verify_probe_tools() {
  shellcheck_missing=0
  node_missing=0
  jq_missing=0
  rsync_missing=0
  if [ "$mode" != push ] && tool_missing shellcheck; then
    shellcheck_missing=1
    warn_missing_tool shellcheck 'brew install shellcheck' 'the shellcheck and bash-3.2 parse passes of shell-lint'
  fi
  if [ "$mode" != push ] && tool_missing node; then
    node_missing=1
    warn_missing_tool node 'brew install node' 'line-limit'
  fi
  if tool_missing jq; then
    jq_missing=1
    warn_missing_tool jq 'brew install jq' '01-files-present'
  fi
  if tool_missing rsync; then
    rsync_missing=1
    warn_missing_tool rsync 'brew install rsync' 'release-scrub leak check, 01-files-present, 02-marker-strip'
  fi
}

# verify_run_line_limit: the line-limit check, or the reason it is skipped.
verify_run_line_limit() {
  # The audit driver names the head its audit started on, whose failures are the
  # author's: the fixer answers only for a file its fix pushed over. It also
  # names the pull request's own base, so a round measures each file's growth as
  # CI does. The driver puts the head in GAIA_VERIFY_LINE_LIMIT_BASE too: a
  # runner that reads no pull request base then measures every file from it.
  local line_limit_base="$merge_base" rerun_commit="$merge_base" rerun_name="merge base"
  if [ "$mode" = round ] && [ -n "${GAIA_VERIFY_LINE_LIMIT_BASE:-}" ]; then
    if verify_git rev-parse -q --verify "${GAIA_VERIFY_LINE_LIMIT_BASE}^{commit}" >/dev/null 2>&1; then
      line_limit_base="$GAIA_VERIFY_LINE_LIMIT_BASE"
      rerun_commit="$line_limit_base"
      rerun_name="named base"
    else
      printf 'WARN  GAIA_VERIFY_LINE_LIMIT_BASE names no commit here; line-limit measures from the merge base with main\n'
    fi
  fi
  if [ "$mode" = round ] && [ -n "${GAIA_VERIFY_LINE_LIMIT_AUDITED_HEAD:-}" ]; then
    if verify_git rev-parse -q --verify "${GAIA_VERIFY_LINE_LIMIT_AUDITED_HEAD}^{commit}" >/dev/null 2>&1; then
      if verify_git rev-parse -q --verify "${GAIA_VERIFY_LINE_LIMIT_PULL_REQUEST_BASE:-}^{commit}" >/dev/null 2>&1; then
        line_limit_base="$GAIA_VERIFY_LINE_LIMIT_PULL_REQUEST_BASE"
        rerun_commit="$GAIA_VERIFY_LINE_LIMIT_AUDITED_HEAD"
        rerun_name="audited head"
      else
        printf 'WARN  GAIA_VERIFY_LINE_LIMIT_PULL_REQUEST_BASE names no commit here; line-limit measures no file from the pull request base\n'
      fi
    else
      printf 'WARN  GAIA_VERIFY_LINE_LIMIT_AUDITED_HEAD names no commit here; a file already over the line limit counts as new\n'
    fi
  fi
  if [ "$node_missing" -eq 1 ]; then
    verify_skip line-limit "node not found"
  elif [ ! -x "$verified_root/.gaia/cli/gaia" ]; then
    printf 'WARN  .gaia/cli/gaia not found or not executable: build with pnpm -C .gaia/cli bundle; CI remains the only check for line-limit\n'
    verify_skip line-limit ".gaia/cli/gaia not found or not executable"
  elif [ -z "$line_limit_base" ]; then
    # The rules report nothing without a base, which would print as a PASS.
    verify_skip line-limit "no merge base with refs/remotes/origin/main to measure growth from (run git fetch origin main)"
  else
    verify_line_limit_base="$line_limit_base"
    verify_run_check line-limit "$verified_root" "$rerun_commit" "" "" "$rerun_name"
  fi
}

# verify_print_new_failures: the round's new failures as one JSON object of
# items by check, which the audit driver reads (.gaia/cli/src/audit/fix-length.ts). No
# line without jq: the driver then takes no failure for one of length alone.
verify_print_new_failures() {
  local new_failures
  [ "$jq_missing" -eq 0 ] || return 0
  new_failures="$(jq -c -R -n '
    [inputs | split("\t") | select(.[1] == "new")]
    | reduce .[] as $row ({}; .[$row[0]] += [$row[2:] | join("\t")])' "$verify_failures_file")" || return 0
  printf 'FAILURES  %s\n' "$new_failures"
}

# verify_run_pushed_commits: the distribution checks of each commit in
# pushed_shas, in the checkout itself when it is HEAD with a clean tracked tree
# and in a temporary worktree otherwise.
verify_run_pushed_commits() {
  local pushed_count pushed_sha short_sha label_suffix base_prefix check_tree reproduce_prefix binary_missing
  pushed_count="${#pushed_shas[@]}"
  for pushed_sha in ${pushed_shas[@]+"${pushed_shas[@]}"}; do
    short_sha="$(verify_short_sha "$pushed_sha")"
    label_suffix=""
    base_prefix=""
    if [ "$pushed_count" -gt 1 ]; then
      label_suffix=" @$short_sha"
      base_prefix="$short_sha: "
    fi
    merge_base=""
    verify_report_merge_base "$pushed_sha" "$base_prefix" && merge_base="$(verify_merge_base "$pushed_sha")"
    if [ "$pushed_sha" = "$head_sha" ] && [ "$tracked_tree_clean" -eq 1 ]; then
      check_tree="$verified_root"
      reproduce_prefix=""
    else
      check_tree="$run_temporary_directory/push-$short_sha"
      reproduce_prefix="git checkout --detach $pushed_sha && "
      if ! verify_add_worktree "$check_tree" "$pushed_sha"; then
        printf 'FAIL  distribution checks%s (0s)\n' "$label_suffix"
        printf '  cannot check out %s into a temporary worktree:\n' "$pushed_sha"
        verify_print_raw_detail "$check_tree.log"
        printf '  reproduce: git worktree add --detach "$(mktemp -d)" %s\n' "$pushed_sha"
        new_failure_count=$((new_failure_count + 1))
        continue
      fi
    fi
    binary_missing=0
    verify_maintainer_binary_missing "$check_tree" && binary_missing=1
    verify_run_distribution "$check_tree" "$merge_base" "$label_suffix" "$reproduce_prefix" "$binary_missing"
  done
}

# verify_run_push_knip: push-knip.sh over every pushed commit, from the
# checkout being pushed; its own SKIP, PASS and FAIL lines and knip's output are
# the report.
verify_run_push_knip() {
  bash "$verified_root/.gaia/scripts/push-knip.sh" "$verified_root" "${pushed_shas[@]}" && return 0
  printf '  reproduce: bash .gaia/scripts/push-knip.sh "$(git rev-parse --show-toplevel)" %s\n' "${pushed_shas[*]}"
  new_failure_count=$((new_failure_count + 1))
}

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
