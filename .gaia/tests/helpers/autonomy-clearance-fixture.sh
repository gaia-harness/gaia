#!/usr/bin/env bash
# shellcheck shell=bash
#
# Shared by the autonomy clearance suites (.gaia/tests/hooks/autonomy-clearance.bats
# and autonomy-clearance-hook.bats) and autonomy-gate.bats: load the clearance
# with the arm under a given shell, run the gate hook under a live autonomy
# switch, and copy the hook with a scan deadline no loaded host reaches.

# clearance_setup: set REPO_ROOT, LIBRARY and SHELLS. On a Mac /bin/bash is bash
# 3.2, whose splitting and here-strings differ; Linux CI runs bash 5 twice.
# shellcheck disable=SC2034 # read by the suites that source this
clearance_setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  LIBRARY="$REPO_ROOT/.claude/hooks/lib"
  SHELLS=(/bin/bash "$(command -v bash)")
}

# in_shell <shell> <script> [argument...]: run the script under the shell with
# the clearance and the arm loaded.
# The `bash -c` body is single-quoted so its `$` reaches the inner interpreter.
# shellcheck disable=SC2016
in_shell() {
  local shell="$1" script="$2"
  shift 2
  run "$shell" -c '
    library="$1"; shift
    . "$library/autonomy-guarded-spellings.sh"
    . "$library/audit-loop-write-scan.sh"
    . "$library/bash-write-target.sh"
    . "$library/autonomy-statements.sh"
    . "$library/autonomy-assignments.sh"
    . "$library/autonomy-clearance.sh"
    eval "$1"
  ' _ "$LIBRARY" "$script" "$@"
}

# The verdict on each command, one line each (the command shell-quoted, so a
# newline in it stays on the line): CLEAR or ARM.
# shellcheck disable=SC2016
verdicts() {
  in_shell "$1" 'shift; for command in "$@"; do verdict=ARM; gaia_autonomy_cleared "$command" && verdict=CLEAR; printf "%s %q\n" "$verdict" "$command"; done' "${@:2}"
}

# gate_fixture: a main checkout with the autonomy switch on, for the cases that
# run the hook.
# shellcheck disable=SC2034 # HOOK and MAIN are read by the suites
gate_fixture() {
  HOOK="${AUTONOMY_GATE_HOOK:-$REPO_ROOT/.claude/hooks/autonomy-gate.sh}"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/helpers/audit-loop-fixture.sh"
  alf_init
  alf_branch feat/gate
  MAIN="$ALF_ROOT"
  mkdir -p "$MAIN/.gaia/local/protected"
  jq -n '{enabled: true, expires_at: (now + 3600 | todate), may_merge: false}' >"$MAIN/.gaia/local/protected/autonomy.json"
}

# patient_hook [hook]: set PATIENT_HOOK to a copy of the hook (the repo's by
# default), with the libraries and data files of its own tree, and a deadline no
# loaded host reaches.
# shellcheck disable=SC2034 # PATIENT_HOOK is read by the suites
patient_hook() {
  local hook="${1:-$REPO_ROOT/.claude/hooks/autonomy-gate.sh}" patient="$BATS_TEST_TMPDIR/patient" hooks tree
  hooks=$(cd "$(dirname "$hook")" && pwd)
  tree=$(cd "$hooks/../.." && pwd)
  mkdir -p "$patient/.claude" "$patient/.gaia" "$patient/apps/web"
  cp -R "$hooks" "$patient/.claude/hooks"
  cp -R "$tree/.gaia/scripts" "$patient/.gaia/scripts"
  cp "$tree/.gaia/autonomy-protected-paths.json" "$tree/.gaia/packages.json" "$patient/.gaia/"
  cp "$tree/apps/web/gaia.package.json" "$patient/apps/web/"
  PATIENT_HOOK="$patient/.claude/hooks/${hook##*/}"
  sed -i.bak 's/^AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=.*/AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=120/' "$PATIENT_HOOK"
  grep -qx 'AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=120' "$PATIENT_HOOK"
}

# run_hook <shell> <hook> <command>: run the hook on a Bash call, stderr
# dropped since bash 3.2 reports the killed watchdog there.
# shellcheck disable=SC2016
run_hook() {
  local payload
  payload=$(jq -nc --arg cwd "$MAIN" --arg command "$3" \
    '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: $command}}')
  run "$1" -c 'printf "%s" "$1" | "$2" "$3" 2>/dev/null' _ "$payload" "$1" "$2"
}

denied() {
  [ "$status" -eq 0 ] || return 1
  [ "$(jq -r '.hookSpecificOutput.permissionDecision' <<<"$output")" = deny ]
}
