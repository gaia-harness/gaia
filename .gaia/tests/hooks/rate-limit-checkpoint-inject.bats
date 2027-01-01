#!/usr/bin/env bats

# Flow test: the usage mod, handed only a seven-day figure of a max-tier
# account, writes the session's own rate-limit reading, and a main session's Agent
# dispatch, sent through the command registered in .claude/settings.json, stays
# silent at 78 percent and receives the seven-day warning band as additional
# context at 91 percent, because the tier raises that band. Only the journey is
# asserted; the injection's text, once-per-band silence, the critical band, new
# windows, sub-agents and the fail-open cases belong to the library, hook and
# mod suites.
#
# The fixture checkout carries copies of the mod, the scripts it runs and the
# hook. A driver stands in for Claude Code's side of the mod API. HOME and CLAUDE_CONFIG_DIR point at scratch folders.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/rate-limit-checkpoint-inject.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

# Monday 2026-11-23 13:20 UTC.
NOW=1795440000
SESSION=0b9c2d4e-1f3a-4b5c-8d7e-9f0a1b2c3d4e

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  TEMPORARY_DIRECTORY="$(cd "$BATS_TEST_TMPDIR" && pwd -P)"
  unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR
  export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
  export GIT_AUTHOR_NAME=T GIT_AUTHOR_EMAIL=t@example.com
  export GIT_COMMITTER_NAME=T GIT_COMMITTER_EMAIL=t@example.com
  MAIN="$TEMPORARY_DIRECTORY/main"
  mkdir -p "$MAIN/.claude/hooks" "$MAIN/.gaia/scripts" "$MAIN/.claude/skills"
  git -C "$MAIN" init -q --initial-branch=main
  git -C "$MAIN" commit -q --allow-empty -m init
  cp -R "$REPO_ROOT/.claude/skills/gaia-usage" "$MAIN/.claude/skills/"
  cp "$REPO_ROOT"/.gaia/scripts/*-lib.sh "$REPO_ROOT/.gaia/scripts/rate-limits.sh" "$MAIN/.gaia/scripts/"
  cp "$REPO_ROOT/.claude/hooks/rate-limit-checkpoint-inject.sh" "$MAIN/.claude/hooks/"
  chmod 755 "$MAIN/.claude/hooks/rate-limit-checkpoint-inject.sh"
  . "$REPO_ROOT/.gaia/scripts/rate-limits-lib.sh"
  READING="$(gaia_rate_limits_file "$MAIN" "$SESSION")"
  TEMPORARY_HOME="$TEMPORARY_DIRECTORY/home"
  mkdir -p "$TEMPORARY_HOME" "$TEMPORARY_DIRECTORY/config"
  unset CLAUDE_CODE_SESSION_ID
  export HOME="$TEMPORARY_HOME" CLAUDE_CONFIG_DIR="$TEMPORARY_DIRECTORY/config"
}

# registered_command: the command string of the settings entry whose matcher is
# Agent|Task|Workflow and which runs the rate-limit hook.
registered_command() {
  jq -er '[.hooks.PreToolUse[]
      | select(.matcher == "Agent|Task|Workflow")
      | .hooks[].command
      | select(contains("rate-limit-checkpoint-inject.sh"))] | first' "$REPO_ROOT/.claude/settings.json"
}

# measure_seven_day: one measurement of the session carrying only a seven-day figure.
measure_seven_day() {
  local steps
  steps="$(jq -nc --arg session "$SESSION" --argjson percentage "$1" --argjson resets_at "$((NOW + 259200))" \
    '[{session: $session, measure: [{kind: "seven_day", percentUsed: $percentage, resetsAt: ($resets_at | todate)}]}]')"
  run env GAIA_RATE_LIMITS_NOW="$NOW" node "$REPO_ROOT/.gaia/tests/helpers/usage-mod-driver.mjs" \
    "$MAIN/.claude/skills/gaia-usage" "$steps"
  # shellcheck disable=SC2031
  [ "$status" -eq 0 ]
}

# dispatch_agent: an Agent dispatch through the registered command; the hook output lands in $output.
dispatch_agent() {
  local command_string dispatch_payload
  command_string="$(registered_command)"
  dispatch_payload="$(jq -nc --arg session_id "$SESSION" --arg cwd "$MAIN" \
    '{hook_event_name: "PreToolUse", session_id: $session_id, cwd: $cwd, tool_name: "Agent", tool_input: {}}')"
  # shellcheck disable=SC2016
  run --separate-stderr env GAIA_RATE_LIMITS_NOW="$NOW" TZ=UTC \
    bash -c 'cd "$1" && shift && eval "$1"' _ "$MAIN" "$command_string" <<<"$dispatch_payload"
  # shellcheck disable=SC2031
  [ "$status" -eq 0 ]
}

@test "a max-tier account's seven-day figure stays silent at 78 percent and warns at 91 percent" {
  jq -nc '{oauthAccount: {organizationRateLimitTier: "default_claude_max_5x"}}' >"$CLAUDE_CONFIG_DIR/.claude.json"

  measure_seven_day 78 || return 1
  [ -f "$READING" ] || { echo "the mod wrote no reading for the session"; return 1; }
  dispatch_agent || { echo "status $status"; return 1; }
  [ -z "$output" ] || { echo "the checkpoint spoke below the tier's warning band: $output"; return 1; }

  measure_seven_day 91 || return 1
  dispatch_agent || { echo "status $status"; return 1; }
  jq -e '.hookSpecificOutput.additionalContext | type == "string" and contains("seven_day warning band")' \
    <<<"$output" >/dev/null || {
    echo "no seven_day warning band: $output"
    return 1
  }
  jq -e '.hookSpecificOutput.additionalContext | contains("critical band")' <<<"$output" >/dev/null && return 1
  true
}
