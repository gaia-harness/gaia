#!/usr/bin/env bash
# File-wide: the verify_* globals come from the sourced private libraries, the
# probe flags set here are read there, and the single-quoted reproduce text is
# shell text printed for a person, not an expansion.
# shellcheck disable=SC2154,SC2016,SC2034
# verify-harness.sh: run the checks that turn a maintainer pull request red on
# CI before the push or the audit dispatch, not after.
#
# Usage:
#   bash .gaia/tests/verify-harness.sh branch          # the committed branch, before its first audit
#   bash .gaia/tests/verify-harness.sh round           # the audit driver's gate on one fix's delta
#   bash .gaia/tests/verify-harness.sh push <sha>...   # the pre-push hook's entry: distribution checks only
#
# Checks, in order, each run with the tree under check as its working
# directory: shell-lint (branch, round: its shellcheck and bash-3.2 parse
# passes over the round's delta only, or the whole tree when the delta changes
# an input of the gate's own verdict; the folded guards its header names over
# the same delta, the rest over the whole tree),
# line-limit (the fitness lint's harness line-limit rules, against the merge
# base; round mode measures from GAIA_VERIFY_LINE_LIMIT_BASE instead when it
# names a commit, as the audit driver sets it to the pull request's own base),
# the release-scrub leak check (a bare build-staging into an empty directory),
# 01-files-present, 02-marker-strip. Push mode runs the last three only, per
# pushed commit. No mode runs bats: required Linux CI runs the bats suites on
# every push, and the first audit and the audit driver's fix loop both wait for
# that CI, so a local bats run would add minutes and catch only a macOS-only
# regression (stock bash 3.2, BSD tools), which no required check runs. Round
# mode's delta (the uncommitted tracked changes when there are
# any, else the HEAD commit) narrows shell-lint only.
#
# Branch mode on a branch whose whole change since the merge base is GAIA
# release bookkeeping (.gaia/scripts/release-bookkeeping-check.sh decides) runs
# `release manifest --check` alone and reports every other step as skipped.
#
# A failing check is re-run on the merge base with refs/remotes/origin/main, in
# a temporary worktree. A failure that reproduces there prints PRE-EXISTING
# ("main is red") and does not fail the run. The ref is never fetched; a
# missing one is a WARN naming `git fetch origin main`, and then every failure
# counts as new.
#
# A missing tool skips only the steps that need it, with a WARN naming the
# install command; a skipped step never prints PASS.
#
# Exit: 0 no failure absent on the merge base; 1 at least one; 2 usage error;
# 3 branch mode refused to start (a detached HEAD or uncommitted tracked
# changes), nothing run. No flag and no environment variable skips a check.
#
# Run record: every branch and round run that gets past the argument, library
# and checkout checks, whatever its exit after that (a refusal, a failure, HUP, INT or
# TERM included), appends one JSON line to
#   <main-root>/.gaia/local/protected/verify-runs/runs.jsonl
# from the EXIT trap, so every worktree's runs land in one file: the mode,
# head, merge base, timing, CPU and failing items per step, tool versions,
# host load and swap across the run, and the other heavy runs it overlapped
# (verify-run-record.sh collects the fields, verify-run-record.jq shapes them).
# The record's verdict is pass; fail (the run reached a failing verdict);
# refused (this runner printed REFUSED, so no check ran); or killed (any other
# ending: a signal, or an internal error that stopped the run before its
# verdict, told apart by exit_status). Push mode records nothing. A record that
# cannot be written is a WARN and never changes the exit status. The record is
# assembled and appended here and nowhere else, so no sourced function can
# stamp one.
#
# Bash 3.2 compatible; BSD and GNU tools. Maintainer-only: .gaia/tests is
# release-excluded wholesale.

set -uo pipefail

# A git hook exports these, and each one would redirect every git call below
# away from the checkout the runner was started in.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_PREFIX

SECONDS=0
verify_start_time="${EPOCHREALTIME:-}"
verify_start_time="${verify_start_time/,/.}"
[ -n "$verify_start_time" ] || verify_start_time="$(date +%s)"
verify_started_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
verify_run_record_enabled=0
verify_refused=0

# The EXIT trap, installed before the first exit so every path writes the
# `verify-harness exit <status>` line last: a backgrounded run's waiter keys on
# it, and the status it carries is the runner's own, re-exited unchanged.
# shellcheck disable=SC2329
verify_finish() {
  local exit_status_at_trap=$?
  if declare -F verify_stop_sampler >/dev/null; then
    verify_stop_sampler
  fi
  if [ "$verify_run_record_enabled" -eq 1 ]; then
    # A subshell, so nothing the record does (an unset variable under set -u
    # among them) can end the trap before the exit line.
    (
      command -v jq >/dev/null 2>&1 || {
        printf 'WARN  run record not written: jq not found\n'
        exit 0
      }
      record_main_root="$(gaia_resolve_main_root "$verified_root" 2>/dev/null)" || {
        printf 'WARN  run record not written: the main checkout could not be resolved\n'
        exit 0
      }
      [ -n "$merge_base" ] || merge_base="$(verify_merge_base HEAD 2>/dev/null)" || merge_base=""
      verdict=killed
      if [ "$exit_status_at_trap" -eq 0 ]; then
        verdict=pass
      elif [ "$verify_refused" -eq 1 ]; then
        verdict=refused
      elif [ "$exit_status_at_trap" -eq 1 ] && [ "${new_failure_count:-0}" -gt 0 ]; then
        verdict=fail
      fi
      swapouts_delta=""
      swapouts_end="$(verify_swapouts)"
      if [ -n "${verify_swapouts_at_start:-}" ] && [ -n "$swapouts_end" ]; then
        swapouts_delta=$((swapouts_end - verify_swapouts_at_start))
      fi
      steps_file="${verify_steps_file:-}"
      [ -n "$steps_file" ] && [ -f "$steps_file" ] || steps_file=/dev/null
      samples_file="${verify_samples_file:-}"
      [ -n "$samples_file" ] && [ -f "$samples_file" ] || samples_file=/dev/null
      failures_file="${verify_failures_file:-}"
      [ -n "$failures_file" ] && [ -f "$failures_file" ] || failures_file=/dev/null
      startup=""
      [ -z "${verify_first_step_start:-}" ] || startup="$(awk -v start="$verify_start_time" \
        -v first="$verify_first_step_start" 'BEGIN { printf "%.3f", first - start }')"
      record_line="$(jq -n -c \
        --arg mode "$mode" \
        --arg branch "${verify_branch_name:-}" \
        --arg head "${head_sha:-}" \
        --arg merge_base "${merge_base:-}" \
        --arg started_at "${verify_started_at:-}" \
        --arg duration "$(verify_seconds_since "$verify_start_time")" \
        --arg startup "$startup" \
        --arg exit_status "$exit_status_at_trap" \
        --arg verdict "$verdict" \
        --arg cores "$(getconf _NPROCESSORS_ONLN 2>/dev/null)" \
        --arg os "$(uname -s 2>/dev/null)" \
        --arg bash_version "${BASH_VERSION:-}" \
        --arg shellcheck_version "${verify_shellcheck_version:-}" \
        --arg node_version "${verify_node_version:-}" \
        --arg jq_version "${verify_jq_version:-}" \
        --arg git_version "${verify_git_version:-}" \
        --arg rsync_version "${verify_rsync_version:-}" \
        --arg load_start "${verify_load_at_start:-}" \
        --arg heavy_start "${verify_heavy_runs_at_start:-}" \
        --arg changed_paths "${verify_changed_path_count:-}" \
        --arg swapouts_delta "$swapouts_delta" \
        --rawfile failures "$failures_file" \
        --rawfile steps "$steps_file" \
        --rawfile samples "$samples_file" \
        -f "$runner_directory/helpers/verify-run-record.jq" 2>/dev/null)" || record_line=""
      [ -n "$record_line" ] || {
        printf 'WARN  run record not written: its fields could not be assembled\n'
        exit 0
      }
      record_directory="$record_main_root/.gaia/local/protected/verify-runs"
      if ! mkdir -p "$record_directory" 2>/dev/null || [ ! -w "$record_directory" ]; then
        printf 'WARN  run record not written: %s/runs.jsonl is not writable\n' "$record_directory"
        exit 0
      fi
      # Every worktree appends to this one file, and bash writes a long line in
      # several write() calls, so appends are serialized. An append takes far
      # under a minute, so an older lock was left by a holder killed mid-append.
      record_lock="$record_directory/runs.lock.d"
      [ -z "$(find "$record_lock" -maxdepth 0 -mmin +1 2>/dev/null)" ] || gaia_exclusive_lock_release "$record_lock"
      waited_tenths=0
      until gaia_exclusive_lock_take "$record_lock"; do
        [ "$waited_tenths" -lt 100 ] || {
          printf 'WARN  run record not written: %s is held\n' "$record_lock"
          exit 0
        }
        sleep 0.1
        waited_tenths=$((waited_tenths + 1))
      done
      { printf '%s\n' "$record_line" >>"$record_directory/runs.jsonl"; } 2>/dev/null \
        || printf 'WARN  run record not written: %s/runs.jsonl is not writable\n' "$record_directory"
      gaia_exclusive_lock_release "$record_lock"
    ) || printf 'WARN  the run record could not be written\n'
  fi
  if declare -F verify_cleanup >/dev/null; then
    verify_cleanup
  fi
  printf 'verify-harness exit %s\n' "$exit_status_at_trap"
  exit "$exit_status_at_trap"
}
trap verify_finish EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

verify_usage() {
  printf 'usage: bash .gaia/tests/verify-harness.sh branch | round | push <sha>...\n' >&2
  exit 2
}

mode="${1:-}"
pushed_shas=()
case "$mode" in
  branch | round)
    [ "$#" -eq 1 ] || verify_usage
    ;;
  push)
    shift
    [ "$#" -ge 1 ] || verify_usage
    for pushed_sha in "$@"; do
      [[ "$pushed_sha" =~ ^[0-9a-f]{40}$ || "$pushed_sha" =~ ^[0-9a-f]{64}$ ]] || verify_usage
      case " ${pushed_shas[*]-} " in
        *" $pushed_sha "*) ;;
        *) pushed_shas+=("$pushed_sha") ;;
      esac
    done
    ;;
  *)
    verify_usage
    ;;
esac

runner_directory="$(cd "$(dirname "$0")" && pwd -P)" || {
  printf 'verify-harness: cannot resolve the runner directory\n' >&2
  exit 2
}
for library_path in "$runner_directory/../scripts/main-root-lib.sh" \
  "$runner_directory/../scripts/exclusive-lock-lib.sh" \
  "$runner_directory/helpers/verify-harness-lib.sh" \
  "$runner_directory/helpers/verify-harness-base-lib.sh" \
  "$runner_directory/helpers/verify-harness-modes-lib.sh" \
  "$runner_directory/helpers/verify-run-record.sh"; do
  if [ ! -f "$library_path" ]; then
    printf 'verify-harness: missing library %s\n' "$library_path" >&2
    exit 2
  fi
  # shellcheck source=/dev/null
  . "$library_path"
done

verified_root="$(git rev-parse --show-toplevel 2>/dev/null)" || {
  printf 'verify-harness: not inside a git checkout\n' >&2
  exit 2
}
for pushed_sha in ${pushed_shas[@]+"${pushed_shas[@]}"}; do
  verify_git cat-file -e "$pushed_sha^{commit}" 2>/dev/null || {
    printf 'verify-harness: %s is not a commit in this repository\n' "$pushed_sha" >&2
    exit 2
  }
done

head_sha="$(verify_git rev-parse HEAD 2>/dev/null)"
merge_base=""

if [ "$mode" != push ]; then
  verify_run_record_enabled=1
  verify_branch_name="$(verify_git symbolic-ref -q --short HEAD 2>/dev/null)" || verify_branch_name=""
  verify_load_at_start="$(verify_load_average)"
  verify_heavy_runs_at_start="$(verify_count_heavy_runs "$$")"
  verify_swapouts_at_start="$(verify_swapouts)"
  verify_collect_tool_versions
fi

if [ "$mode" = branch ]; then
  if [ -z "$verify_branch_name" ]; then
    printf 'REFUSED  branch mode verifies a branch, and HEAD is detached: check out the branch first\n'
    verify_refused=1
    exit 3
  fi
  if ! verify_git diff --quiet HEAD -- 2>/dev/null; then
    printf 'REFUSED  uncommitted tracked changes (see git status): commit first, branch mode verifies the committed HEAD\n'
    verify_refused=1
    exit 3
  fi
fi

run_temporary_directory="$(mktemp -d "${TMPDIR:-/tmp}/verify-harness.XXXXXX")" || {
  printf 'verify-harness: cannot create a temporary directory\n' >&2
  exit 2
}
worktree_list_file="$run_temporary_directory/worktrees"
symlink_list_file="$run_temporary_directory/symlinks"
base_worktree_map_file="$run_temporary_directory/base-worktrees"
verify_steps_file="$run_temporary_directory/steps"
verify_samples_file="$run_temporary_directory/samples"
verify_failures_file="$run_temporary_directory/failures"
: >"$verify_failures_file"
: >"$worktree_list_file"
: >"$symlink_list_file"
: >"$base_worktree_map_file"
: >"$verify_steps_file"
: >"$verify_samples_file"
new_failure_count=0

# Called from verify_finish, the EXIT trap, once this point is reached.
# shellcheck disable=SC2329
verify_cleanup() {
  local cleanup_path
  while IFS= read -r cleanup_path; do
    rm -f "$cleanup_path"
  done <"$symlink_list_file"
  while IFS= read -r cleanup_path; do
    git -C "$verified_root" worktree remove --force "$cleanup_path" >/dev/null 2>&1 || rm -rf "$cleanup_path"
  done <"$worktree_list_file"
  [ -s "$worktree_list_file" ] && git -C "$verified_root" worktree prune >/dev/null 2>&1
  rm -rf "$run_temporary_directory"
}

[ "$mode" != push ] && verify_start_sampler "$verify_samples_file" "$$"

tracked_tree_clean=0
verify_git diff --quiet HEAD -- 2>/dev/null && tracked_tree_clean=1

if [ "$mode" = branch ]; then
  untracked_harness_paths=""
  untracked_harness_count=0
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
fi

# Tool probes, before any check runs.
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

# Branch mode on a GAIA release-bookkeeping branch: the change is version
# strings, the CHANGELOG graduation and the wiki state pointer over a tree main already
# verified, so the release consistency check replaces the full verification.
# The predicate is the one the CI fast path and the audit scope read. Without
# node the check cannot run, so the branch takes the full verification.
release_bookkeeping=""
if [ "$mode" = branch ] && command -v node >/dev/null 2>&1 \
  && release_merge_base="$(verify_merge_base HEAD 2>/dev/null)" && [ -n "$release_merge_base" ]; then
  release_bookkeeping="$(bash "$verified_root/.gaia/scripts/release-bookkeeping-check.sh" diff \
    --root "$verified_root" --base "$release_merge_base" 2>/dev/null)" || release_bookkeeping=""
fi

if [ -n "$release_bookkeeping" ]; then
  verify_report_merge_base HEAD "" && merge_base="$release_merge_base"
  verify_run_release_check "$release_bookkeeping"
elif [ "$mode" = push ]; then
  verify_run_pushed_commits
else
  verify_report_merge_base HEAD "" && merge_base="$(verify_merge_base HEAD)"
  binary_missing=0
  verify_maintainer_binary_missing "$verified_root" && binary_missing=1

  if [ "$mode" = branch ]; then
    if [ -n "$merge_base" ]; then
      verify_changed_path_count="$(verify_git diff --name-only --no-renames "$merge_base" HEAD -- 2>/dev/null | wc -l | tr -d ' ')"
    fi
  fi

  # The round's change: shell-lint lints only its files.
  verify_round_delta_file=""
  [ "$mode" = round ] && verify_prepare_round_delta

  # Without shellcheck the linter passes cannot run, but the folded guards
  # (the protected-test gate among them) need no linter and still run.
  verify_shell_lint_guards_only="$shellcheck_missing"
  verify_run_check shell-lint "$verified_root" "$merge_base" "" ""
  if [ "$shellcheck_missing" -eq 1 ]; then
    verify_skip "shell-lint shellcheck and bash-3.2 parse passes" "shellcheck not found"
  fi
  # The audit driver names its pull request's base, which for a PR into a branch
  # other than main differs from the merge base with main.
  line_limit_base="$merge_base"
  if [ "$mode" = round ] && [ -n "${GAIA_VERIFY_LINE_LIMIT_BASE:-}" ]; then
    if verify_git rev-parse -q --verify "${GAIA_VERIFY_LINE_LIMIT_BASE}^{commit}" >/dev/null 2>&1; then
      line_limit_base="$GAIA_VERIFY_LINE_LIMIT_BASE"
    else
      printf 'WARN  GAIA_VERIFY_LINE_LIMIT_BASE names no commit here; line-limit measures from the merge base with main\n'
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
    verify_run_check line-limit "$verified_root" "$line_limit_base" "" ""
  fi
  verify_run_distribution "$verified_root" "$merge_base" "" "" "$binary_missing"
  if [ "$mode" = round ]; then
    # Printed, never recorded: the run record holds the checks that run.
    printf 'SKIP  %s: round mode leaves bats to CI\n' 'bats whole-tree' 'bats selected'
  fi
fi

printf 'TOTAL %ss\n' "$SECONDS"
if [ "$new_failure_count" -gt 0 ]; then
  printf 'VERDICT  fail: %s check(s) with a failure absent on the merge base\n' "$new_failure_count"
  exit 1
fi
printf 'VERDICT  verified: no failure absent on the merge base\n'
exit 0
