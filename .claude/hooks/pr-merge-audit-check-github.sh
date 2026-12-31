#!/usr/bin/env bash
# pr-merge-audit-check-github.sh: the bounded gh every GitHub read of the merge
# gate runs through, the sentence a deny adds when gh gave no answer, and the CI
# check of a pull request that no audit waits for.
#
# pr-merge-audit-check.sh sources it from its own directory, ahead of the
# binding, bypass and review siblings; it is never run on its own. It needs
# _audit_github_deadline_seconds from lib/audit-base-provenance.sh, which the
# parent loads first.
#
# Bash 3.2 compatible (macOS-default bash).

# Once this is loaded, every gh call of the gate, the sourced libraries'
# included, runs through this function; none reaches the shared runner's direct
# entry points. The script gate_require_ci_where_unenforced starts is out of its
# reach, so that whole script runs under one bound of its own. The harness lets a
# hook that times out pass its merge, so a hung call would fail this gate open. Both bounds are wall-clock ($SECONDS, from
# process start), not the shared runner's `sleep 0.1` tick count, which
# oversleeps under load. A call is cut just past _audit_github_deadline_seconds
# (at most 15 s), and no call starts after gate_gh_budget_seconds, so gh calls
# end by about 216 s, leaving the rest of the 240 s registered timeout for local
# work. A cut or unstarted call answers 124, which every caller reads as no
# answer.
gate_gh_budget_seconds=200

# gate_run_bounded <seconds> <output file> <error file> <command>...: run the
# command, and end it with everything it started once <seconds> have passed,
# answering 124.
gate_run_bounded() {
  # Job control in the subshell only gives the command its own process group
  # (bash 3.2 too).
  (
    set -m
    deadline=$1 output_file=$2 error_file=$3
    shift 3
    started=$SECONDS
    GH_PROMPT_DISABLED=1 GIT_TERMINAL_PROMPT=0 "$@" >"$output_file" 2>"$error_file" </dev/null &
    command_pid=$!
    while kill -0 "$command_pid" 2>/dev/null; do
      if [ $((SECONDS - started)) -gt "$deadline" ]; then
        kill -TERM -- "-$command_pid" 2>/dev/null; sleep 0.2; kill -KILL -- "-$command_pid" 2>/dev/null
        wait "$command_pid" 2>/dev/null; exit 124
      fi
      sleep 0.1
    done
    wait "$command_pid"
  ) 2>/dev/null
}

# shellcheck disable=SC2329  # invoked by name: every later `gh` call in this hook and its sourced files resolves here
gh() {
  local output_file error_file run_status
  if [ "$SECONDS" -ge "$gate_gh_budget_seconds" ]; then
    printf 'PR merge gate: gh not run: this hook has used its %ss time budget\n' "$gate_gh_budget_seconds" >&2
    return 124
  fi
  type -P gh >/dev/null 2>&1 || return 127
  output_file="$(mktemp "${TMPDIR:-/tmp}/pr-merge-gate-gh.XXXXXX")" || return 1
  error_file="$(mktemp "${TMPDIR:-/tmp}/pr-merge-gate-gh.XXXXXX")" || { rm -f "$output_file"; return 1; }
  gate_run_bounded "$(_audit_github_deadline_seconds)" "$output_file" "$error_file" command gh "$@"
  run_status=$?
  cat "$output_file" 2>/dev/null
  cat "$error_file" >&2 2>/dev/null
  rm -f "$output_file" "$error_file"
  return "$run_status"
}

# gate_gh_failure_hint: the one sentence a deny on a failed gh answer adds: the
# spent gh budget once $SECONDS reaches it, else a check of gh. The gh wrapper
# above refuses every call once the hook has spent $gate_gh_budget_seconds, and
# the pull-request record and head lookups drop gh's stderr, so without this a
# spent budget would read as an auth or network failure.
gate_gh_failure_hint() {
  if [ "$SECONDS" -ge "$gate_gh_budget_seconds" ]; then
    printf 'This hook spent its %ss gh time budget, so gh did not run.' "$gate_gh_budget_seconds"
  else
    printf '%s' "Check gh (\`gh auth status\`, the network)."
  fi
}

# gate_require_ci_where_unenforced <number>: deny while CI on the pull request
# has not passed, where GitHub offers the repository no required checks and so
# lets every merge through. Called on both bypass allows, before any stamp,
# because an audited pull request had its CI read by the audit. The wait script
# decides, and answers at once where GitHub offers required checks. Exit 8 says
# that none of the CI jobs GAIA waits for runs there, and allows: a deny would
# never end.
gate_require_ci_where_unenforced() {
  # shellcheck disable=SC2154  # the parent sets _repository_root_directory
  local number="$1" script="$_repository_root_directory/.gaia/scripts/pr-wait-merge.sh"
  local output_file error_file run_status=0 seconds verdict='' reason='' next_step
  local wait_command="bash .gaia/scripts/pr-wait-merge.sh --pr ${number} --where-unenforced --attempts 20"
  seconds=$(($(_audit_github_deadline_seconds) * 4))
  [ "$seconds" -le $((gate_gh_budget_seconds - SECONDS)) ] || seconds=$((gate_gh_budget_seconds - SECONDS))
  if [ "$seconds" -le 0 ]; then
    run_status=124
  elif output_file="$(mktemp "${TMPDIR:-/tmp}/pr-merge-gate-ci.XXXXXX")" \
    && error_file="$(mktemp "${TMPDIR:-/tmp}/pr-merge-gate-ci.XXXXXX")"; then
    gate_run_bounded "$seconds" "$output_file" "$error_file" \
      bash "$script" --pr "$number" --where-unenforced --attempts 1 || run_status=$?
    verdict="$(cat "$output_file")"
    reason="$(cat "$error_file")"
  else
    run_status=1
  fi
  rm -f "${output_file:-}" "${error_file:-}"
  case "$run_status" in
    0 | 8) return 0 ;;
    # Only the last line says what stood in the way of GREEN.
    5) reason="${reason##*$'\n'}" ;;
    124) reason="The check did not finish in time. $(gate_gh_failure_hint)" ;;
  esac
  case "$run_status" in
    3 | 4 | 6) next_step="fix what it names, then wait" ;;
    *) next_step="wait" ;;
  esac
  gate_emit_deny "PR merge gate: pull request ${number} takes no audit, and this gate could not confirm that its CI lets it merge${verdict:+ (${verdict})}. ${reason:-The check gave no reason (exit ${run_status}).}

To unblock: ${next_step} with \`${wait_command}\`. Retry the merge when that prints GREEN or NOT_NEEDED. On NO_CHECKS, first do what wiki/concepts/PR Merge Workflow.md (### 4. Merge) says for it."
}
