#!/usr/bin/env bats
#
# Suite for .claude/hooks/context-override-session-start.sh: the session-start
# warning for a context checkpoint override that is off, clamped or invalid.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/context-override-session-start.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  HOOK="$REPO_ROOT/.claude/hooks/context-override-session-start.sh"
  MAIN="$BATS_TEST_TMPDIR/main"
  mkdir -p "$MAIN/.gaia/local/protected"
  git -C "$MAIN" init -q
  MAIN="$(cd "$MAIN" && pwd -P)"
  OVERRIDE_FILE="$MAIN/.gaia/local/protected/checkpoint-override.json"
  # The hook reads Claude Code's settings: HOME and the env here are the
  # fixture's, but this machine's managed settings still apply.
  export HOME="$BATS_TEST_TMPDIR/home"
  mkdir -p "$HOME/.claude"
  unset CLAUDE_CONFIG_DIR CLAUDE_CODE_AUTO_COMPACT_WINDOW
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/scripts/context-checkpoint-lib.sh"
  COMPACTION=$(gaia_context_compaction_from_setting auto "$GAIA_CONTEXT_DEFAULT_WINDOW")
  MAXIMUM=$(gaia_context_ask_tokens_maximum "$COMPACTION")
  WINDOW_LABEL="$((GAIA_CONTEXT_DEFAULT_WINDOW / 1000000))M"
  DEFAULT_LINE=$GAIA_CONTEXT_ASK_TOKENS_DEFAULT
  [ "$DEFAULT_LINE" -le "$MAXIMUM" ] || DEFAULT_LINE=$MAXIMUM
}

# with_commas <whole number>: the number as the hook prints it.
with_commas() {
  local digits="$1" grouped=""
  while [ "${#digits}" -gt 3 ]; do
    grouped=",${digits:${#digits}-3}$grouped"
    digits="${digits:0:${#digits}-3}"
  done
  printf '%s%s\n' "$digits" "$grouped"
}

# start [<override json>] [<model>]: run the hook on a startup payload for the
# fixture, writing the override first when one is given.
start() {
  [ $# -eq 0 ] || [ -z "$1" ] || printf '%s\n' "$1" >"$OVERRIDE_FILE"
  run bash -c 'printf "%s" "$1" | bash "$2"' _ "{\"session_id\":\"s\",\"source\":\"startup\",\"cwd\":\"$MAIN\",\"model\":\"${2:-claude-opus-5-5}\"}" "$HOOK"
}

# message: the systemMessage the hook printed, after checking that the
# additionalContext carries the same text.
message() {
  local system_message
  system_message=$(jq -r '.systemMessage' <<<"$output") || return 1
  [ "$(jq -r '.hookSpecificOutput.additionalContext' <<<"$output")" = "$system_message" ] || return 1
  [ "$(jq -r '.hookSpecificOutput.hookEventName' <<<"$output")" = SessionStart ] || return 1
  printf '%s' "$system_message"
}

@test "silent with no file and with an in-range value" {
  start
  [ "$status" -eq 0 ]
  [ -z "$output" ]
  start "{\"version\":1,\"context_checkpoint\":{\"ask_tokens\":$MAXIMUM}}"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
}

@test "each off, out-of-range or invalid override names the file and the fix, and a clamp names the value read and the value used" {
  local text
  echo "case: below the minimum"
  start '{"version":1,"context_checkpoint":{"ask_tokens":100000}}'
  [ "$status" -eq 0 ]
  text=$(message) || return 1
  [[ $text == "WARNING: "*"$OVERRIDE_FILE sets ask_tokens to 100000, below the $(with_commas "$GAIA_CONTEXT_ASK_TOKENS_MINIMUM") minimum, so $(with_commas "$GAIA_CONTEXT_ASK_TOKENS_MINIMUM") is used. Set ask_tokens from $GAIA_CONTEXT_ASK_TOKENS_MINIMUM to $MAXIMUM (the maximum on a $WINDOW_LABEL window)." ]] || return 1

  echo "case: above the maximum names the compaction point and offers /autocompact, not 0"
  start "{\"version\":1,\"context_checkpoint\":{\"ask_tokens\":$((MAXIMUM + 1))}}"
  text=$(message) || return 1
  [[ $text == "WARNING: "*"$OVERRIDE_FILE sets ask_tokens to $((MAXIMUM + 1)), above the $(with_commas "$MAXIMUM") limit, which leaves room for a handoff before Claude Code auto-compacts near $(with_commas "$COMPACTION") tokens on a $WINDOW_LABEL window, so $(with_commas "$MAXIMUM") is used. Raising Claude Code's compaction point with /autocompact lifts the checkpoint line, but an audit loop line never rises above the loop limit $(with_commas "$MAXIMUM"); ask_tokens 0 turns the checkpoint off and does not let a session run past compaction." ]] || return 1

  echo "case: the model's /autocompact setting raises the limit"
  printf '%s' '{"modelSettings":{"claude-opus-5-5":{"autoCompactWindow":600000}}}' >"$HOME/.claude/settings.json"
  start "" claude-opus-5-5
  [ -z "$output" ]
  start "" claude-sonnet-5
  text=$(message) || return 1
  [[ $text == *"near $(with_commas "$COMPACTION") tokens on a $WINDOW_LABEL window"* ]] || return 1
  raised=$(gaia_context_ask_tokens_maximum "$(gaia_context_compaction_from_setting 600000 "$GAIA_CONTEXT_DEFAULT_WINDOW")")
  start "{\"version\":1,\"context_checkpoint\":{\"ask_tokens\":$((raised + 1))}}" claude-opus-5-5
  text=$(message) || return 1
  [[ $text == *"above the $(with_commas "$raised") limit"*"never rises above the loop limit $(with_commas "$MAXIMUM");"* ]] || return 1
  rm -f "$HOME/.claude/settings.json"

  echo "case: off names the compaction point and says work in flight can be lost"
  start '{"version":1,"context_checkpoint":{"ask_tokens":0}}'
  text=$(message) || return 1
  [[ $text == *"is OFF: $OVERRIDE_FILE sets ask_tokens to 0, so GAIA neither warns nor hands off before Claude Code auto-compacts (near $(with_commas "$COMPACTION") tokens on a $WINDOW_LABEL window), which can lose work in flight"*"An audit loop that already froze a line keeps it until the next branch"*"Not recommended: remove the key to restore the default."* ]] || return 1

  echo "case: invalid, whose text carries quotes the JSON must escape"
  start '{"version":1,"context_checkpoint":{"ask_tokens":"abc"}}'
  text=$(message) || return 1
  [[ $text == "WARNING: "*"is invalid: $OVERRIDE_FILE is not {\"version\":1,"*"so the $(with_commas "$DEFAULT_LINE") default is used. Fix or delete the file." ]] || return 1
}

@test "a missing library or no payload exits 0 silently" {
  run bash -c 'printf "" | bash "$1"' _ "$HOOK"
  [ "$status" -eq 0 ]
  local copy="$BATS_TEST_TMPDIR/copy/.claude/hooks"
  mkdir -p "$copy"
  cp "$HOOK" "$copy/"
  printf '%s\n' '{"version":1,"context_checkpoint":{"ask_tokens":0}}' >"$OVERRIDE_FILE"
  run bash -c 'printf "%s" "$1" | bash "$2"' _ "{\"cwd\":\"$MAIN\"}" "$copy/context-override-session-start.sh"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
}
