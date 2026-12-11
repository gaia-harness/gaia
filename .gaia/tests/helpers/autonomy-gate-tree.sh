#!/usr/bin/env bash
# shellcheck shell=bash
#
# Shared by .gaia/tests/hooks/autonomy-gate-guarded-spellings.bats and
# autonomy-gate-glob.bats: run a copy of the gate in a scratch tree under a live
# autonomy switch. The sourcing suite sets REPO_ROOT.
# shellcheck disable=SC2154,SC2034 # REPO_ROOT is the suite's; TREE and HOOK are read by it

# spellings_tree: a git tree holding a copy of the gate, its
# libraries and its protected set, with the switch live. TREE and HOOK name it.
spellings_tree() {
  TREE="$BATS_TEST_TMPDIR/tree"
  mkdir -p "$TREE/.claude/hooks" "$TREE/.gaia/local/protected"
  cp "$REPO_ROOT/.claude/hooks/autonomy-gate.sh" "$TREE/.claude/hooks/"
  cp -R "$REPO_ROOT/.claude/hooks/lib" "$TREE/.claude/hooks/lib"
  cp -R "$REPO_ROOT/.gaia/scripts" "$TREE/.gaia/scripts"
  cp "$REPO_ROOT/.gaia/autonomy-protected-paths.json" "$TREE/.gaia/"
  git -C "$TREE" init -q -b main
  jq -n '{enabled: true, expires_at: (now + 3600 | todate), may_merge: false}' >"$TREE/.gaia/local/protected/autonomy.json"
  HOOK="$TREE/.claude/hooks/autonomy-gate.sh"
}

# call <tool> <tool_input-json> [PATH]: run the tree's gate on one call from its root.
call() {
  local payload
  payload=$(jq -nc --arg tool "$1" --argjson input "$2" --arg cwd "$TREE" \
    '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: $tool, tool_input: $input}')
  run env PATH="${3:-$PATH}" bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOK"
}

# system_call <command>: a Bash call through the tree's gate under `/bin/bash`,
# whose job-control notice for the killed watchdog goes to stderr, so stderr is
# dropped to leave the verdict alone.
system_call() {
  local payload
  payload=$(jq -nc --arg command "$1" --arg cwd "$TREE" \
    '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: $command}}')
  run env PATH="/bin:$PATH" bash -c 'printf "%s" "$1" | bash "$2" 2>/dev/null' _ "$payload" "$HOOK"
}

denied() {
  [ "$status" -eq 0 ] || return 1
  [ "$(jq -r '.hookSpecificOutput.permissionDecision' <<<"$output")" = deny ]
}
silent() { [ "$status" -eq 0 ] && [ -z "$output" ]; }

# glob_tree: spellings_tree with protected files a glob can reach from its
# root, and an unprotected one beside them. The package descriptor lets the gate
# read the protected set, which it otherwise refuses every write for.
glob_tree() {
  spellings_tree
  mkdir -p "$TREE/.claude/agents" "$TREE/out" "$TREE/apps/web"
  cp "$REPO_ROOT/apps/web/gaia.package.json" "$TREE/apps/web/"
  touch "$TREE/CLAUDE.md" "$TREE/.claude/agents/a.md" "$TREE/out/x.log"
  patient_scans
}

# patient_scans: remove the scan deadline from the tree's gate, so a loaded host
# cannot turn a verdict into a timeout, and make it exit 3 when its scan child
# fails, which it otherwise answers with the same deny as a command it refused to
# read. The watchdog is replaced rather than given a longer deadline: the sleep
# it leaves behind would hold the suite open for that long.
# shellcheck disable=SC2016 # the markers are the gate's source text
patient_scans() {
  local source
  local failure='if [ "$scan_status" -ne 0 ]; then'
  local loud_failure='if [ "$scan_status" -ne 0 ]; then exit 3; fi; if false; then'
  # The replacement holds no `&`, which bash 5.2 would read as the matched text.
  local watchdog='sleep "$remaining_seconds"; kill "$scan_process" 2>/dev/null'
  local no_watchdog=':'
  source=$(<"$HOOK")
  [[ "$source" == *"$failure"* && "$source" == *"$watchdog"* ]] || return 1
  source=${source/"$failure"/$loud_failure}
  printf '%s\n' "${source/"$watchdog"/$no_watchdog}" >"$HOOK"
}
