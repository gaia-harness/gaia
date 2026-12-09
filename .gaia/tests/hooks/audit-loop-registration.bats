#!/usr/bin/env bats
#
# Registration of the audit hooks in .claude/settings.json, and the state
# registry holding no row for the old audit loop's state.
#
# GAIA_REGISTRATION_SETTINGS points the settings cases at a scratch copy of
# settings.json, which is how a mutant is run without touching the working
# file. It defaults to the real one.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/audit-loop-registration.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

# The jq programs and `bash -c` bodies are single-quoted so their `$` reaches
# the inner interpreter.
# shellcheck disable=SC2016

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  SETTINGS="${GAIA_REGISTRATION_SETTINGS:-$REPO_ROOT/.claude/settings.json}"
  REGISTRY="$REPO_ROOT/.gaia/state-registry.json"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/helpers/hook-registration.sh"
}

# --- settings: which events reach which hook ---------------------------------

# Each registered row is "<event filter>^<hook>"; each absence or shape row is
# a jq program that must exit 0 over the settings file. The retired counter's
# name is spelled as a character class so this file never holds it.
@test "settings.json registers the audit write guard, the typed-line recorder and its scheduling guard, and none of the old loop's hooks" {
  local row event_filter hook_name
  local registered_rows=(
    '.hooks.PreToolUse[] | select(.matcher == "Edit|Write|MultiEdit")^block-audit-loop-write.sh'
    '.hooks.PreToolUse[] | select(.matcher == "Bash|Monitor")^block-audit-loop-write.sh'
    '.hooks.UserPromptSubmit[]^audit-loop-grant.sh'
    '.hooks.PreToolUse[] | select(.matcher == "ScheduleWakeup|CronCreate|RemoteTrigger|SendMessage")^block-scheduled-audit-line.sh'
  )
  local shape_rows=(
    '[.hooks[][]?.hooks[]?.command] | any(test("audit-loop-bound[.]sh|audit-loop-ask-grant[.]sh|post-audit-status[.]sh|post-findings-block-on-merge[.]sh|block-fourth[-]audit-round")) | not'
    '[.hooks.SessionStart[]?.hooks[]?.command] | length > 0'
    '[.hooks.SessionStart[] | select(.matcher == "clear")] | length == 0'
  )
  for row in "${registered_rows[@]}"; do
    echo "case: registered $row"
    IFS='^' read -r event_filter hook_name <<<"$row"
    hook_registered "$SETTINGS" "$event_filter" "$hook_name"
  done
  for row in "${shape_rows[@]}"; do
    echo "case: shape $row"
    run jq -e "$row" "$SETTINGS"
    [ "$status" -eq 0 ]
  done
}

# --- registry -----------------------------------------------------------------

@test "the state registry holds no row for the old audit loop state and no retired counter" {
  run jq -e '[.entries[] | select(.id == "audit-loop-state")] | length == 0' "$REGISTRY"
  [ "$status" -eq 0 ]
  run jq -e '[.entries[] | select((.path + " " + .id) | test("audit-rounds[-]|audit-round[-]counter"))] | length == 0' "$REGISTRY"
  [ "$status" -eq 0 ]
}
