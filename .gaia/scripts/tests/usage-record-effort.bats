#!/usr/bin/env bats
#
# `usage.sh record` puts on each close row the effort level of the session the
# row names, and only that level: CLAUDE_EFFORT for the session recording, the
# stored reading for any other. No level or an invalid one leaves the row
# without an `effort` key and the record's exit status and stdout untouched.
# The readings come from the real end-of-turn hook, run with the temporary main
# checkout as the payload's cwd so they land where `record --main-root` reads
# them. Ids are UUID-shaped because the reading is keyed by a UUID session id.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   .gaia/scripts/bats5.sh .gaia/scripts/tests/usage-record-effort.bats
#
# jq programs and expected lines are single-quoted on purpose.
# shellcheck disable=SC2016

# bats file_tags=whole-tree

bats_require_minimum_version 1.5.0

SESSION_S="aaaaaaaa-1111-4222-8333-000000000001"
SESSION_T="aaaaaaaa-1111-4222-8333-000000000002"

setup() {
  SCRIPTS="$(cd "$BATS_TEST_DIRNAME/.." && pwd)"
  HOOKS_SOURCE="$(cd "$BATS_TEST_DIRNAME/../../../.claude/hooks" && pwd)"
  RATES="$BATS_TEST_DIRNAME/fixtures/usage/resolve/rates-a.json"
  TEMPORARY_DIRECTORY="$(cd "$BATS_TEST_TMPDIR" && pwd -P)"
  # A session running this suite exports its own level.
  unset CLAUDE_EFFORT
  unset GAIA_TALLY_PROJECTS_ROOT GAIA_USAGE_TEST_BARRIER GAIA_USAGE_DEBUG_HOLD GAIA_LEDGER_LOCK_TIMEOUT_SECONDS
  unset GAIA_USAGE_MERGE_CAP_SECONDS GAIA_USAGE_BOX_FLUSH_CAP_SECONDS GAIA_USAGE_RENDER_CAP_SECONDS GAIA_LEDGER_LOCK_FORCE_FALLBACK
  new_fixture main
  USAGE_SCRIPT="$SCRIPTS/usage.sh"
}

# ---------- helpers ----------

# new_fixture <name>: a fresh main checkout, telemetry directory and projects
# tree, with the end-of-turn hook and what it needs to store a level copied in.
new_fixture() {
  MAIN="$TEMPORARY_DIRECTORY/$1"
  TEL="$MAIN/.gaia/local/telemetry"
  PROJECTS="$TEMPORARY_DIRECTORY/$1-projects"
  mkdir -p "$MAIN/.claude/hooks" "$TEL" "$MAIN/.gaia/scripts"
  git -C "$MAIN" init -q -b main
  git -C "$MAIN" -c user.email=t@example.com -c user.name=T -c commit.gpgsign=false commit -q --allow-empty -m init
  printf '%s\n' '{"hooks": {' \
    '  "Stop": [{"hooks": [{"type": "command", "command": "bash \"$CLAUDE_PROJECT_DIR\"/.claude/hooks/usage-capture.sh"}]}],' \
    '  "SessionStart": [{"hooks": [{"type": "command", "command": "bash \"$CLAUDE_PROJECT_DIR\"/.claude/hooks/usage-capture.sh"}]}]' \
    '}}' >"$MAIN/.claude/settings.json"
  cp "$HOOKS_SOURCE/usage-capture.sh" "$MAIN/.claude/hooks/"
  cp "$SCRIPTS/main-root-lib.sh" "$SCRIPTS/session-id-lib.sh" "$SCRIPTS/effort-lib.sh" "$MAIN/.gaia/scripts/"
  ENCODED_MAIN="$(printf '%s' "$MAIN" | LC_ALL=C sed 's/[^A-Za-z0-9]/-/g')"
  mkdir -p "$PROJECTS/$ENCODED_MAIN"
  as_session "$SESSION_S"
}

as_session() {
  SID="$1"
  export CLAUDE_CODE_SESSION_ID="$SID"
}

record() { bash "$USAGE_SCRIPT" record "$@" --main-root "$MAIN" --projects-root "$PROJECTS" --rate-table "$RATES"; }
usage() { bash "$USAGE_SCRIPT" "$@" --main-root "$MAIN" --projects-root "$PROJECTS" --rate-table "$RATES"; }

main_file() { printf '%s/%s/%s.jsonl' "$PROJECTS" "$ENCODED_MAIN" "$SID"; }

# stamp <hh:mm>: a UTC stamp on a fixed day well before now.
stamp() { printf '2026-10-01T%s:00Z' "$1"; }

# main_usage <id> <hh:mm> <fresh input> <output>
main_usage() {
  mkdir -p "$(dirname "$(main_file)")"
  printf '{"type":"assistant","uuid":"u-%s","timestamp":"%s","cwd":"%s","sessionId":"%s","gitBranch":"main","message":{"id":"%s","model":"claude-opus-5-5","role":"assistant","usage":{"input_tokens":%s,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":%s},"content":[{"type":"text","text":"ok"}]}}\n' \
    "$1" "$(stamp "$2")" "$MAIN" "$SID" "$1" "$3" "$4" >>"$(main_file)"
}
# main_start <id> <hh:mm> <workflow>: the transcript line a Skill call writes.
main_start() {
  mkdir -p "$(dirname "$(main_file)")"
  printf '{"type":"assistant","uuid":"u-%s","timestamp":"%s","cwd":"%s","sessionId":"%s","gitBranch":"main","message":{"id":"%s","model":"claude-opus-5-5","role":"assistant","content":[{"type":"tool_use","id":"t-%s","name":"Skill","input":{"skill":"%s"}}]}}\n' \
    "$1" "$(stamp "$2")" "$MAIN" "$SID" "$1" "$1" "$3" >>"$(main_file)"
}

ledger() { printf '%s/usage.jsonl' "$TEL"; }
close_row() { jq -c --arg sid "$1" 'select(.kind == "binding" and .type == "close" and .session_id == $sid)' "$(ledger)"; }
# close_has_effort <session> <level>: rc 0 when that session's close row carries the level.
close_has_effort() { close_row "$1" | jq -e --arg level "$2" '.effort == $level' >/dev/null; }
last_stdout_line() { printf '%s' "${lines[$((${#lines[@]} - 1))]}"; }

# end_turn <session id> <level>: the end-of-turn hook for that session. Waits
# for the reading, which the hook writes detached.
end_turn() {
  local attempt=0 payload
  payload="$(jq -nc --arg cwd "$MAIN" --arg session_id "$1" --arg level "$2" \
    '{hook_event_name: "Stop", session_id: $session_id, cwd: $cwd, stop_hook_active: false, effort: {level: $level}}')"
  bash "$MAIN/.claude/hooks/usage-capture.sh" <<<"$payload"
  until [ -e "$(effort_file "$1")" ]; do
    attempt=$((attempt + 1))
    [ "$attempt" -lt 100 ] || { echo "no effort reading for $1" >&2; return 1; }
    sleep 0.1
  done
}

effort_file() { printf '%s/.gaia/local/cache/shared/effort/%s.json' "$MAIN" "$1"; }

# start_joined_run: session S starts a gaia-wiki run, session T joins it, and the
# run is recorded from S. Readings are stored by the caller beforehand.
start_joined_run() {
  as_session "$SESSION_S"
  main_start s1 10:00 gaia-wiki
  main_usage m1 10:10 1000 0
  as_session "$SESSION_T"
  run usage join --workflow gaia-wiki --session "$SESSION_S" --start "$(stamp 10:00)"
  [ "$status" -eq 0 ]
  main_usage j1 11:00 2000 0
  as_session "$SESSION_S"
  main_usage m2 11:30 3000 0
}

# The Cost line's last field is elapsed time since a fixed past day, which moves
# between runs, so a twin comparison drops it.
without_elapsed() { printf '%s' "${1%, *}"; }

# ---------- cases ----------

@test "the recording session's row takes CLAUDE_EFFORT and a joined session's row its own stored level, whatever its age" {
  local stored
  end_turn "$SESSION_S" low
  end_turn "$SESSION_T" medium
  stored="$(effort_file "$SESSION_T")"
  jq -c '.written_at = 1' "$stored" >"$stored.edit"
  mv "$stored.edit" "$stored"
  start_joined_run
  CLAUDE_EFFORT=high run record command:gaia-wiki --workflow gaia-wiki
  [ "$status" -eq 0 ]
  [ "$(jq -s '[.[] | select(.kind == "binding" and .type == "close")] | length' "$(ledger)")" -eq 2 ]
  close_has_effort "$SESSION_S" high
  close_has_effort "$SESSION_T" medium
  jq -e '.schema_version == 1' <<<"$(close_row "$SESSION_S")" >/dev/null
}

@test "a session with no valid level gets no effort key and the record is unchanged" {
  local plain_status plain_line
  start_joined_run
  run record command:gaia-wiki --workflow gaia-wiki
  [ "$status" -eq 0 ]
  plain_status="$status"
  plain_line="$(without_elapsed "$(last_stdout_line)")"
  close_row "$SESSION_S" | jq -e 'has("effort") | not' >/dev/null
  close_row "$SESSION_T" | jq -e 'has("effort") | not' >/dev/null

  new_fixture twin
  mkdir -p "$(dirname "$(effort_file "$SESSION_T")")"
  printf '%s\n' '{"version":1,"session_id":"'"$SESSION_T"'","effort":"extreme","written_at":1}' >"$(effort_file "$SESSION_T")"
  start_joined_run
  CLAUDE_EFFORT=extreme run record command:gaia-wiki --workflow gaia-wiki
  [ "$status" -eq "$plain_status" ]
  [ "$(without_elapsed "$(last_stdout_line)")" = "$plain_line" ]
  close_row "$SESSION_S" | jq -e 'has("effort") | not' >/dev/null
  close_row "$SESSION_T" | jq -e 'has("effort") | not' >/dev/null
}

@test "a recovery record adds effort to the close row only, never to the synthetic start row" {
  as_session "$SESSION_S"
  main_usage m1 10:10 1000 0
  CLAUDE_EFFORT=max run record command:gaia-wiki --workflow gaia-wiki --start "$(stamp 10:05)"
  [ "$status" -eq 0 ]
  close_has_effort "$SESSION_S" max
  jq -s -e '[.[] | select(.kind == "binding" and .type == "start")] | length == 1 and all(.[]; has("effort") | not)' "$(ledger)" >/dev/null
}

@test "usage.sh records with no context library beside it, and names a missing library it does load" {
  local copied="$TEMPORARY_DIRECTORY/scripts" library
  cp -R "$SCRIPTS" "$copied"
  rm -f "$copied/context-checkpoint-lib.sh"
  USAGE_SCRIPT="$copied/usage.sh"
  as_session "$SESSION_S"
  main_start s1 10:00 gaia-wiki
  main_usage m1 10:10 1000 0
  CLAUDE_EFFORT=high run record command:gaia-wiki --workflow gaia-wiki
  [ "$status" -eq 0 ]
  close_has_effort "$SESSION_S" high
  for library in session-id-lib.sh effort-lib.sh; do
    mv "$copied/$library" "$copied/$library.away"
    run usage reconcile
    [ "$status" -ne 0 ] || return 1
    [ "$output" = "usage: cannot load $copied/$library" ] || return 1
    mv "$copied/$library.away" "$copied/$library"
  done
}
