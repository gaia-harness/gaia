#!/usr/bin/env bats

# Tests that a blocking hook refuses a non-empty payload the shared reader
# (.claude/hooks/lib/hook-payload.sh) cannot read. One hook's refusal is run here. A
# static check holds every other registered hook that reads its payload through the
# library to the call its blocking class requires (block-scheduled-audit-line.sh,
# which parses with its own jq, is exempt); it does not prove that the call runs.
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

# bats test_tags=whole-tree
@test "every registered hook carries the payload read call its blocking class requires" {
  local repository commands registered_count hooks derived_count hook blocking_count=0 advisory_count=0 wrong=''
  repository=$(dirname "$(dirname "$HOOKS")")
  . "$repository/.gaia/scripts/hook-registration-lib.sh"
  commands=$(jq -r '.hooks[][].hooks[].command' "$repository/.claude/settings.json" | sort -u)
  hooks=$(grep -oE "$GAIA_HOOK_NAME_RE" <<<"$commands" | sed -e 's#^\.claude/hooks/##' | sort -u)
  # A command the name pattern misses would drop its hook from the walk below.
  registered_count=$(grep -c . <<<"$commands")
  derived_count=$(grep -c . <<<"$hooks")
  [ "$derived_count" -eq "$registered_count" ] || return 1
  for hook in $hooks; do
    if gaia_hook_blocks "$HOOKS/$hook"; then
      # Parses with its own jq; its refusal case is in its own suite.
      [ "$hook" = block-scheduled-audit-line.sh ] && continue
      blocking_count=$((blocking_count + 1))
      grep -qE '^[[:space:]]*gaia_hook_payload_read_or_refuse ' "$HOOKS/$hook" || wrong="$wrong $hook"
    # Found by the call as well as the source line, so a hook that loads the
    # library through a helper is still checked.
    elif grep -qE '^[^#]*(\. .*hook-payload\.sh|gaia_hook_payload_read([^_]|$))' "$HOOKS/$hook"; then
      advisory_count=$((advisory_count + 1))
      grep -qE '^[[:space:]]*gaia_hook_payload_read "[^"]*" \|\| exit 0' "$HOOKS/$hook" || wrong="$wrong $hook"
    fi
  done
  [ "$blocking_count" -gt 0 ] || return 1
  [ "$advisory_count" -gt 0 ] || return 1
  echo "hooks reading their payload the wrong way:$wrong"
  [ -z "$wrong" ] || return 1
}
