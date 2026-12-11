#!/usr/bin/env bats

# Tests for .claude/hooks/block-pattern-kill.sh: a kill chosen by name or
# pattern is denied, a kill of a named PID passes. The hook always exits 0 and
# carries a deny in its JSON, so every deny case doubles as a jq canary.

setup() {
  . "$BATS_TEST_DIRNAME/helpers/run-hook.sh"
  HOOKS_SOURCE_DIRECTORY=$(cd "$BATS_TEST_DIRNAME/../../../.claude/hooks" && pwd)
  HOOK_ABSOLUTE_PATH="$HOOKS_SOURCE_DIRECTORY/block-pattern-kill.sh"
  SETTINGS_ABSOLUTE_PATH="${HOOKS_SOURCE_DIRECTORY%/hooks}/settings.json"
}

run_hook() {
  local json
  json=$(jq -n --arg tool "${2:-Bash}" --arg command "$1" '{tool_name: $tool, tool_input: {command: $command}}')
  invoke_hook "$json" "$HOOK_ABSOLUTE_PATH"
}

# check_verdict LABEL deny|allow: a case-table row's verdict, with explicit
# returns, since the helper pair leans on errexit a `||` caller switches off.
check_verdict() {
  [ "$status" -eq 0 ] || { echo "case $1: status=$status output=$output"; return 1; }
  if grep -qF -- '"permissionDecision": "deny"' <<<"$output"; then
    [ "$2" = deny ] || { echo "case $1: denied, expected allow: $output"; return 1; }
  else
    [ "$2" = allow ] || { echo "case $1: allowed, expected deny: $output"; return 1; }
  fi
}

run_table() {
  local verdict=$1 row failed=0
  shift
  for row in "$@"; do
    run_hook "$row"
    check_verdict "$row" "$verdict" || failed=1
  done
  [ "$failed" -eq 0 ]
}

# bats test_tags=protected
@test "the incident's pkill -f is denied, and the deny names the rule" {
  run_hook 'pkill -f bats5.sh'
  assert_denied_by_json
  grep -qF -- '.claude/rules/no-pattern-kill.md' <<<"$output"
}

@test "pkill and killall are denied in command position" {
  run_table deny 'killall node' 'pkill -TERM -P 123' 'echo hi && pkill x' 'x=$(pkill foo)' 'FOO=1 pkill x'
}

@test "the command word is read with quote and backslash bytes and a leading directory dropped, and case ignored" {
  run_table deny 'p""kill -f x' 'p\kill x' '/usr/bin/pkill x' 'PKILL x' 'kil""lall node' 'Time pkill node' 'TIME killall node'
}

@test "xargs handing its input to a kill is denied" {
  run_table deny 'pgrep -f x | xargs kill' 'lsof -ti:5173 | xargs -r kill -9' 'pgrep x | xargs /usr/bin/pkill'
}

@test "kill with a command-substitution argument is denied" {
  run_table deny 'kill $(pgrep x)' 'kill -9 "$(lsof -ti:5173)"' 'kill `pgrep x`'
}

@test "kill of every process or the process group is denied in any signal spelling" {
  run_table deny 'kill -9 -1' 'kill -s KILL -1' 'kill -KILL -- -1' 'kill 0' 'kill -- -1' 'kill -n 9 0' 'kill -n 9 -1'
}

@test "xargs options are skipped and only the command xargs runs is judged" {
  run_table deny 'pgrep x | xargs -I{} kill {}' 'pgrep x | xargs -n 1 kill' 'pgrep x | xargs -P 4 -r pkill' 'pgrep x | xargs -rn 1 kill' 'pgrep x | xargs --max-args 1 kill' 'pgrep x | xargs --eof kill' 'pgrep x | xargs --max-lines kill'
  run_table allow 'git ls-files -z | xargs -0 grep -lw kill' 'find . | xargs -n 1 grep -n killall' 'xargs grep -l kill' 'xargs -I{} echo kill {}'
}

@test "a kill of a named PID and text that only mentions a kill pass" {
  run_table allow 'kill 12345' 'kill "$pid"' 'kill %1' 'kill -TERM -- -$pgid' 'kill -1 12345' 'kill -9 12345' 'kill -s 0 12345' 'kill $$' 'kill -TERM -- -$$' \
    'git commit -m "no pkill here"' 'grep -rn pkill .claude' 'echo skill' 'xargs echo *' 'ls'
}

@test "a heredoc body is data, and a command after its delimiter or after a << shift is still judged" {
  run_table allow $'cat > notes.txt <<EOF\nkillall is banned\nEOF' $'cat <<-\'EOF\'\n\tpkill x\n\tEOF'
  run_table allow $'cat <<END-OF\nkillall x\nEND-OF'
  run_table deny $'cat <<EOF\nnote\nEOF\npkill x' $'cat <<END-OF\nnote\nEND-OF\npkill x' $'echo $((a<<b))\npkill x'
}

# A hook past its timeout does not block. CPU time is the bound: the wall clock
# of a time-shared runner passes the timeout while the hook's own work does not.
# The wide wall-clock bound catches only a cost paid in forked children, which
# `ulimit -t` misses.
# bats test_tags=protected
@test "a pattern kill behind 100000 short command segments is denied within the hook timeout" {
  local payload_file="$BATS_TEST_TMPDIR/payload.json" started elapsed
  awk 'BEGIN { for (i = 0; i < 100000; i++) printf "ls;"; printf "pkill -f node" }' |
    jq -Rs '{tool_name: "Bash", tool_input: {command: .}}' >"$payload_file"

  started=$SECONDS
  run bash -c 'ulimit -t 45 && /bin/bash "$1" <"$2"' _ "$HOOK_ABSOLUTE_PATH" "$payload_file"
  elapsed=$((SECONDS - started))

  echo "status $status after ${elapsed}s: $output"
  [ "$status" -eq 0 ] || return 1
  grep -qF -- '"permissionDecision": "deny"' <<<"$output" || return 1
  [ "$elapsed" -lt 300 ] || return 1
}

# An escaped backslash then a newline is two commands, not a continuation.
# bats test_tags=protected
@test "a pattern kill after an escaped backslash at the end of a line is denied" {
  run_hook $'echo \\\\\npkill -f node'
  assert_denied_by_json
}

# bats test_tags=protected
@test "a pattern kill after 300 KB of backslashes and a continuation is denied within the hook timeout" {
  local payload_file="$BATS_TEST_TMPDIR/payload.json"
  awk 'BEGIN { printf "cat <<EOF\n"; for (i = 0; i < 40000; i++) printf "\\\"a\\\" \\d"; printf "\nEOF\npk\\\nill -f node" }' |
    jq -Rs '{tool_name: "Bash", tool_input: {command: .}}' >"$payload_file"
  [ "$(wc -c <"$payload_file")" -ge 307200 ] || return 1

  run bash -c 'ulimit -t 45 && /bin/bash "$1" <"$2"' _ "$HOOK_ABSOLUTE_PATH" "$payload_file"

  echo "status $status: $output"
  [ "$status" -eq 0 ] || return 1
  grep -qF -- '"permissionDecision": "deny"' <<<"$output" || return 1
}

# bats test_tags=protected
@test "a pattern kill after a line of 300 KB of parentheses is denied within the hook timeout" {
  local payload_file="$BATS_TEST_TMPDIR/payload.json"
  awk 'BEGIN { printf "echo kill "; for (i = 0; i < 153600; i++) printf "(("; printf "\npkill -f node" }' |
    jq -Rs '{tool_name: "Bash", tool_input: {command: .}}' >"$payload_file"
  [ "$(wc -c <"$payload_file")" -ge 307200 ] || return 1

  run bash -c 'ulimit -t 45 && /bin/bash "$1" <"$2"' _ "$HOOK_ABSOLUTE_PATH" "$payload_file"

  echo "status $status: $output"
  [ "$status" -eq 0 ] || return 1
  grep -qF -- '"permissionDecision": "deny"' <<<"$output" || return 1
}

@test "a Monitor command is judged as a Bash command" {
  run_hook 'pkill -f vitest' Monitor
  assert_denied_by_json
}

@test "settings.json registers the hook for both tools it binds" {
  hook_registered "$SETTINGS_ABSOLUTE_PATH" '.hooks.PreToolUse[] | select(.matcher == "Bash|Monitor")' block-pattern-kill.sh
}

@test "block-pattern-kill.sh is executable" {
  [ -x "$HOOK_ABSOLUTE_PATH" ]
}
