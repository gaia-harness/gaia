#!/usr/bin/env bash
# File-wide: the verify_* globals come from the sourced private library, the
# probe flags set here are read there, and the single-quoted jq program and
# reproduce text are jq or shell text printed for a person, not expansions.
# shellcheck disable=SC2154,SC2016,SC2034
# verify-harness.sh: run the checks that turn a maintainer pull request red on
# CI before the push or the audit dispatch, not after.
#
# Usage:
#   bash .gaia/tests/verify-harness.sh branch          # full verification; writes the pass record on success
#   bash .gaia/tests/verify-harness.sh delta           # extends this branch's last pass to HEAD; writes the pass record on success
#   bash .gaia/tests/verify-harness.sh round           # one audit round's delta; no pass record
#   bash .gaia/tests/verify-harness.sh push <sha>...   # the pre-push hook's entry: distribution checks only
#
# Checks, in order, each run with the tree under check as its working
# directory: shell-lint (branch, round: its shellcheck and bash-3.2 parse
# passes over the round's delta only, or the whole tree when the delta changes
# an input of the gate's own verdict; the folded guards its header names over
# the same delta, the rest over the whole tree),
# line-limit (branch, round: the
# fitness lint's harness line-limit rule alone), knip over .gaia/cli and
# over apps/web (every mode but push: CI's two Knip steps; branch and delta
# mode fail a step whose member holds untracked, non-ignored files), the release-scrub
# leak check
# (a bare build-staging into an empty directory), 01-files-present, 02-marker-strip,
# then the bats tests carrying the whole-tree mark (branch) and the suites the
# change selector picks (branch, round). A mark is per file (every test in the
# suite) or per test (the one test below it). Branch mode selects over
# <merge-base> HEAD and always runs the marked tests: the whole-tree step runs
# the marked suites the selector did not pick, filtered to the whole-tree tag,
# so an unmarked test in a per-test-marked suite does not run there. A suite the
# selector picks runs once, in full, under bats selected. Round mode selects
# over the round's delta (the uncommitted tracked changes when there are any,
# else the HEAD commit) and never runs the marked set: branch mode ran it
# before the first audit dispatch, and pre-merge CI covers the marked set, so
# re-running it every round would cost minutes each round (the rationale is the
# maintainer block in wiki/concepts/Audit Round Procedure.md). A marked suite
# the round's own selection picks still runs, under bats selected.
#
# Delta mode verifies only what changed since the branch's last pass record:
# shell-lint and the change selector over <recorded head>..HEAD, plus
# line-limit, knip, the distribution checks and the whole-tree-marked tests:
# every marked suite but one whose declared read scope (the
# verify_whole_tree_read_scope_pattern line) misses the delta, and every one
# when a record in the chain never ran the whole-tree step. It runs branch mode instead,
# printing FALLBACK and the reason, when the delta cannot stand on the earlier
# pass: each non-empty delta_fallback_reason assignment in the delta-mode
# decision block below is one such case. A record a delta writes carries
# `extends`, the earlier head, after the earlier record is copied into the
# chain the checker validates.
#
# Branch mode on a branch whose whole change since the merge base is GAIA
# release bookkeeping (.gaia/scripts/release-bookkeeping-check.sh decides) runs
# `release manifest --check` alone and records every other step as skipped.
#
# A failing check is re-run on the merge base with refs/remotes/origin/main, in
# a temporary worktree. A failure that reproduces there prints PRE-EXISTING
# ("main is red") and does not fail the run. The ref is never fetched; a
# missing one is a WARN naming `git fetch origin main`, and then every failure
# counts as new. A bats test reproduces only when the base fails it with the
# same statement text. A statement repeated verbatim within one test is not
# told apart, so a failure at another copy of it reads as reproduced. A
# reproduced failure in an installed-dependencies suite or a knip step, on a
# branch that changes a dependency manifest, prints UNVERIFIED-BASE and fails
# the run: the base runs on the branch's linked dependencies.
#
# A failing bats test is first re-run alone at HEAD, in the same tree, filtered
# to the failing names the way the base re-run is. A wall-clock budget suite
# can fail under the step's parallel load and pass alone, while the base
# re-run always runs alone, so without this a load flake would read as new.
# A test the isolated report shows passing prints
#   FLAKY  <label>: <suite path>: <test name> failed under parallel load and passed when re-run alone
# goes into the pass record's `flaky` array, and does not fail the run. A step
# whose only failures were flaky prints its PASS line followed by its FLAKY
# lines. A test that fails again alone, or whose isolated re-run produced no
# report or did not run it, goes on to the merge-base comparison unchanged:
# a missing signal never downgrades a failure.
#
# A missing tool skips only the steps that need it, with a WARN naming the
# install command; a skipped step never prints PASS.
#
# Exit: 0 no failure absent on the merge base; 1 at least one; 2 usage error;
# 3 branch or delta mode refused to start (a detached HEAD or uncommitted tracked
# changes), nothing run. No flag and no environment variable skips a check.
#
# Branch mode removes the branch's pass record and its chain before it runs.
# A delta that falls back to branch mode keeps them until its own record
# replaces them, so after a failed fallback the next delta still extends the
# last pass. Branch and delta mode write a new record only on exit 0 with jq
# installed:
#   <main-root>/.gaia/local/protected/verify-pass/<branch-key>.json
# The audit-loop dispatch gate reads it through the read-only
# .gaia/tests/helpers/verify-pass-record.sh. The writer lives inline below and
# nowhere else, so no sourceable function can stamp a record.
#
# Bash 3.2 compatible; BSD and GNU tools. Maintainer-only: .gaia/tests is
# release-excluded wholesale.

set -uo pipefail

# A git hook exports these, and each one would redirect every git call below
# away from the checkout the runner was started in.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_PREFIX

SECONDS=0

# The EXIT trap, installed before the first exit so every path writes the
# `verify-harness exit <status>` line last: a backgrounded run's waiter keys on
# it, and the status it carries is the runner's own, re-exited unchanged.
# shellcheck disable=SC2329
verify_finish() {
  local exit_status_at_trap=$?
  if declare -F verify_cleanup >/dev/null; then
    verify_cleanup
  fi
  printf 'verify-harness exit %s\n' "$exit_status_at_trap"
  exit "$exit_status_at_trap"
}
trap verify_finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

verify_usage() {
  printf 'usage: bash .gaia/tests/verify-harness.sh branch | delta | round | push <sha>...\n' >&2
  exit 2
}

mode="${1:-}"
pushed_shas=()
case "$mode" in
  branch | delta | round)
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
for library_path in "$runner_directory/../scripts/audit-loop-state-lib.sh" \
  "$runner_directory/helpers/verify-pass-record.sh" \
  "$runner_directory/helpers/verify-harness-lib.sh" \
  "$runner_directory/helpers/verify-harness-bats-lib.sh"; do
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

if [ "$mode" = branch ] || [ "$mode" = delta ]; then
  if ! verify_git symbolic-ref -q HEAD >/dev/null 2>&1; then
    printf 'REFUSED  %s mode verifies a branch, and HEAD is detached: check out the branch first\n' "$mode"
    exit 3
  fi
  if ! verify_git diff --quiet HEAD -- 2>/dev/null; then
    printf 'REFUSED  uncommitted tracked changes (see git status): commit first, %s mode verifies the committed HEAD\n' "$mode"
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
skipped_list_file="$run_temporary_directory/skipped"
preexisting_list_file="$run_temporary_directory/preexisting"
flaky_list_file="$run_temporary_directory/flaky"
: >"$worktree_list_file"
: >"$symlink_list_file"
: >"$base_worktree_map_file"
: >"$skipped_list_file"
: >"$preexisting_list_file"
: >"$flaky_list_file"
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

head_sha="$(verify_git rev-parse HEAD 2>/dev/null)"
tracked_tree_clean=0
verify_git diff --quiet HEAD -- 2>/dev/null && tracked_tree_clean=1

record_path=""
branch_key=""
if [ "$mode" = branch ] || [ "$mode" = delta ]; then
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
  if branch_key="$(gaia_loop_key "$verified_root")" \
    && main_root="$(gaia_resolve_main_root "$verified_root" 2>/dev/null)"; then
    record_path="$(gaia_verify_pass_record_path "$main_root" "$branch_key")"
    if [ "$mode" = branch ]; then
      rm -f "$record_path"
      rm -rf "${record_path%.json}.chain"
    fi
  else
    printf 'WARN  cannot resolve the branch key or the main checkout: no pass record can be written\n'
  fi
fi

# Tool probes, before any check runs.
shellcheck_missing=0
node_missing=0
jq_missing=0
rsync_missing=0
bats_missing=0
pnpm_missing=0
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
  if [ "$mode" = branch ]; then
    warn_missing_tool jq 'brew install jq' '01-files-present, and no pass record can be written'
  else
    warn_missing_tool jq 'brew install jq' '01-files-present'
  fi
fi
if tool_missing rsync; then
  rsync_missing=1
  warn_missing_tool rsync 'brew install rsync' 'release-scrub leak check, 01-files-present, 02-marker-strip'
fi
if [ "$mode" != push ] && tool_missing pnpm; then
  pnpm_missing=1
  warn_missing_tool pnpm 'npm install -g pnpm' 'knip (.gaia/cli), knip (apps/web)'
fi
if [ "$mode" != push ] && tool_missing bats; then
  bats_missing=1
  warn_missing_tool bats 'brew install bats-core' 'bats whole-tree, bats selected'
fi

# Delta mode: decide whether the delta can stand on the earlier pass, or
# fall back to branch mode. Every reason to fall back is a reason the earlier
# pass no longer speaks for the part of HEAD the delta did not change.
delta_base=""
if [ "$mode" = delta ]; then
  delta_fallback_reason=""
  delta_merge_base=""
  if [ -z "$record_path" ]; then
    delta_fallback_reason="the branch key or the main checkout could not be resolved"
  else
    delta_check_status=0
    delta_recorded="$(gaia_verify_pass_record_check "$main_root" "$branch_key" "$head_sha" "$verified_root" 2>/dev/null)" \
      || delta_check_status=$?
    case "$delta_check_status" in
      0)
        printf 'VERIFIED  %s already has a pass record for HEAD %s; nothing to run\n' "$branch_key" "$(verify_short_sha "$head_sha")"
        exit 0
        ;;
      2) delta_base="$delta_recorded" ;;
      1) delta_fallback_reason="the branch has no pass record" ;;
      7) delta_fallback_reason="the pass record is refused: $delta_recorded" ;;
      *) delta_fallback_reason="the pass record cannot be read (check exit $delta_check_status)" ;;
    esac
  fi
  if [ -z "$delta_fallback_reason" ]; then
    delta_recorded_merge_base="$(gaia_verify_pass_record_fields "$record_path" | cut -f5)"
    delta_merge_base="$(verify_merge_base HEAD 2>/dev/null)" || delta_merge_base=""
    if ! verify_git merge-base --is-ancestor "$delta_base" HEAD 2>/dev/null; then
      delta_fallback_reason="the recorded head $(verify_short_sha "$delta_base") is not an ancestor of HEAD (a rebase or force-push)"
    elif [ -z "$delta_merge_base" ]; then
      delta_fallback_reason="no merge base with refs/remotes/origin/main (run git fetch origin main)"
    elif [ "$delta_recorded_merge_base" = - ]; then
      delta_fallback_reason="the pass record carries no merge base (written before delta mode)"
    elif [ "$delta_recorded_merge_base" != "$delta_merge_base" ]; then
      delta_fallback_reason="the merge base moved since the pass (main merged in or a rebase)"
    elif jq -e '(.skipped // []) | any(endswith(": release bookkeeping only"))' "$record_path" >/dev/null 2>&1; then
      delta_fallback_reason="the recorded pass ran only the release consistency check"
    fi
  fi
  if [ -z "$delta_fallback_reason" ]; then
    delta_scope_output="$run_temporary_directory/delta-scope"
    if ! bash "$verified_root/.gaia/tests/bats-change-scope.sh" --dir "$verified_root" "$delta_base" HEAD \
      >"$delta_scope_output" 2>/dev/null; then
      delta_fallback_reason="the CI change classifier could not read the delta"
    elif [ -s "$delta_scope_output" ]; then
      delta_fallback_reason="the delta touches $(awk -F '\t' 'NR == 1 { print $1 " scope, " $2 }' "$delta_scope_output")"
    else
      while IFS= read -r -d '' delta_path; do
        case "$delta_path" in
          .gaia/tests/verify-harness.sh | .gaia/scripts/bats5.sh)
            delta_fallback_reason="the delta touches $delta_path, which runs this verification"
            break
            ;;
        esac
      done < <(verify_git -c core.quotepath=false diff --name-only --no-renames -z "$delta_base" HEAD -- 2>/dev/null)
    fi
  fi
  if [ -n "$delta_fallback_reason" ]; then
    printf 'FALLBACK  %s: running branch mode\n' "$delta_fallback_reason"
    mode=branch
    delta_base=""
  else
    printf 'EXTENDS  the pass recorded for %s\n' "$(verify_short_sha "$delta_base")"
  fi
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
  verify_report_merge_base HEAD ""
  printf 'RELEASE  %s: the release consistency check replaces the full verification\n' "$release_bookkeeping"
  release_output="$run_temporary_directory/release-manifest-check"
  release_start_seconds="$SECONDS"
  if (cd "$verified_root" && node .gaia/cli/gaia-maintainer release manifest --check) >"$release_output" 2>&1; then
    printf 'PASS  release manifest --check (%ss)\n' "$((SECONDS - release_start_seconds))"
  else
    printf 'FAIL  release manifest --check (%ss)\n' "$((SECONDS - release_start_seconds))"
    verify_print_raw_detail "$release_output"
    printf '  reproduce: node .gaia/cli/gaia-maintainer release manifest --check\n'
    new_failure_count=$((new_failure_count + 1))
  fi
  for release_skipped_step in shell-lint line-limit 'knip (.gaia/cli)' 'knip (apps/web)' 'distribution checks' 'bats whole-tree' 'bats selected'; do
    verify_skip "$release_skipped_step" "release bookkeeping only"
  done
elif [ "$mode" = push ]; then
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
else
  merge_base=""
  verify_report_merge_base HEAD "" && merge_base="$(verify_merge_base HEAD)"
  binary_missing=0
  verify_maintainer_binary_missing "$verified_root" && binary_missing=1

  # The round's or the delta's change: shell-lint lints only its files, and
  # the change selector picks suites over it.
  round_delta_arguments=()
  verify_round_delta_file=""
  delta_paths_read=0
  if [ "$mode" = round ] || [ "$mode" = delta ]; then
    if [ "$mode" = delta ]; then
      round_delta_arguments=("$delta_base" HEAD)
      delta_description="the commits since the pass at $(verify_short_sha "$delta_base")"
    elif [ -n "$(verify_git diff --name-only HEAD -- 2>/dev/null)" ]; then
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
    delta_paths_read=1
    if ! verify_git -c core.quotepath=false diff --name-only --no-renames -z \
      ${round_delta_arguments[@]+"${round_delta_arguments[@]}"} -- >"$verify_round_delta_file" 2>/dev/null; then
      delta_paths_read=0
      # Fail wide: an unread delta lints the whole tree rather than nothing.
      printf 'WARN  the %s delta could not be read; shell-lint covers the whole tree\n' "$mode"
      verify_round_delta_file=""
      : >"$run_temporary_directory/round-delta"
    elif verify_delta_names_shell_lint_input "$verify_round_delta_file"; then
      printf 'NOTE  the %s delta changes an input of shell-lint'\''s own verdict; shell-lint covers the whole tree\n' "$mode"
      verify_round_delta_file=""
    fi
    delta_path_count=0
    while IFS= read -r -d '' delta_path; do
      delta_path_count=$((delta_path_count + 1))
    done <"$run_temporary_directory/round-delta"
    printf 'DELTA  %s: %s path(s)\n' "$delta_description" "$delta_path_count"
  fi

  # Without shellcheck the linter passes cannot run, but the folded guards
  # (the protected-test gate among them) need no linter and still run.
  verify_shell_lint_guards_only="$shellcheck_missing"
  verify_run_check shell-lint "$verified_root" "$merge_base" "" ""
  if [ "$shellcheck_missing" -eq 1 ]; then
    verify_skip "shell-lint shellcheck and bash-3.2 parse passes" "shellcheck not found"
  fi
  if [ "$node_missing" -eq 1 ]; then
    verify_skip line-limit "node not found"
  elif [ ! -x "$verified_root/.gaia/cli/gaia" ]; then
    printf 'WARN  .gaia/cli/gaia not found or not executable: build with pnpm -C .gaia/cli bundle; CI remains the only check for line-limit\n'
    verify_skip line-limit ".gaia/cli/gaia not found or not executable"
  else
    verify_run_check line-limit "$verified_root" "$merge_base" "" ""
  fi
  for knip_kind in cli-knip web-knip; do
    knip_label="$(verify_label_for "$knip_kind")"
    knip_member=.gaia/cli
    [ "$knip_kind" = web-knip ] && knip_member=apps/web
    if [ "$pnpm_missing" -eq 1 ]; then
      verify_skip "$knip_label" "pnpm not found"
    elif [ ! -d "$verified_root/$knip_member/node_modules" ]; then
      printf 'WARN  %s/node_modules not found: install with pnpm install; CI remains the only check for %s\n' \
        "$knip_member" "$knip_label"
      verify_skip "$knip_label" "$knip_member/node_modules not found"
    elif [ "$mode" != round ] && knip_untracked="$(verify_git -c core.quotepath=false ls-files --others --exclude-standard -- "$knip_member" 2>/dev/null)" \
      && [ -n "$knip_untracked" ]; then
      # knip reads every file git does not ignore, and CI's checkout holds only
      # tracked ones, so a scratch file can fail a step CI passes or hide a
      # finding CI reports. A round's new files are untracked until its commit
      # and are the change it verifies, so round mode runs over them.
      printf 'FAIL  %s (0s)\n' "$knip_label"
      printf '  knip would read untracked files CI never sees; commit, remove or ignore them, then re-run:\n'
      printf '%s\n' "$knip_untracked" | head -n "$verify_detail_line_limit" | sed 's/^/    /'
      new_failure_count=$((new_failure_count + 1))
    else
      verify_run_check "$knip_kind" "$verified_root" "$merge_base" "" ""
    fi
  done
  verify_run_distribution "$verified_root" "$merge_base" "" "" "$binary_missing"

  # Bats selection.
  marked_suites="$run_temporary_directory/marked-suites"
  selected_suites="$run_temporary_directory/selected-suites"
  selector_error="$run_temporary_directory/selector-error"
  : >"$marked_suites"
  : >"$selected_suites"
  run_whole_tree=1
  whole_tree_skip_reason=""
  selected_skip_reason=""
  selector_status=0
  selector_arguments=()
  if [ "$mode" = branch ]; then
    if [ -n "$merge_base" ]; then
      selector_arguments=("$merge_base" HEAD)
    else
      selected_skip_reason="no merge base with refs/remotes/origin/main (run git fetch origin main)"
    fi
  else
    selector_arguments=(${round_delta_arguments[@]+"${round_delta_arguments[@]}"})
    if [ "$mode" = round ]; then
      run_whole_tree=0
      whole_tree_skip_reason="round mode leaves the whole-tree suites to branch mode and CI"
    fi
  fi

  if [ "$bats_missing" -eq 1 ]; then
    verify_skip "bats whole-tree" "bats not found"
    verify_skip "bats selected" "bats not found"
  else
    marked_discovery_failed=0
    if [ "$run_whole_tree" -eq 1 ]; then
      verify_marked_suites "$verified_root" >"$marked_suites" 2>"$selector_error" || marked_discovery_failed=1
    fi
    if [ "${#selector_arguments[@]}" -gt 0 ]; then
      bash "$verified_root/.gaia/scripts/bats-suites-for-change.sh" --dir "$verified_root" \
        ${selector_arguments[@]+"${selector_arguments[@]}"} >"$selected_suites" 2>>"$selector_error"
      selector_status=$?
    fi
    if [ "$run_whole_tree" -eq 1 ] && [ "$selector_status" -eq 0 ]; then
      # A suite in both sets runs once, in full, under bats selected: the
      # whole-tree step keeps only the marked suites the selector did not pick,
      # because it runs just the tagged tests and would drop the rest.
      LC_ALL=C sort -u "$marked_suites" -o "$marked_suites"
      LC_ALL=C sort -u "$selected_suites" -o "$selected_suites"
      marked_discovered_count=$(wc -l <"$marked_suites")
      LC_ALL=C comm -23 "$marked_suites" "$selected_suites" >"$marked_suites.only"
      mv "$marked_suites.only" "$marked_suites"
      # Delta mode drops a marked suite whose declared read scope misses the
      # delta. Branch mode keeps the whole set, and an unread delta keeps it
      # too: an empty path list would miss every scope. So does a delta over a
      # chain where some record never ran the whole-tree step, since a change
      # in scope there was never tested.
      scope_skipping=0
      if [ "$mode" = delta ] && [ "$delta_paths_read" -eq 1 ]; then
        if verify_chain_ran_whole_tree "$record_path"; then
          scope_skipping=1
        else
          printf 'NOTE  bats whole-tree: a pass this delta extends did not run the whole-tree step, so every marked suite runs\n'
        fi
      fi
      if [ "$scope_skipping" -eq 1 ]; then
        : >"$marked_suites.in-scope"
        scope_skipped_count=0
        scope_skipped_suites=""
        while IFS= read -r marked_suite; do
          if verify_read_scope_misses "$verified_root" "$marked_suite" "$run_temporary_directory/round-delta"; then
            scope_skipped_count=$((scope_skipped_count + 1))
            scope_skipped_suites="${scope_skipped_suites:+$scope_skipped_suites, }$marked_suite"
          else
            printf '%s\n' "$marked_suite" >>"$marked_suites.in-scope"
          fi
        done <"$marked_suites"
        mv "$marked_suites.in-scope" "$marked_suites"
        if [ "$scope_skipped_count" -gt 0 ]; then
          printf 'NOTE  bats whole-tree: %s marked suite(s) not run: each declared read scope misses the delta\n' "$scope_skipped_count"
          # The pass record names them, so a reader of the record can tell
          # which whole-tree suites this head never ran.
          printf 'bats whole-tree (read scope): not run, each declared read scope misses the delta: %s\n' \
            "$scope_skipped_suites" >>"$skipped_list_file"
        fi
      fi
    fi

    if [ "$marked_discovery_failed" -eq 1 ]; then
      printf 'FAIL  bats whole-tree (0s)\n'
      printf '  the whole-tree mark discovery failed:\n'
      verify_print_raw_detail "$selector_error"
      printf "  reproduce: git grep -l -E '%s' -- '*.bats'\n" "$verify_whole_tree_mark_pattern"
      new_failure_count=$((new_failure_count + 1))
    elif [ "$run_whole_tree" -eq 0 ]; then
      verify_skip "bats whole-tree" "$whole_tree_skip_reason"
    elif [ ! -s "$marked_suites" ]; then
      if [ "${scope_skipped_count:-0}" -gt 0 ]; then
        verify_skip "bats whole-tree" "$verify_whole_tree_out_of_scope_reason"
      elif [ "${marked_discovered_count:-0}" -gt 0 ]; then
        verify_skip "bats whole-tree" "$verify_whole_tree_all_selected_reason"
      else
        verify_skip "bats whole-tree" "$verify_whole_tree_none_marked_reason"
      fi
    else
      verify_run_bats_step "bats whole-tree" "$verified_root" "$marked_suites" "$merge_base" whole-tree
    fi

    if [ -n "$selected_skip_reason" ]; then
      verify_skip "bats selected" "$selected_skip_reason"
    elif [ "$selector_status" -ne 0 ]; then
      printf 'FAIL  bats selected (0s)\n'
      printf '  the change selector exited %s; this is not an empty selection:\n' "$selector_status"
      verify_print_raw_detail "$selector_error"
      printf '  reproduce: bash .gaia/scripts/bats-suites-for-change.sh --dir .'
      printf ' %s' ${selector_arguments[@]+"${selector_arguments[@]}"}
      printf '\n'
      new_failure_count=$((new_failure_count + 1))
    elif [ ! -s "$selected_suites" ]; then
      if [ "$mode" = round ]; then
        verify_skip "bats selected" "no suite references the round's delta"
      elif [ "$mode" = delta ]; then
        verify_skip "bats selected" "no suite references the delta"
      else
        verify_skip "bats selected" "no suite references the change"
      fi
    else
      verify_run_bats_step "bats selected" "$verified_root" "$selected_suites" "$merge_base"
    fi
  fi
fi

printf 'TOTAL %ss\n' "$SECONDS"
if [ "$new_failure_count" -gt 0 ]; then
  printf 'VERDICT  fail: %s check(s) with a failure absent on the merge base\n' "$new_failure_count"
  exit_status=1
else
  printf 'VERDICT  verified: no failure absent on the merge base\n'
  exit_status=0
fi

if [ "$mode" = branch ] || [ "$mode" = delta ]; then
  if [ "$exit_status" -ne 0 ]; then
    printf 'No pass record written: the run has a failure absent on the merge base.\n'
  elif [ "$jq_missing" -eq 1 ]; then
    printf 'WARN  no pass record written: jq not found; the audit dispatch gate will deny until jq is installed (brew install jq) and branch mode is re-run\n'
  elif [ -z "$record_path" ]; then
    printf 'WARN  no pass record written: the branch key or the main checkout could not be resolved\n'
  else
    # The private writer: atomic (temporary file in the same directory, then
    # mv). It is inline rather than a function so nothing can source it. A
    # delta run first copies the record it extends into the chain, and only
    # while that record still names the head it extended: a branch run that
    # replaced it meanwhile leaves the delta unrecorded.
    record_directory="${record_path%/*}"
    record_temporary=""
    record_chain_ready=1
    if [ "$mode" = delta ]; then
      record_chain_directory="${record_path%.json}.chain"
      record_chain_ready=0
      if [ "$(gaia_verify_pass_record_fields "$record_path" 2>/dev/null | cut -f1)" = "$delta_base" ] \
        && mkdir -p "$record_chain_directory" \
        && cp "$record_path" "$record_chain_directory/$delta_base.json"; then
        record_chain_ready=1
      fi
    fi
    record_merge_base="${merge_base:-}"
    if [ "$record_chain_ready" -eq 1 ] && mkdir -p "$record_directory" \
      && record_temporary="$(mktemp "$record_directory/.verify-pass.XXXXXX")" \
      && jq -n \
        --arg branch "$branch_key" \
        --arg head "$head_sha" \
        --arg mode "$mode" \
        --arg extends "$delta_base" \
        --arg merge_base "$record_merge_base" \
        --arg written_at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
        --rawfile skipped "$skipped_list_file" \
        --rawfile preexisting "$preexisting_list_file" \
        --rawfile flaky "$flaky_list_file" \
        '{schema: 2, branch: $branch, head: $head, mode: $mode,
          extends: (if $extends == "" then null else $extends end),
          merge_base: $merge_base, written_at: $written_at,
          skipped: ($skipped | split("\n") | map(select(length > 0))),
          preexisting: ($preexisting | split("\n") | map(select(length > 0))),
          flaky: ($flaky | split("\n") | map(select(length > 0)))}' >"$record_temporary" \
      && mv -f "$record_temporary" "$record_path"; then
      # A branch record starts a new chain; only a delta's fallback reaches
      # here with the earlier one still on disk.
      [ "$mode" = branch ] && rm -rf "${record_path%.json}.chain"
      printf 'Pass record written: %s\n' "$record_path"
    else
      [ -n "$record_temporary" ] && rm -f "$record_temporary"
      if [ "$record_chain_ready" -eq 0 ]; then
        printf 'WARN  no pass record written: the record this delta extends changed or could not be copied into the chain; re-run delta mode\n'
      else
        printf 'WARN  no pass record written: writing %s failed; the audit dispatch gate will deny until branch or delta mode is re-run\n' "$record_path"
      fi
    fi
  fi
fi

exit "$exit_status"
