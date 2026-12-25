#!/usr/bin/env bash
# Shared by the suites of .claude/hooks/block-sensitive-read.sh: one wrapper per
# tool payload and the case-table row. Source it from `setup()`. bats sets
# `status` and `output`, which the linter cannot see from here.
# shellcheck disable=SC2154
. "$BATS_TEST_DIRNAME/helpers/run-hook.sh"
HOOKS_SOURCE_DIRECTORY=$(cd "$BATS_TEST_DIRNAME/../../../.claude/hooks" && pwd)
HOOK_ABSOLUTE_PATH="$HOOKS_SOURCE_DIRECTORY/block-sensitive-read.sh"

# Several payloads in the suites carry Bash commands with single quotes of their own
# (grep '.env' .gitignore), so delivery goes through `invoke_hook`
# (helpers/run-hook.sh) rather than any local variant.
run_hook_read() {
  local path="$1"
  local json
  json=$(jq -n --arg file_path "$path" '{tool_name: "Read", tool_input: {file_path: $file_path}}')
  invoke_hook "$json" "$HOOK_ABSOLUTE_PATH"
}

run_hook_bash() {
  local command_line="$1"
  local json
  json=$(jq -n --arg command "$command_line" '{tool_name: "Bash", tool_input: {command: $command}}')
  invoke_hook "$json" "$HOOK_ABSOLUTE_PATH"
}

run_hook_grep() {
  local path="$1" glob="$2"
  local json
  json=$(jq -n --arg search_path "$path" --arg glob "$glob" '{
    tool_name: "Grep",
    tool_input: ({pattern: "x"}
      + (if $search_path == "" then {} else {path: $search_path} end)
      + (if $glob == "" then {} else {glob: $glob} end))
  }')
  invoke_hook "$json" "$HOOK_ABSOLUTE_PATH"
}

# The Bash|Monitor matcher delivers Monitor payloads too, and a Monitor
# command reads files exactly as a Bash command does.
run_hook_monitor() {
  local command_line="$1"
  local json
  json=$(jq -n --arg command "$command_line" '{tool_name: "Monitor", tool_input: {command: $command}}')
  invoke_hook "$json" "$HOOK_ABSOLUTE_PATH"
}

# run_verdict_row <tool>|<allow|deny>|<input>: drive one case-table row and
# check its verdict, reporting the row on failure. <tool> is Read, Bash,
# Monitor, GrepPath or GrepGlob. The input is everything after the second `|`,
# so a command may carry pipes of its own.
run_verdict_row() {
  local row="$1" tool verdict input
  tool=${row%%|*}; row=${row#*|}; verdict=${row%%|*}; input=${row#*|}
  case "$tool" in
    Read) run_hook_read "$input" ;;
    Bash) run_hook_bash "$input" ;;
    Monitor) run_hook_monitor "$input" ;;
    GrepPath) run_hook_grep "$input" "" ;;
    GrepGlob) run_hook_grep "" "$input" ;;
    *) echo "unknown row tool: $tool"; return 1 ;;
  esac
  [ "$status" -eq 0 ] || { echo "case $tool $input: status=$status output=$output"; return 1; }
  if grep -qF -- '"permissionDecision": "deny"' <<<"$output"; then
    [ "$verdict" = deny ] || { echo "case $tool $input: denied, expected allow"; return 1; }
  else
    [ "$verdict" = allow ] || { echo "case $tool $input: allowed, expected deny"; return 1; }
  fi
}
