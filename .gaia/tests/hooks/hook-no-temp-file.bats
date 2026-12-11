#!/usr/bin/env bats

# A call a guard denies stays denied when the shell cannot give the guard its
# input: no here-string temp file, no working grep, sed or tr, no process
# substitution, or no spare file descriptor, and stays refused when jq cannot
# print the deny.
#
# bash 3.2 writes every here-string to a temp file; bash 5.1 and later do so
# below BASH_COMPAT=51, or for a value larger than a pipe holds. `ulimit -f 0`
# with XFSZ ignored makes every file write fail while pipes keep working. The
# limit is armed from BASH_ENV at a command past the hook's payload read: a limit
# in force from the start can refuse at an earlier read, which proves nothing
# about the lines that judge the call.
#
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

setup() {
  SOURCE_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  HOOKS="$SOURCE_ROOT/.claude/hooks"
  PAYLOAD_FILE="$BATS_TEST_TMPDIR/payload.json"
  ARMED="$BATS_TEST_TMPDIR/armed"
  ARM="$BATS_TEST_TMPDIR/arm.sh"
  # shellcheck disable=SC2016 # literal source text for the armed shell
  printf '%s\n' 'set -T' \
    'trap '\''case $BASH_COMMAND in $ARM_PATTERN) : >"$ARMED"; trap "" XFSZ; ulimit -f 0 ;; esac'\'' DEBUG' >"$ARM"
}

# The last assignment of the payload read, so every line after the read is armed.
AFTER_READ='GAIA_HOOK_COMMAND=*command*'

# is_denied: the last `run` blocked the call with a deny decision.
is_denied() {
  [ "$status" -eq 0 ] || return 1
  grep -qE '"permissionDecision"[[:space:]]*:[[:space:]]*"deny"' <<<"$output"
}

# write_payload <tool> <tool_input field> <value>: the call of a `pr-reviewer`
# sub-agent, or of the main thread when PAYLOAD_AGENT is set to ''.
write_payload() {
  printf '%s' "$3" | jq -Rs --arg tool "$1" --arg field "$2" --arg directory "${PAYLOAD_DIRECTORY:-$SOURCE_ROOT}" \
    --arg agent "${PAYLOAD_AGENT-pr-reviewer}" '{
    tool_name: $tool,
    hook_event_name: "PreToolUse",
    session_id: "no-temp-file-test",
    cwd: $directory,
    tool_input: {($field): .}
  } + (if $agent == "" then {} else {agent_id: "no-temp-file-agent", agent_type: $agent} end)' >"$PAYLOAD_FILE"
}

# run_hook <interpreter> <hook path>: the hook on the written payload.
run_hook() {
  run bash -c 'cd "$3" && "$0" "$1" <"$2"' "$1" "$2" "$PAYLOAD_FILE" "${PAYLOAD_DIRECTORY:-$SOURCE_ROOT}"
}

# run_armed <interpreter> <hook path> <arm pattern>: the same, with every file
# write failing from the first command that matches the pattern.
run_armed() {
  rm -f "$ARMED"
  run env BASH_COMPAT=50 BASH_ENV="$ARM" ARMED="$ARMED" ARM_PATTERN="$3" \
    bash -c 'cd "$3" && "$0" "$1" <"$2"' "$1" "$2" "$PAYLOAD_FILE" "${PAYLOAD_DIRECTORY:-$SOURCE_ROOT}"
}

# assert_armed_bites <interpreter>: a here-string fails once the limit is armed.
assert_armed_bites() {
  rm -f "$ARMED"
  run env BASH_COMPAT=50 BASH_ENV="$ARM" ARMED="$ARMED" ARM_PATTERN='true' \
    "$1" -c 'true; cat <<<proof >/dev/null' 2>/dev/null
  [ "$status" -ne 0 ] || return 1
  [ -f "$ARMED" ]
}

# bats test_tags=protected
@test "a denied call stays denied when bash cannot create a here-string temp file" {
  local padding interpreter row arm hook tool field value rows failures=''
  printf -v padding '%070000d' 0

  # <arm>|<hook>|<tool>|<tool_input field>|<denied value>; an empty arm is
  # AFTER_READ, PAD becomes the large value and \n a newline. Each value is one
  # that only the line under test can deny.
  rows=(
    'check_text*|block-pr-reviewer-audit-read|Read|file_path|.gaia/local/audit/PAD'
    'check_text*|block-pr-reviewer-audit-read|Bash|command|cat .gaia/local/audit/x PAD'
    'check_text*|block-pr-reviewer-audit-read|Bash|command|cat .gaia/local/./runs/x PAD'
    'check_text*|block-pr-reviewer-audit-read|Bash|command|grep -r PAD .gaia'
    '|block-rm-rf|Bash|command|rm -rf / PAD'
    '|block-rm-rf|Bash|command|rm -rf --no-preserve-root dist PAD'
    '|block-no-verify|Bash|command|git commit --no-verify -m PAD'
    '|block-no-verify|Bash|command|git commit -m "a;b" --no-verify PAD'
    '|block-no-verify|Bash|command|git commit -m "a;b" -c core.hooksPath=/dev/null PAD'
    '|block-pattern-kill|Bash|command|pkill -f node PAD'
    '|block-pattern-kill|Bash|command|echo node | xargs pkill PAD'
    '|block-pattern-kill|Bash|command|kill -9 -1 PAD'
    '|block-sensitive-read|Read|file_path|/repo/PAD/.env'
    '|block-sensitive-read|Bash|command|cat .env PAD'
    '|block-sensitive-read|Bash|command|x=$(< .env); : PAD'
    '|block-sensitive-read|Bash|command|printenv\n: PAD'
  )

  for interpreter in bash /bin/bash; do
    assert_armed_bites "$interpreter" || return 1

    for row in "${rows[@]}"; do
      IFS='|' read -r arm hook tool field value <<<"$row"
      value=${value//PAD/$padding}
      value=${value//'\n'/$'\n'}
      write_payload "$tool" "$field" "$value"

      # The row proves nothing unless the call is denied with temp files working.
      run_hook "$interpreter" "$HOOKS/$hook.sh"
      is_denied || failures="$failures"$'\n'"$interpreter, temp files working, status $status: $row"

      run_armed "$interpreter" "$HOOKS/$hook.sh" "${arm:-$AFTER_READ}"
      [ -f "$ARMED" ] || failures="$failures"$'\n'"$interpreter, limit never armed: $row"
      is_denied || failures="$failures"$'\n'"$interpreter, no temp file, status $status: $row"
    done
  done

  echo "calls not refused:$failures"
  [ -z "$failures" ] || return 1
}

# The guard runs the commitlint of the repository it sits in, so it is copied
# into a fixture whose commitlint is a stub reporting a failed title.
# bats test_tags=protected
@test "a failing PR title stays refused when bash cannot create a here-string temp file" {
  local interpreter repository="$BATS_TEST_TMPDIR/title-repository"
  mkdir -p "$repository/.claude/hooks/lib" "$repository/.gaia/scripts" "$repository/node_modules/.bin"
  cp "$HOOKS/block-invalid-pr-title.sh" "$repository/.claude/hooks/"
  cp "$HOOKS"/lib/*.sh "$repository/.claude/hooks/lib/"
  cp "$SOURCE_ROOT/.gaia/scripts/main-root-lib.sh" "$SOURCE_ROOT/.gaia/scripts/branch-name-lib.sh" \
    "$repository/.gaia/scripts/"
  printf '%s\n' '#!/bin/sh' 'echo "found 1 problems, 0 warnings"' 'exit 1' >"$repository/node_modules/.bin/commitlint"
  chmod +x "$repository/node_modules/.bin/commitlint"
  git -C "$repository" init --quiet --initial-branch=main
  PAYLOAD_DIRECTORY=$repository
  # BASH_COMPAT=50 under the armed limit fails a here-string of any size, so
  # the title stays short: the hook's word scanner is slow on a long one.
  write_payload Bash command 'gh pr create --title "nonsense"'

  for interpreter in bash /bin/bash; do
    assert_armed_bites "$interpreter" || return 1
    run_armed "$interpreter" "$repository/.claude/hooks/block-invalid-pr-title.sh" "$AFTER_READ"
    [ -f "$ARMED" ] || return 1
    [ "$status" -eq 2 ] || return 1
    grep -qF 'BLOCKED: this PR title fails' <<<"$output" || return 1
  done
}

# The guard judges "this repository" from its own location, so it is copied into
# a fixture holding one stash entry made on another branch under one of its own.
# bats test_tags=protected
@test "a stash verb over another branch's entry stays denied when bash cannot create a here-string temp file" {
  local repository="$BATS_TEST_TMPDIR/repository" interpreter command
  mkdir -p "$repository/.claude/hooks/lib" "$repository/.gaia/scripts"
  cp "$HOOKS/block-main-destructive-git.sh" "$repository/.claude/hooks/"
  cp "$HOOKS"/lib/*.sh "$repository/.claude/hooks/lib/"
  cp "$SOURCE_ROOT/.gaia/scripts/main-root-lib.sh" "$SOURCE_ROOT/.gaia/scripts/branch-name-lib.sh" \
    "$repository/.gaia/scripts/"
  git -C "$repository" init --quiet --initial-branch=main
  git -C "$repository" config user.email test@example.com
  git -C "$repository" config user.name Test
  git -C "$repository" config commit.gpgsign false
  printf 'one\n' >"$repository/file"
  git -C "$repository" add file
  git -C "$repository" commit --quiet -m init
  git -C "$repository" checkout --quiet -b other
  printf 'two\n' >"$repository/file"
  git -C "$repository" stash push --quiet
  git -C "$repository" checkout --quiet -b feature
  printf 'three\n' >"$repository/file"
  git -C "$repository" stash push --quiet

  # The main thread's call: a sub-agent's stash is denied whatever the stack holds.
  PAYLOAD_DIRECTORY=$repository PAYLOAD_AGENT=''
  for command in 'git stash clear' 'git stash push && git stash pop'; do
    write_payload Bash command "$command"
    for interpreter in bash /bin/bash; do
      run_hook "$interpreter" "$repository/.claude/hooks/block-main-destructive-git.sh"
      is_denied || { echo "$interpreter, temp files working: $command: $output"; return 1; }
      grep -qF 'one stash stack' <<<"$output" || return 1
      run_armed "$interpreter" "$repository/.claude/hooks/block-main-destructive-git.sh" "$AFTER_READ"
      [ -f "$ARMED" ] || return 1
      is_denied || { echo "$interpreter, no temp file: $command: status $status $output"; return 1; }
      grep -qF 'one stash stack' <<<"$output" || return 1
    done
  done
}

# bats test_tags=protected
@test "a denied call stays denied when grep and sed fail" {
  local stub_directory="$BATS_TEST_TMPDIR/stub" row hook value failures=''
  mkdir -p "$stub_directory"
  printf '%s\n' '#!/bin/sh' 'exit 2' >"$stub_directory/grep"
  printf '%s\n' '#!/bin/sh' 'exit 1' >"$stub_directory/sed"
  chmod +x "$stub_directory/grep" "$stub_directory/sed"

  # <hook>|<denied command>
  for row in \
    'block-rm-rf|rm -rf /' \
    'block-rm-rf|rm -rf --no-preserve-root dist' \
    'block-no-verify|git commit --no-verify -m x' \
    'block-no-verify|git commit -m "a;b" -c core.hooksPath=/dev/null' \
    'block-pattern-kill|pkill -f node' \
    'block-sensitive-read|x=$(< .env)' \
    'block-sensitive-read|FOO=1 cat .env'; do
    IFS='|' read -r hook value <<<"$row"
    write_payload Bash command "$value"
    run env PATH="$stub_directory:$PATH" bash -c '"$0" "$1" <"$2"' bash "$HOOKS/$hook.sh" "$PAYLOAD_FILE"
    is_denied || failures="$failures"$'\n'"status $status: $row"
  done

  echo "calls not refused:$failures"
  [ -z "$failures" ] || return 1
}

# A `tr` that fails reads as an empty word list or key class.
#
# A descriptor limit is what stops bash creating a process substitution. It is
# armed inside the running hook, because a limit in force from the start refuses
# at an earlier step. Descriptors bats holds open are closed so the limit counts
# only the hook's own. Only the `bash` on PATH runs this half: bash 3.2 loses
# ordinary redirections at these limits before it loses a process substitution,
# which is a different failure.
# bats test_tags=protected
@test "a denied call stays denied when tr fails or bash cannot create a process substitution" {
  local stub_directory="$BATS_TEST_TMPDIR/stub" row hook value failures=''
  local arm limit isolated=0 probe="$BATS_TEST_TMPDIR/probe.sh"
  mkdir -p "$stub_directory"
  printf '%s\n' '#!/bin/sh' 'exit 1' >"$stub_directory/tr"
  chmod +x "$stub_directory/tr"

  # The main thread's call, so no sub-agent rule answers first.
  PAYLOAD_AGENT=''
  # <hook>|<denied command>
  for row in \
    "block-no-verify|git -c 'core.hooksPath=/dev/null' commit -m x" \
    'block-no-verify|git -c "core.hooksPath=/dev/null" commit -m x' \
    'block-no-verify|git --config-env=core.hooksPath=HOOKS commit -m x' \
    'block-no-verify|git --config-env core.hooksPath=HOOKS commit -m x' \
    'block-main-destructive-git|git push origin main' \
    'block-main-destructive-git|git push --force origin main' \
    'block-main-destructive-git|git reset --hard HEAD~1' \
    'block-main-destructive-git|git config core.hooksPath /dev/null' \
    "block-main-destructive-git|git config alias.x '!sh'" \
    'block-main-destructive-git|git config --rename-section foo Alias' \
    'block-main-destructive-git|git config set core.HooksPath /tmp/none' \
    'block-main-destructive-git|git config core.hooksPath ""' \
    'block-main-destructive-git|git config --unset core.hooksPath' \
    'block-main-destructive-git|git config --remove-section Core' \
    "block-main-destructive-git|git config --global Core.SshCommand 'ssh -i key'" \
    'block-main-destructive-git|git config set core.editor vim' \
    'block-main-destructive-git|git config include.path /tmp/config' \
    "block-main-destructive-git|git -c 'core.pager=sh' log"; do
    IFS='|' read -r hook value <<<"$row"
    write_payload Bash command "$value"
    run env PATH="$stub_directory:$PATH" bash -c '"$0" "$1" <"$2"' bash "$HOOKS/$hook.sh" "$PAYLOAD_FILE"
    is_denied || failures="$failures"$'\n'"status $status: $row"
  done

  # At least one limit must break a process substitution while a command
  # substitution still works, or the rows below prove nothing about it.
  # shellcheck disable=SC2016 # literal source text for the probed shell
  printf '%s\n' 'ulimit -n "$1"' 'word=$(echo ok); [ "$word" = ok ] || exit 3' \
    'word=; read -r word < <(echo ok); [ "$word" = ok ] || exit 4' >"$probe"
  for limit in 4 5 6; do
    run bash -c 'bash "$0" "$1" </dev/null 3>&- 4>&- 5>&- 6>&- 7>&- 8>&- 9>&-' "$probe" "$limit"
    [ "$status" -ne 4 ] || isolated=1
  done
  if [ "$isolated" -ne 1 ]; then
    [ -z "$failures" ] || { echo "calls not refused:$failures"; return 1; }
    # shellcheck disable=SC2016 # literal source text for the probed shell
    [ "$(bash -c 'echo "${BASH_VERSINFO[0]}"')" -ge 4 ] ||
      skip 'bash 3.2 on PATH: no limit breaks only the process substitution'
    echo 'no limit breaks only the process substitution'
    return 1
  fi

  # shellcheck disable=SC2016 # literal source text for the armed shell
  printf '%s\n' 'set -T' \
    'trap '\''case $BASH_COMMAND in $ARM_PATTERN) : >"$ARMED"; ulimit -n "$LIMIT" ;; esac'\'' DEBUG' >"$ARM"

  # The second arm point is the last step before the guard walks the command.
  for arm in "$AFTER_READ" 'walk_reset=*'; do
    for value in 'git push origin main' 'git push --force origin main' 'git reset --hard HEAD~1'; do
      write_payload Bash command "$value"
      for limit in 4 5 6; do
        rm -f "$ARMED"
        run env BASH_ENV="$ARM" ARMED="$ARMED" ARM_PATTERN="$arm" LIMIT="$limit" \
          bash -c 'cd "$2" && bash "$0" <"$1" 3>&- 4>&- 5>&- 6>&- 7>&- 8>&- 9>&-' \
          "$HOOKS/block-main-destructive-git.sh" "$PAYLOAD_FILE" "$SOURCE_ROOT"
        [ -f "$ARMED" ] || failures="$failures"$'\n'"limit never armed at $arm: $value"
        # Exit 2 blocks a PreToolUse call too.
        is_denied || [ "$status" -eq 2 ] ||
          failures="$failures"$'\n'"limit $limit armed at $arm, status $status: $value"
      done
    done
  done

  echo "calls not refused:$failures"
  [ -z "$failures" ] || return 1
}

# bats test_tags=protected
@test "a denied call is still refused when jq cannot print the decision" {
  local stub_directory="$BATS_TEST_TMPDIR/stub" row hook value failures=''
  . "$BATS_TEST_DIRNAME/helpers/failing-deny-jq.sh"
  write_failing_deny_jq "$stub_directory"

  local tool field agent
  # <hook>|<tool>|<tool_input field>|<sub-agent, empty for the main thread>|<denied value>
  for row in \
    'block-rm-rf|Bash|command||rm -rf /' \
    'block-no-verify|Bash|command||git commit --no-verify -m x' \
    'block-pattern-kill|Bash|command||pkill -f node' \
    'block-main-destructive-git|Bash|command||git push origin main' \
    'block-fork-pr-checkout|Bash|command||gh pr checkout' \
    'block-secrets-write|Write|file_path||/repo/.env' \
    'block-secrets-write|Write|content||AKIA''IOSFODNN7EXAMPLE' \
    'block-git-internals-write|Write|file_path||/repo/.git/config' \
    'block-manifest-write|Write|file_path||/repo/.gaia/manifest.json' \
    'block-sensitive-read|Read|file_path||/repo/.env' \
    'block-pr-reviewer-audit-read|Read|file_path|pr-reviewer|.gaia/local/audit/x' \
    'block-scheduled-audit-line|ScheduleWakeup|prompt||audit-accept 12 1: by design' \
    'block-audit-loop-write|Bash|command||touch .gaia/local/protected/x'; do
    IFS='|' read -r hook tool field agent value <<<"$row"
    PAYLOAD_AGENT=$agent
    write_payload "$tool" "$field" "$value"
    # Control: with a working jq the row reaches the hook's deny.
    run bash -c '"$0" "$1" <"$2"' bash "$HOOKS/$hook.sh" "$PAYLOAD_FILE"
    is_denied || failures="$failures"$'\n'"not denied with a working jq, status $status output $output: $row"
    run env PATH="$stub_directory:$PATH" bash -c '"$0" "$1" <"$2"' bash "$HOOKS/$hook.sh" "$PAYLOAD_FILE"
    [ "$status" -eq 2 ] && grep -qF 'BLOCKED' <<<"$output" ||
      failures="$failures"$'\n'"status $status output $output: $row"
  done

  echo "calls not refused:$failures"
  [ -z "$failures" ] || return 1
}

# A command substitution is collapsed before the split, so a failed collapse
# would leave the flag behind `$(…)` in a segment of its own.
# bats test_tags=protected
@test "a command with a substitution is refused when the collapse cannot run" {
  local stub_directory="$BATS_TEST_TMPDIR/stub" row hook value failures=''
  mkdir -p "$stub_directory"
  printf '%s\n' '#!/bin/sh' 'exit 1' >"$stub_directory/sed"
  chmod +x "$stub_directory/sed"

  # The main thread's call, so no sub-agent rule answers first.
  PAYLOAD_AGENT=''
  # <hook>|<denied command>
  for row in \
    'block-no-verify|git commit -m "$(date)" -n' \
    'block-main-destructive-git|git reset --hard "$(date)"'; do
    IFS='|' read -r hook value <<<"$row"
    write_payload Bash command "$value"
    run env PATH="$stub_directory:$PATH" bash -c '"$0" "$1" <"$2"' bash "$HOOKS/$hook.sh" "$PAYLOAD_FILE"
    [ "$status" -eq 2 ] && grep -qF 'BLOCKED' <<<"$output" ||
      failures="$failures"$'\n'"status $status output $output: $row"
  done

  echo "calls not refused:$failures"
  [ -z "$failures" ] || return 1
}

# bats test_tags=protected
@test "a denied call stays denied past the file descriptor limit" {
  local row hook leading last failures='' value index

  # <hook>|<segment repeated 400 times>|<denied tail>
  for row in \
    'block-main-destructive-git|git status; |git push origin main' \
    'block-pr-reviewer-audit-read|cat a/b; |cat .gaia/local/./runs/x' \
    'block-rm-rf|rm -rf dist; |rm -rf /' \
    'block-no-verify|git commit -m x; |git commit --no-verify' \
    'block-pattern-kill|echo kill; |pkill -f node' \
    'block-sensitive-read|cat a; |cat .env'; do
    IFS='|' read -r hook leading last <<<"$row"
    value=''
    for ((index = 0; index < 400; index++)); do value+=$leading; done
    write_payload Bash command "$value$last"
    run bash -c 'ulimit -n 256; /bin/bash "$0" <"$1"' "$HOOKS/$hook.sh" "$PAYLOAD_FILE"
    is_denied || failures="$failures"$'\n'"status $status: $hook"
  done

  echo "calls not refused:$failures"
  [ -z "$failures" ] || return 1
}
