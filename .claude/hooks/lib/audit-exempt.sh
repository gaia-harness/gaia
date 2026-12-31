#!/usr/bin/env bash
# shellcheck shell=bash
# audit-exempt.sh: asks the audit CLI whether a pull request changes only
# comments, docs or class names, for the two hooks that gate `gh pr merge` and
# for .gaia/scripts/pr-review-gate.sh.
# Sourced, never executed. The caller has sourced .gaia/scripts/main-root-lib.sh.
#
# Bash 3.2 compatible (macOS-default bash).

# _audit_exempt_deadline_seconds: how long the command may run. The merge gate's
# registered hook timeout lets the merge run, so this sits well below it.
# GAIA_AUDIT_EXEMPT_DEADLINE_SECONDS may only lower it (an integer from 1 to
# 60; anything else is ignored), which keeps the expiry path testable.
_audit_exempt_deadline_seconds() {
  local seconds="${GAIA_AUDIT_EXEMPT_DEADLINE_SECONDS:-60}"
  case "$seconds" in
    '' | *[!0-9]*) seconds=60 ;;
  esac
  if [ "$seconds" -lt 1 ] || [ "$seconds" -gt 60 ]; then
    seconds=60
  fi
  printf '%s' "$seconds"
}

# _audit_exempt_run_bounded <command>...: run the command, and end it with
# everything it started once the deadline has passed, answering 124.
_audit_exempt_run_bounded() {
  # Job control in the subshell only gives the command its own process group
  # (bash 3.2 too).
  (
    set -m
    deadline="$(_audit_exempt_deadline_seconds)"
    started=$SECONDS
    "$@" </dev/null &
    command_pid=$!
    while kill -0 "$command_pid" 2>/dev/null; do
      if [ $((SECONDS - started)) -gt "$deadline" ]; then
        kill -KILL -- "-$command_pid" 2>/dev/null
        wait "$command_pid" 2>/dev/null
        exit 124
      fi
      sleep 0.1
    done
    wait "$command_pid"
  ) 2>/dev/null
}

# audit_change_is_exempt <tree root> <base> <head>: return 0 only when
# `gaia audit exempt` proves every change from <base> to <head> in <tree root>
# is to comments, docs or plain class names. <base> and <head> are full commit
# ids, and <head> is what <tree root> has checked out.
#
# The bundle is always the main checkout's. A branch can change the one in its
# own worktree, so an unresolvable main checkout proves nothing rather than
# falling back to <tree root>. The exit status alone is not the proof: the
# answer has to name <head>.
audit_change_is_exempt() {
  local exempt_tree_root="$1" exempt_base="$2" exempt_head="$3" main_root answer
  [ -n "$exempt_tree_root" ] && [ -n "$exempt_base" ] && [ -n "$exempt_head" ] || return 1
  main_root="$(gaia_resolve_main_root "$exempt_tree_root" 2>/dev/null)" || return 1
  [ -n "$main_root" ] && [ -x "$main_root/.gaia/cli/gaia" ] || return 1
  answer="$(_audit_exempt_run_bounded "$main_root/.gaia/cli/gaia" audit exempt \
    --root "$exempt_tree_root" --base "$exempt_base" --head "$exempt_head")" || return 1
  [ "$answer" = "exempt $exempt_head" ]
}
