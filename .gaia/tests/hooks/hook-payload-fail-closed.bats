#!/usr/bin/env bats

# Tests that each blocking hook refuses a non-empty payload the shared reader
# (.claude/hooks/lib/hook-payload.sh) cannot read, and that an advisory hook
# still exits 0 on one.
#
# Unless a case says otherwise, its payload is valid JSON whose field carries an
# escaped NUL, which bash cannot hold, so the reader returns 1 while any jq
# read a hook runs before it still parses. The command or file path names what
# the hook guards, so the hook's prefilters arm it. Each refusal run through
# run_hook_with_and_without_cat also runs with a `cat` that fails first on PATH:
# a hook that captures its payload through `$(cat)` exits non-blocking under
# errexit or reads nothing when `cat` cannot run, and both allow the call.
#
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

setup() {
  HOOKS="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)/.claude/hooks"
  FAILING_CAT_DIRECTORY="$BATS_TEST_TMPDIR/failing-cat"
  mkdir -p "$FAILING_CAT_DIRECTORY"
  printf '#!/bin/sh\nexit 1\n' >"$FAILING_CAT_DIRECTORY/cat"
  chmod +x "$FAILING_CAT_DIRECTORY/cat"
}

# run_hook_with_and_without_cat <hook path> <payload> <expected status> <expected text>:
# the verdict must hold with a working `cat` and with a failing one.
run_hook_with_and_without_cat() {
  local search_path
  PATH="$FAILING_CAT_DIRECTORY:$PATH" run cat /dev/null
  [ "$status" -eq 1 ] || { echo "failing cat not in effect, status $status"; return 1; }
  for search_path in "$PATH" "$FAILING_CAT_DIRECTORY:$PATH"; do
    run env PATH="$search_path" bash -c 'printf "%s" "$1" | bash "$2"' _ "$2" "$1"
    echo "PATH ${search_path%%:*}: status $status, output $output"
    [ "$status" -eq "$3" ] || return 1
    [[ "$output" == *"$4"* ]] || return 1
  done
}

# unreadable_payload <tool> <command or file path>: a payload whose
# tool_input.command and tool_input.file_path end in a NUL.
unreadable_payload() {
  jq -nc --arg tool "$1" --arg value "$2" '{
    tool_name: $tool,
    hook_event_name: "PreToolUse",
    session_id: "fail-closed-test",
    agent_id: "fail-closed-agent",
    agent_type: "pr-reviewer",
    tool_input: {command: ($value + "\u0000"), file_path: ($value + "\u0000")}
  }'
}

# assert_refuses_unreadable <hook> <tool> <command or file path>
assert_refuses_unreadable() {
  local payload
  payload=$(unreadable_payload "$2" "$3")
  run_hook_with_and_without_cat "$HOOKS/$1" "$payload" 2 "BLOCKED: $1 cannot read this call's hook payload"
}

# bats test_tags=protected
@test "block-fork-pr-checkout.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-fork-pr-checkout.sh Bash 'gh pr checkout 1'
}

# bats test_tags=protected
@test "block-handrolled-pr-poll.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-handrolled-pr-poll.sh Bash 'until gh pr view 1 --json state; do sleep 30; done'
}

# bats test_tags=protected
@test "block-invalid-pr-title.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-invalid-pr-title.sh Bash 'gh pr create --title x'
}

# bats test_tags=protected
@test "block-machine-local-ref-gh-text.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-machine-local-ref-gh-text.sh Bash 'gh pr create --body x'
}

# bats test_tags=protected
@test "block-main-destructive-git.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-main-destructive-git.sh Bash 'git reset --hard'
}

# bats test_tags=protected
@test "block-no-verify.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-no-verify.sh Bash 'git commit --no-verify'
}

# bats test_tags=protected
@test "block-pattern-kill.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-pattern-kill.sh Bash 'pkill -f node'
}

# bats test_tags=protected
@test "block-pr-create-without-draft.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-pr-create-without-draft.sh Bash 'gh pr create'
}

# bats test_tags=protected
@test "block-pr-reviewer-audit-read.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-pr-reviewer-audit-read.sh Read '.gaia/local/audit/x'
  local hook=block-pr-reviewer-audit-read.sh

  # Names the reviewer, but the JSON is truncated.
  run bash -c 'printf "%s" "$1" | bash "$2"' _ \
    '{"tool_name":"Read","agent_id":"a1","agent_type":"pr-reviewer","tool_input":{"file_path":"README.md' \
    "$HOOKS/$hook"
  [ "$status" -eq 2 ] || return 1
  [[ "$output" == *"BLOCKED: $hook cannot read"* ]] || return 1

  # A jq that fails only the one read whose filter contains $FAIL_READ. Each
  # payload is allowed with a working jq, so the refusal comes from that read.
  local stub_directory="$BATS_TEST_TMPDIR/stub" real_jq row payload
  real_jq=$(command -v jq)
  mkdir -p "$stub_directory"
  printf '%s\n' '#!/usr/bin/env bash' \
    'for argument in "$@"; do' \
    '  case "$argument" in *"$FAIL_READ"*) exit 5 ;; esac' \
    'done' \
    "exec \"$real_jq\" \"\$@\"" >"$stub_directory/jq"
  chmod +x "$stub_directory/jq"

  # <failing read>|<tool>|<tool_input>
  for row in 'agent_type|Read|{"file_path":"README.md"}' \
    'pattern|Glob|{"pattern":"src/**/*.ts"}'; do
    payload=$(jq -nc --arg tool "$(cut -d'|' -f2 <<<"$row")" --argjson input "${row##*|}" \
      '{tool_name: $tool, agent_id: "a1", agent_type: "pr-reviewer", tool_input: $input}')

    run bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOKS/$hook"
    [ "$status" -eq 0 ] || return 1
    [ -z "$output" ] || return 1

    run env PATH="$stub_directory:$PATH" FAIL_READ="${row%%|*}" \
      bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOKS/$hook"
    echo "failing read ${row%%|*}: status $status, output $output"
    [ "$status" -eq 2 ] || return 1
    [[ "$output" == *"BLOCKED: $hook cannot read"* ]] || return 1
  done
}

# bats test_tags=protected
@test "block-rm-rf.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-rm-rf.sh Bash 'rm -rf /'
}

# bats test_tags=protected
@test "block-sensitive-read.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-sensitive-read.sh Read '.env'
}

# bats test_tags=protected
@test "pr-merge-audit-check.sh refuses a payload it cannot read" {
  assert_refuses_unreadable pr-merge-audit-check.sh Bash 'gh pr merge 1'
}

# bats test_tags=protected
@test "worthiness-presence-check.sh refuses a payload it cannot read" {
  assert_refuses_unreadable worthiness-presence-check.sh Bash 'gh pr merge 1'
}

# bats test_tags=protected
@test "block-eslint-config-edit.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-eslint-config-edit.sh Edit 'eslint.config.js'
}

# bats test_tags=protected
@test "block-git-internals-write.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-git-internals-write.sh Write '.git/config'
}

# bats test_tags=protected
@test "block-secrets-write.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-secrets-write.sh Write '.env'
}

# bats test_tags=protected
@test "block-worktree-path-mismatch.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-worktree-path-mismatch.sh Write 'src/index.ts'
}

# bats test_tags=protected
@test "autonomy-gate.sh refuses a payload it cannot read" {
  local payload
  payload=$(unreadable_payload Edit '.claude/settings.json')
  run_hook_with_and_without_cat "$HOOKS/autonomy-gate.sh" "$payload" 2 "BLOCKED: the autonomy gate cannot read this call's hook payload"
}

# bats test_tags=protected
@test "block-audit-loop-write.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-audit-loop-write.sh Write '.gaia/local/audit-loop/x'
}

# bats test_tags=protected
@test "block-manifest-write.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-manifest-write.sh Write '.gaia/manifest.json'
}

# This hook parses with its own jq, which splits an escaped NUL rather than
# failing on it, so its unreadable payload is a truncated one.
# bats test_tags=protected
@test "block-scheduled-audit-line.sh refuses a payload it cannot read" {
  run bash -c 'printf "%s" "$1" | bash "$2"' _ '{"tool_input":{"prompt":"audit-accept' "$HOOKS/block-scheduled-audit-line.sh"
  [ "$status" -eq 2 ] || return 1
  [[ "$output" == *"BLOCKED: block-scheduled-audit-line.sh could not parse the tool payload"* ]] || return 1
}

# bats test_tags=protected
@test "block-settings-write.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-settings-write.sh Write '.claude/settings.json'
}

# The library still loads and still defines its other helpers; only the
# command-word setter is gone.
# bats test_tags=protected
@test "the git and pattern-kill guards refuse a segment library with no command-word setter" {
  local staged="$BATS_TEST_TMPDIR/hooks" row hook payload failures=''
  cp -R "$HOOKS" "$staged"
  printf '\nunset -f gaia_segment_command_word_set\n' >>"$staged/lib/git-segments.sh"

  # <hook>|<command it denies>
  for row in \
    'block-main-destructive-git.sh|git reset --hard' \
    'block-no-verify.sh|git commit --no-verify -m x' \
    'block-pattern-kill.sh|pkill -f node'; do
    hook=${row%%|*}
    payload=$(jq -nc --arg command "${row#*|}" \
      '{tool_name: "Bash", hook_event_name: "PreToolUse", tool_input: {command: $command}}')
    run bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$staged/$hook"
    [ "$status" -eq 2 ] && [[ "$output" == *"BLOCKED: $hook cannot load lib/git-segments.sh"* ]] \
      || failures="$failures"$'\n'"$hook: status $status output $output"
  done

  echo "guards that did not refuse:$failures"
  [ -z "$failures" ] || return 1
}

# bats test_tags=whole-tree
@test "every registered blocking PreToolUse hook has a refusal case here" {
  local repository registered_count derived_count hook blocking_count=0 missing=''
  repository=$(dirname "$(dirname "$HOOKS")")
  . "$repository/.gaia/scripts/hook-registration-lib.sh"
  derived_count=$(gaia_pretooluse_hooks "$repository" | grep -c .)
  registered_count=$(jq -r '.hooks.PreToolUse[].hooks[].command' "$repository/.claude/settings.json" | sort -u | grep -c .)
  [ "$derived_count" -eq "$registered_count" ] || return 1
  for hook in $(gaia_pretooluse_hooks "$repository"); do
    gaia_hook_blocks "$HOOKS/$hook" || continue
    blocking_count=$((blocking_count + 1))
    grep -qF "@test \"$hook refuses a payload it cannot read\"" "$BATS_TEST_FILENAME" || missing="$missing $hook"
  done
  [ "$blocking_count" -gt 0 ] || return 1
  echo "blocking hooks with no refusal case:$missing"
  [ -z "$missing" ] || return 1
}

# bats test_tags=protected
@test "an advisory hook exits 0 with no output on a payload it cannot read" {
  local payload row hook failures=''

  # <hook>|<command its prefilters arm on>
  for row in \
    'capture-gh-artifact.sh|gh pr create --title x' \
    'classify-git-command.sh|git commit -m x' \
    'debt-sentinel-touch.sh|gh issue create --title x' \
    'issue-claim-release.sh|gh pr merge 1' \
    'pr-merge-cost.sh|gh pr merge 1'; do
    hook=${row%%|*}
    payload=$(unreadable_payload Bash "${row#*|}")
    run bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOKS/$hook"
    [ "$status" -eq 0 ] && [ -z "$output" ] || failures="$failures"$'\n'"$hook: status $status output $output"
  done

  echo "advisory hooks not silent:$failures"
  [ -z "$failures" ] || return 1
}
