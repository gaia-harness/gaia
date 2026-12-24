#!/usr/bin/env bats

# Tests for .claude/hooks/block-pattern-kill.sh: a kill chosen by name or
# pattern is denied, a kill of a named PID passes. A deny exits 0 and is carried
# in the JSON, so every deny case doubles as a jq canary; a library that does not
# load exits 2.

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
  run_table deny 'p""kill -f x' 'p\kill x' '/usr/bin/pkill x' 'PKILL x' 'kil""lall node'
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

@test "block-pattern-kill.sh and block-rm-rf.sh refuse the call when safe-read.sh is missing or cut short" {
  local hooks_copy="$BATS_TEST_TMPDIR/hooks" hook state shell
  cp -R "$HOOKS_SOURCE_DIRECTORY" "$hooks_copy"
  for state in cut-short missing; do
    if [ "$state" = cut-short ]; then
      # A conflict marker above this function leaves the earlier ones defined.
      awk '/^gaia_safe_splice_continuations\(\)/ { print "<<<<<<< HEAD" } { print }' \
        "$HOOKS_SOURCE_DIRECTORY/lib/safe-read.sh" >"$hooks_copy/lib/safe-read.sh"
    else
      rm "$hooks_copy/lib/safe-read.sh"
    fi
    printf '%s' '{"tool_name":"Bash","tool_input":{"command":"ls"}}' >"$BATS_TEST_TMPDIR/payload"
    for hook in block-pattern-kill.sh block-rm-rf.sh; do
      for shell in /bin/bash "$(command -v bash)"; do
        echo "case: $state $hook $shell"
        run "$shell" "$hooks_copy/$hook" <"$BATS_TEST_TMPDIR/payload"
        [ "$status" -eq 2 ] || return 1
        [[ "$output" == *'cannot load lib/safe-read.sh'* ]] || return 1
      done
    done
  done
}

@test "block-pattern-kill.sh and block-rm-rf.sh refuse the call when the command cannot be split" {
  local hooks_copy="$BATS_TEST_TMPDIR/hooks" hook shell
  cp -R "$HOOKS_SOURCE_DIRECTORY" "$hooks_copy"
  printf '\ngaia_safe_strip_quotes_and_backslashes() { return 1; }\n' >>"$hooks_copy/lib/safe-read.sh"
  printf '%s' '{"tool_name":"Bash","tool_input":{"command":"kill 123; rm -rf dist"}}' >"$BATS_TEST_TMPDIR/payload"
  for hook in block-pattern-kill.sh block-rm-rf.sh; do
    for shell in /bin/bash "$(command -v bash)"; do
      echo "case: $hook $shell"
      run "$shell" "$hooks_copy/$hook" <"$BATS_TEST_TMPDIR/payload"
      [ "$status" -eq 2 ] || return 1
      [[ "$output" == *"BLOCKED: $hook cannot split this command"* ]] || return 1
    done
  done
}

# The command-word reading forks sed for each segment it walks, so counting sed
# runs shows which segments were walked, whatever the machine's load.
@test "a segment that only holds skill is not walked" {
  local shim_directory="$BATS_TEST_TMPDIR/shim" real_sed
  real_sed=$(command -v sed)
  mkdir -p "$shim_directory"
  printf '#!/bin/sh\necho sed >>"%s/calls.log"\nexec "%s" "$@"\n' "$BATS_TEST_TMPDIR" "$real_sed" >"$shim_directory/sed"
  chmod +x "$shim_directory/sed"

  PATH="$shim_directory:$PATH" run_hook 'echo skill; ls .claude/skills | grep SKILL.md'
  check_verdict 'skill only' allow || return 1
  [ ! -e "$BATS_TEST_TMPDIR/calls.log" ] || return 1

  PATH="$shim_directory:$PATH" run_hook 'echo skill; kill 123'
  check_verdict 'skill beside a kill' allow || return 1
  [ "$(wc -l <"$BATS_TEST_TMPDIR/calls.log")" -eq 1 ]
}

# bash 3.2 in a UTF-8 locale is the slow case, so the guards run under /bin/bash
# with that locale set. The limit is many times what either guard takes, and far
# below what a pattern substitution over the command takes at this size.
@test "a long quoted command is read in seconds under /bin/bash" {
  [ -x /bin/bash ] && /bin/bash -c '[ "${BASH_VERSINFO[0]}" -eq 3 ]' || skip "no bash 3.2 at /bin/bash"
  local prose='' word='' case_number=0 hook command started
  while [ "${#prose}" -lt 6000 ]; do prose="${prose}say \"a\" é and more words here"$'\n'; done
  while [ "${#word}" -lt 6000 ]; do word="$word{\"a\":\"b\"},"; done
  for command in "git commit -m '$prose'" "kill 123 $word" "rm -rf dist $word"; do
    case_number=$((case_number + 1))
    jq -n --arg command "$command" --arg cwd "$HOOKS_SOURCE_DIRECTORY" \
      '{tool_name: "Bash", cwd: $cwd, tool_input: {command: $command}}' >"$BATS_TEST_TMPDIR/payload"
    for hook in block-pattern-kill.sh block-rm-rf.sh; do
      started=$SECONDS
      run env LC_ALL=en_US.UTF-8 /bin/bash "$HOOKS_SOURCE_DIRECTORY/$hook" <"$BATS_TEST_TMPDIR/payload"
      echo "case: $case_number $hook seconds: $((SECONDS - started))"
      [ "$status" -eq 0 ] || return 1
      [ "$((SECONDS - started))" -lt 5 ] || return 1
    done
  done
}
