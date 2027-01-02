#!/usr/bin/env bash
# pr-merge-audit-check-unattended.sh: the merge gate's unattended-run arm, the autonomy switch's may_merge and --admin.
#
# One contiguous span of the merge gate. pr-merge-audit-check.sh sources it
# from its own directory before the repo-scope check, so it runs over the
# parent's globals ($GAIA_HOOK_CWD, $GAIA_HOOK_SESSION_ID, $command_line,
# $input, $_jq_library_directory), its gate_emit_deny and its
# _gate_refuse_broken_exit; it is never run on its own. The parent denies when
# this file is missing or did not define _gate_log_unattended_merge.
#
# Bash 3.2 compatible (macOS-default bash).

# shellcheck disable=SC2034,SC2154  # the gate globals cross files: the parent sets and reads them

# While the autonomy switch is live, may_merge decides whether Claude merges at
# all; autonomy-lib.sh reads it and this gate never parses the switch.
# may_merge false denies every merge this gate arms on, `--auto` and another
# repository's included, before and independent of the clearance check.
# may_merge true leaves the merge to that check, and a merge it allows is
# appended to the decision log first; an append that reports a failure turns the
# allow into a deny. When no process can start, a merge this gate has cleared may
# go ahead without its line. The switch is resolved
# from the payload cwd, the checkout the session runs in, as the autonomy gate
# resolves it. A library that will not load denies: without it the gate cannot
# tell an unattended run from an attended one.
#
# A merge with --admin goes past the rules GitHub has for the branch, and only a
# person can decide that, in every repository. While the switch is live it is
# denied here. In a session autonomy_session_headless calls headless it goes to
# the person instead, because that function also counts Claude Desktop and the
# IDE extensions, where somebody can answer; with nobody present Claude Code
# refuses the call. That question replaces an allow and never a check, so it is
# only noted here: the gate asks it where it would let the merge go.

# _gate_park_or_report <park sentence>: print what a refusal tells its caller to
# do: the park sentence for the main thread, a report to the agent that started
# it for a sub-agent. With the library gone the caller reads as the main thread.
# shellcheck disable=SC2329 # invoked in the refusals below
_gate_park_or_report() {
  # shellcheck source=lib/payload-agent.sh
  [ -f "$_jq_library_directory/payload-agent.sh" ] && . "$_jq_library_directory/payload-agent.sh" 2>/dev/null
  if type gaia_payload_from_subagent >/dev/null 2>&1 && gaia_payload_from_subagent "$input"; then
    printf '%s' "$GAIA_SUBAGENT_REPORT"
  else
    printf '%s' "$1"
  fi
}

# _gate_merges_with_admin: does the merge carry --admin? Where the scanner cannot
# read the merge, as in `cd <other checkout> && gh pr merge`, any `--admin` in the
# command counts, `--admin=false` included.
_gate_merges_with_admin() {
  if type gaia_scan_gh_merge >/dev/null 2>&1 && gaia_scan_gh_merge "$command_line"; then
    [ "$GAIA_GH_MERGE_ADMIN" -eq 1 ]
    return
  fi
  case "$command_line" in *--admin*) return 0 ;; esac
  return 1
}

# Every decision after the arm goes to the decision file; this EXIT trap reads
# it, logs an allow, and prints the decision to the harness.
# shellcheck disable=SC2329 # invoked by the EXIT trap below
_gate_log_unattended_merge() {
  local decision=''
  exec 1>&3 3>&-
  # This trap replaced the parent's. A process that cannot start ends bash here
  # with no trap left to refuse the merge, so a refusal starts none.
  if [ "$1" -ne 0 ]; then
    _gate_refuse_broken_exit "$1"
    exit "$1"
  fi
  IFS= read -r -d '' decision <&4
  decision="${decision%$'\n'}"
  case "$decision" in
    *'"permissionDecision"'*) printf '%s\n' "$decision" ;;
    *)
      if autonomy_log_decision "$GAIA_HOOK_SESSION_ID" "$(git -C "$_gate_payload_cwd" branch --show-current 2>/dev/null)" \
        'Unattended merge' "Allowed by the PR merge gate: $(printf '%.300s' "$command_line")" "$_gate_payload_cwd"; then
        [ -z "$decision" ] || printf '%s\n' "$decision"
      else
        gate_emit_deny "Unattended run: the PR merge gate allows this merge but cannot append it to the decision log, so it denies. $(_gate_park_or_report "Park this run: bash $_gate_tree/.gaia/scripts/autonomy-park.sh --reason merge-ready --pr <n> --root $_gate_tree, then stop.")"
      fi
      ;;
  esac
}

_gate_payload_cwd=$GAIA_HOOK_CWD
case "$_gate_payload_cwd" in /*) ;; *) _gate_payload_cwd=$PWD ;; esac
_gate_autonomy_library="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." 2>/dev/null && pwd)/.gaia/scripts/autonomy-lib.sh"
# shellcheck source=/dev/null
if [ ! -f "$_gate_autonomy_library" ] || ! . "$_gate_autonomy_library" 2>/dev/null || ! type autonomy_log_decision >/dev/null 2>&1; then
  gate_emit_deny "PR merge gate: cannot load .gaia/scripts/autonomy-lib.sh, so it cannot tell whether an unattended run is merging, and it denies. Restore the library (it ships with the framework) and retry."
fi
_gate_headless_admin=0
if autonomy_active "$_gate_payload_cwd"; then
  _gate_tree=$(git -C "$_gate_payload_cwd" rev-parse --show-toplevel 2>/dev/null) || _gate_tree=$_gate_payload_cwd
  if [ "$(autonomy_field may_merge "$_gate_payload_cwd" 2>/dev/null)" != true ]; then
    gate_emit_deny "Unattended run (the autonomy switch is live) with may_merge false: only a human merges this PR. $(_gate_park_or_report "Park this run, with <n> the pull request this merge names: bash $_gate_tree/.gaia/scripts/autonomy-park.sh --reason merge-ready --pr <n> --root $_gate_tree, then stop.") Do not retry the merge by another command or spelling."
  fi
  ! _gate_merges_with_admin || gate_emit_deny "Unattended run: --admin merges past the rules GitHub has for the branch, and only a person can decide that. Merge without --admin: GitHub then merges once its rules allow it."
  _gate_decision_file=$(mktemp "${TMPDIR:-/tmp}/pr-merge-gate.XXXXXX") || {
    gate_emit_deny "PR merge gate: cannot create a temporary file, so it cannot log this unattended merge, and it denies. Check TMPDIR and retry."
  }
  # Removed while open, so the trap has no file to clean up.
  # shellcheck disable=SC2094 # the trap reads only once the gate has stopped writing
  exec 3>&1 4<"$_gate_decision_file" 1>"$_gate_decision_file"
  rm -f "$_gate_decision_file"
  trap '_gate_log_unattended_merge "$?"' EXIT
elif autonomy_session_headless && _gate_merges_with_admin; then
  _gate_headless_admin=1
fi
