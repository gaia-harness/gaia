#!/usr/bin/env bats

# Tests that each blocking hook refuses a non-empty payload the shared reader
# (.claude/hooks/lib/hook-payload.sh) cannot read, and that an advisory hook
# still exits 0 on one.
#
# Each payload is valid JSON whose field carries an escaped NUL, which bash
# cannot hold, so the reader returns 1 while any jq read a hook runs before it
# still parses. The command names the hook's own verb, so the hook's prefilters
# arm it.
#
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

setup() {
  HOOKS="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)/.claude/hooks"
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
  run bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOKS/$1"
  [ "$status" -eq 2 ] || return 1
  [[ "$output" == *"BLOCKED: $1 cannot read this call's hook payload"* ]] || return 1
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

@test "an advisory hook exits 0 with no output on a payload it cannot read" {
  local payload
  payload=$(unreadable_payload Bash 'git commit -m x')
  run bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOKS/classify-git-command.sh"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
}
