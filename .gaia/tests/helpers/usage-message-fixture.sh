#!/usr/bin/env bash
# What the usage message, usage pause and audit progress suites share: a scratch checkout that
# holds the mod of .claude/skills/gaia-mod and the real scripts that read and
# save the percentages, and the steps a driver plays against it. The driver
# stands in for Claude Code's side of the mod API and holds the clock. That
# Claude Code draws the message, carries the notes and wakes an idle session is
# not tested here.
#
# shellcheck disable=SC2034 # the suites that source this read the constants

RESET="2026-11-23T15:51:00Z"
TUESDAY="2026-11-24T01:00:00Z"
DRAW='{"draw":{"surface":"desktop"}}'
TOOL='{"tool":"Bash"}'
SENT='{"sent":true}'
TURN_START='{"event":"turn.start"}'
TURN_END='{"event":"turn.complete"}'
# Past the reset, as when the computer slept through it.
PAST_RESET='{"elapse":10800000}'

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  TEMPORARY_DIRECTORY="$(cd "$BATS_TEST_TMPDIR" && pwd -P)"
  MAIN="$TEMPORARY_DIRECTORY/main"
  LEVELS_FILE="$MAIN/.gaia/local/protected/autonomy.json"
  export TZ=UTC
  mkdir -p "$MAIN/.gaia/scripts" "$MAIN/.gaia/local" "$MAIN/.claude/skills" "$MAIN/.claude/hooks/lib"
  local script_name
  for script_name in autonomy-lib.sh rate-limits.sh rate-limits-lib.sh rate-limits-programs-lib.sh session-id-lib.sh main-root-lib.sh; do
    cp "$REPO_ROOT/.gaia/scripts/$script_name" "$MAIN/.gaia/scripts/"
  done
  cp -R "$REPO_ROOT/.gaia/statusline" "$MAIN/.gaia/"
  cp "$REPO_ROOT/.claude/hooks/lib/safe-read.sh" "$MAIN/.claude/hooks/lib/"
  cp -R "$REPO_ROOT/.claude/skills/gaia-mod" "$MAIN/.claude/skills/"
  git -C "$MAIN" init -q -b main
  git -C "$MAIN" -c user.email=t@example.com -c user.name=T -c commit.gpgsign=false commit -q --allow-empty -m init
}

# window <kind> <percentage> <reset>
window() {
  printf '{"kind":"%s","percentUsed":%s,"resetsAt":"%s"}' "$1" "$2" "$3"
}

# measure <window>...: the step where Claude Code reports those windows.
measure() {
  local IFS=,
  printf '{"session":"0a1b2c3d-1111-4222-8333-444455556666","changed":["rateLimits"],"measure":[%s]}' "$*"
}

five_hour() {
  measure "$(window five_hour "$1" "$RESET")"
}

# play <step>...: plays the steps on a stopped clock in an app's session, and
# sets `output` to what they printed, without the counts.
play() {
  local IFS=,
  run --separate-stderr node "$REPO_ROOT/.gaia/tests/helpers/gaia-mod-driver.mjs" "$MAIN/.claude/skills/gaia-mod" \
    '[{"now":"2026-11-23T13:20:00Z"},{"event":"session.start","surfaces":["desktop"]},'"$*"']'
  [ "$status" -eq 0 ] || { echo "driver: $output $stderr"; return 1; }
  output="$(grep -vE '^[0-9]+( \{.*\})?$' <<<"$output")"
}

# expect <case> <text>: the whole output.
expect() {
  [ "$output" = "$2" ] || { printf '%s\nwanted: %s\ngot: %s\n' "$1" "$2" "$output"; return 1; }
}

# expect_line <case> <line number> <pattern>: one output line, against a glob.
expect_line() {
  local line
  line="$(sed -n "$2p" <<<"$output")"
  # shellcheck disable=SC2053 # the pattern is a glob on purpose
  [[ $line == $3 ]] || { printf '%s\nwanted line %s: %s\ngot: %s\n' "$1" "$2" "$3" "$output"; return 1; }
}

BUTTONS='wrap | [Save and stop now] | [Keep going]'
MESSAGE="column | column | error(You've used 91% of your 5-hour limit.) At 99%, Claude will save its work and pause until 15:51. | $BUTTONS"
