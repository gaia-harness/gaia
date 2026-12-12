#!/usr/bin/env bats

# Tests that a blocking hook refuses a non-empty payload the shared reader
# (.claude/hooks/lib/hook-payload.sh) cannot read. One hook stands for every
# blocking hook that calls gaia_hook_payload_read_or_refuse.
#
# The payload is valid JSON whose field carries an escaped NUL, which bash
# cannot hold, so the reader returns 1 while any jq read the hook runs before it
# still parses. The command names the hook's own verb, so its prefilters arm it.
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
@test "block-rm-rf.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-rm-rf.sh Bash 'rm -rf /'
}
