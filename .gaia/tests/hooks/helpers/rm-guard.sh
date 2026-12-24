#!/usr/bin/env bash
# Shared by the suites that drive .claude/hooks/block-rm-rf.sh: the paths the
# cases need, delivery of one command to the hook, and one case-table row.
#
# `status` and `output` are set by bats' own `run`, and the suites read the
# variables rm_guard_setup assigns.
# shellcheck disable=SC2034,SC2154

# Call it from setup().
rm_guard_setup() {
  # shellcheck source=run-hook.sh
  . "$BATS_TEST_DIRNAME/helpers/run-hook.sh"
  HOOKS_SOURCE_DIRECTORY=$(cd "$BATS_TEST_DIRNAME/../../../.claude/hooks" && pwd)
  HOOK_ABSOLUTE_PATH="$HOOKS_SOURCE_DIRECTORY/block-rm-rf.sh"
  SETTINGS_ABSOLUTE_PATH="${HOOKS_SOURCE_DIRECTORY%/hooks}/settings.json"
  # The session-scratchpad root follows CLAUDE_CODE_TMPDIR, and a session running
  # this suite may export one, so every case starts from the /tmp default and a case
  # that needs another root exports it itself.
  unset CLAUDE_CODE_TMPDIR
  CURRENT_USER_ID=$(id -u)
  SESSION_SCRATCHPAD="/private/tmp/claude-$CURRENT_USER_ID/-Users-you-projects-my-app/0b7c9e2a-1111-2222-3333-444455556666/scratchpad"
}

# Every payload here is about quoting, so the command text must reach the hook
# byte-for-byte: delivery goes through `invoke_hook` (helpers/run-hook.sh)
# rather than any local variant. Payloads are written in single quotes so
# `$HOME` stays the literal 5-character string the guard must match, never this
# machine's home.
run_hook_bash() {
  local command="$1"
  local json
  json=$(jq -n --arg command "$command" '{tool_name: "Bash", tool_input: {command: $command}}')
  invoke_hook "$json" "$HOOK_ABSOLUTE_PATH"
}

# expect_rm_verdict <case label> <deny|allow> <command> [needle ...] [--absent needle ...]
# One case-table row: runs the hook on <command>, then checks its verdict and
# that each needle is in the output (or, after --absent, is not). A needle pins
# the deny to its *stated* reason: without one, a target denied by the wrong
# case arm (say, `$HOME` caught by the absolute-path arm) still reads as a pass.
# Rows run as `expect_rm_verdict ... || failed=1`, and a `||` caller switches off
# errexit inside the function, so every check returns 1 explicitly and names
# its case.
expect_rm_verdict() {
  local label=$1 verdict=$2
  run_hook_bash "$3"
  shift 3
  check_rm_verdict "$label" "$verdict" "$@"
}

# check_rm_verdict <case label> <deny|allow> [needle ...] [--absent needle ...]
# Judges the last `run`: exit 0, the expected verdict, then the needles.
check_rm_verdict() {
  local label=$1 verdict=$2 needle mode=present
  shift 2
  if [ "$status" -ne 0 ]; then
    echo "case '$label': status $status, output: $output"
    return 1
  fi
  if grep -qF -- '"permissionDecision": "deny"' <<<"$output"; then
    [ "$verdict" = deny ] || { echo "case '$label': expected allow, got deny: $output"; return 1; }
  else
    [ "$verdict" = allow ] || { echo "case '$label': expected deny, got allow: $output"; return 1; }
  fi
  for needle in "$@"; do
    if [ "$needle" = --absent ]; then
      mode=absent
      continue
    fi
    if [ "$mode" = present ]; then
      grep -qF -- "$needle" <<<"$output" || { echo "case '$label': missing '$needle' in: $output"; return 1; }
    else
      grep -qF -- "$needle" <<<"$output" && { echo "case '$label': unexpected '$needle' in: $output"; return 1; }
    fi
  done
  return 0
}
