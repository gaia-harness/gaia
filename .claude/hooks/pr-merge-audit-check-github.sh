#!/usr/bin/env bash
# pr-merge-audit-check-github.sh: the bounded gh every GitHub read of the merge
# gate runs through, and the sentence a deny adds when gh gave no answer.
#
# pr-merge-audit-check.sh sources it from its own directory, ahead of the
# binding, bypass and review siblings; it is never run on its own. It needs
# _audit_github_deadline_seconds from lib/audit-base-provenance.sh, which the
# parent loads first.
#
# Bash 3.2 compatible (macOS-default bash).

# Once this is loaded, every gh call of the gate, the sourced libraries'
# included, runs through this function; none reaches the shared runner's direct
# entry points. The harness lets a hook that times out pass its merge, so a hung
# call would fail this gate open. Both bounds are wall-clock ($SECONDS, from
# process start), not the shared runner's `sleep 0.1` tick count, which
# oversleeps under load. A call is cut just past _audit_github_deadline_seconds
# (at most 15 s), and no call starts after gate_gh_budget_seconds, so gh calls
# end by about 216 s, leaving the rest of the 240 s registered timeout for local
# work. A cut or unstarted call answers 124, which every caller reads as no
# answer.
gate_gh_budget_seconds=200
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
  # Job control in the subshell only gives gh its own process group (bash 3.2 too).
  (
    set -m
    local deadline started gh_pid
    deadline=$(_audit_github_deadline_seconds)
    started=$SECONDS
    GH_PROMPT_DISABLED=1 GIT_TERMINAL_PROMPT=0 command gh "$@" >"$output_file" 2>"$error_file" </dev/null &
    gh_pid=$!
    while kill -0 "$gh_pid" 2>/dev/null; do
      if [ $((SECONDS - started)) -gt "$deadline" ]; then
        kill -TERM -- "-$gh_pid" 2>/dev/null; sleep 0.2; kill -KILL -- "-$gh_pid" 2>/dev/null
        wait "$gh_pid" 2>/dev/null; exit 124
      fi
      sleep 0.1
    done
    wait "$gh_pid"
  ) 2>/dev/null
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
