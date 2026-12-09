#!/usr/bin/env bash
# shellcheck shell=bash
#
# Scratch-tree helpers the autonomy gate's spellings suites share. Sourced from
# a suite's `setup()` after it sets REPO_ROOT:
#
#   . "$REPO_ROOT/.gaia/tests/helpers/autonomy-spellings-tree.sh"
#
# spellings_tree sets TREE and HOOK; call runs the tree's gate on one call.

# shellcheck disable=SC2034 # read by the suites that source this file
SPELLINGS_LIBRARY='.claude/hooks/lib/autonomy-guarded-spellings.sh'

# spellings_tree: a git tree holding a copy of the gate, its
# libraries and its protected set, with the switch live. TREE and HOOK name it.
spellings_tree() {
  TREE="$BATS_TEST_TMPDIR/tree"
  mkdir -p "$TREE/.claude/hooks" "$TREE/.gaia/local/protected"
  cp "$REPO_ROOT/.claude/hooks/autonomy-gate.sh" "$TREE/.claude/hooks/"
  cp -R "$REPO_ROOT/.claude/hooks/lib" "$TREE/.claude/hooks/lib"
  cp -R "$REPO_ROOT/.gaia/scripts" "$TREE/.gaia/scripts"
  cp "$REPO_ROOT/.gaia/autonomy-protected-paths.json" "$TREE/.gaia/"
  # The web app's package descriptor: without it the protected set cannot be
  # read and every guarded write is refused for that reason, not as protected.
  mkdir -p "$TREE/apps/web"
  cp "$REPO_ROOT/apps/web/gaia.package.json" "$TREE/apps/web/"
  git -C "$TREE" init -q -b main
  jq -n '{enabled: true, expires_at: (now + 3600 | todate), may_merge: false}' >"$TREE/.gaia/local/protected/autonomy.json"
  HOOK="$TREE/.claude/hooks/autonomy-gate.sh"
}

# set_scan_deadline <hook> <seconds>: set a copy of the gate's scan deadline, and
# prove it took, so a no-op edit cannot pass for the change.
set_scan_deadline() {
  sed -i.bak "s/^AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=.*/AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=$2/" "$1"
  grep -qxF "AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=$2" "$1"
}

# call <tool> <tool_input-json> [PATH]: run the tree's gate on one call from its root.
call() {
  local payload
  payload=$(jq -nc --arg tool "$1" --argjson input "$2" --arg cwd "$TREE" \
    '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: $tool, tool_input: $input}')
  # shellcheck disable=SC2016 # the inner bash expands $1 and $2
  run env PATH="${3:-$PATH}" bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOK"
}

# `status` and `output` are set by bats' own `run`, which shellcheck cannot see
# in a `.sh` file.
# shellcheck disable=SC2154
denied() {
  [ "$status" -eq 0 ] || return 1
  [ "$(jq -r '.hookSpecificOutput.permissionDecision' <<<"$output")" = deny ]
}
# shellcheck disable=SC2154
silent() { [ "$status" -eq 0 ] && [ -z "$output" ]; }
