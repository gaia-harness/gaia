#!/usr/bin/env bats

# Registration of the rate-limit checkpoint hook in .claude/settings.json. It
# registers in its own PreToolUse entry on the dispatch tools and holds no other
# command, and no narrower Agent|Task entry sits beside it.
# GAIA_REGISTRATION_SETTINGS points the cases at a scratch copy; the red
# twins use the same assertion function on a mutant.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/rate-limit-checkpoint-registration.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

# The jq programs are single-quoted so their `$` reaches jq.
# shellcheck disable=SC2016

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  SETTINGS="${GAIA_REGISTRATION_SETTINGS:-$REPO_ROOT/.claude/settings.json}"
}

# assert_registered_alone SETTINGS: one command names the hook, in a PreToolUse
# entry matching Agent|Task|Workflow that holds no other command, and no
# Agent|Task entry exists.
assert_registered_alone() {
  run jq -e '[.hooks | to_entries[] | .key as $event | .value[] | .matcher as $m | .hooks[]
      | select(.command | test("rate-limit-checkpoint-inject[.]sh")) | [$event, $m]] == [["PreToolUse", "Agent|Task|Workflow"]]' "$1"
  [ "$status" -eq 0 ] || return 1
  run jq -e '[.hooks.PreToolUse[] | select(.matcher == "Agent|Task|Workflow")] | length == 1
      and (.[0].hooks | length == 1)
      and (.[0].hooks[0].timeout | type == "number")' "$1"
  [ "$status" -eq 0 ] || return 1
  run jq -e '[.hooks.PreToolUse[] | select(.matcher == "Agent|Task")] | length == 0' "$1"
  [ "$status" -eq 0 ] || return 1
}

mutate_settings() {
  MUTANT="$BATS_TEST_TMPDIR/settings-mutant.json"
  jq "$1" "$SETTINGS" > "$MUTANT"
  if cmp -s "$MUTANT" "$SETTINGS"; then
    printf 'mutation did not change settings\n' >&2
    return 1
  fi
}

@test "the checkpoint hook registers alone on Agent, Task and Workflow and no Agent|Task entry exists" {
  assert_registered_alone "$SETTINGS"

  # Red: a second command in the entry, and narrowing the matcher, each fail.
  mutate_settings '(.hooks.PreToolUse[] | select(.matcher == "Agent|Task|Workflow") | .hooks) += [{type: "command", command: "x/other.sh", timeout: 5}]'
  run assert_registered_alone "$MUTANT"
  [ "$status" -ne 0 ]
  mutate_settings '(.hooks.PreToolUse[] | select(.matcher == "Agent|Task|Workflow") | .matcher) = "Agent|Task"'
  run assert_registered_alone "$MUTANT"
  [ "$status" -ne 0 ]
}
