#!/usr/bin/env bats
#
# Suite for .gaia/scripts/context-checkpoint-lib.sh: the compaction point and
# its settings sources, the checkpoint line, the bands, the override (its
# range, clamps and off switch), the context file writer and reader, and the
# session id guard.
#
# Run: .gaia/scripts/bats5.sh .gaia/scripts/tests/context-checkpoint-lib.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  LIBRARY_DIRECTORY="${CONTEXT_LIBRARY_DIRECTORY:-$REPO_ROOT/.gaia/scripts}"
  # shellcheck source=/dev/null
  . "$LIBRARY_DIRECTORY/context-checkpoint-lib.sh"
  MAIN="$BATS_TEST_TMPDIR/main"
  mkdir -p "$MAIN/.gaia/local/protected"
  SESSION_ID="12345678-1234-1234-1234-123456789abc"
  # Settings sources live under the test's own directory, never the machine's.
  export HOME="$BATS_TEST_TMPDIR/home"
  unset CLAUDE_CONFIG_DIR CLAUDE_CODE_AUTO_COMPACT_WINDOW
  PROJECT="$BATS_TEST_TMPDIR/project"
  MANAGED="$BATS_TEST_TMPDIR/managed"
  mkdir -p "$HOME/.claude" "$PROJECT/.claude" "$MANAGED/managed-settings.d"
  _GAIA_CONTEXT_MANAGED_SETTINGS_DIRECTORIES=("$MANAGED")
  # The default window's auto compaction point, its line maximum, and the
  # default line it allows.
  DEFAULT_COMPACTION=$(gaia_context_compaction_from_setting auto "$GAIA_CONTEXT_DEFAULT_WINDOW")
  DEFAULT_MAXIMUM=$(gaia_context_ask_tokens_maximum "$DEFAULT_COMPACTION")
  DEFAULT_LINE=$GAIA_CONTEXT_ASK_TOKENS_DEFAULT
  [ "$DEFAULT_LINE" -le "$DEFAULT_MAXIMUM" ] || DEFAULT_LINE=$DEFAULT_MAXIMUM
}

# compaction_for <window> <model> [<project>]: the resolved compaction point.
compaction_for() {
  gaia_context_compaction_point "$1" "$2" "${3:-$PROJECT}"
}

write_settings() {
  printf '%s\n' "$1" >"$MAIN/.gaia/local/protected/checkpoint-override.json"
}

context_file() {
  gaia_context_file "$MAIN" "$SESSION_ID"
}

# put_context <json>: write a raw context file.
put_context() {
  local file_path
  file_path="$(context_file)"
  mkdir -p "${file_path%/*}"
  printf '%s' "$1" >"$file_path"
}

context_json() {
  printf '{"version":%s,"session_id":"%s","used_percentage":10,"used_tokens":100000,"context_window_size":1000000,"written_at":%s}' "$1" "$SESSION_ID" "$2"
}

# write_old_override <json>: a file at the retired location, which nothing reads.
old_override_file() { printf '%s/.gaia/local/checkpoint-override.json\n' "$MAIN"; }

write_old_override() {
  printf '%s\n' "$1" >"$(old_override_file)"
}

@test "override: a file only at the retired location reads the defaults" {
  write_old_override '{"version":1,"context_checkpoint":{"ask_tokens":100000}}'
  run gaia_context_override "$MAIN"
  [ "$output" = "$DEFAULT_LINE $GAIA_CONTEXT_ASK_WINDOW_PERCENT_DEFAULT" ]
}

# bats test_tags=protected
@test "override: a value past the maximum clamps to the maximum and the window share stays internal" {
  write_settings '{"version":1,"context_checkpoint":{"ask_tokens":900000,"ask_window_pct":90}}'
  run gaia_context_override "$MAIN"
  [ "$output" = "$DEFAULT_MAXIMUM $GAIA_CONTEXT_ASK_WINDOW_PERCENT_DEFAULT" ]
  echo "case: a higher compaction point raises the maximum"
  run gaia_context_override "$MAIN" 867000
  [ "$output" = "$(gaia_context_ask_tokens_maximum 867000) $GAIA_CONTEXT_ASK_WINDOW_PERCENT_DEFAULT" ]
}

@test "write then read: a fresh reading round-trips" {
  gaia_context_write "$MAIN" "$SESSION_ID" 25.5 255000 1000000 1700000000
  run gaia_context_read "$MAIN" "$SESSION_ID" 1700000000
  [ "$status" -eq 0 ]
  [ "$output" = "fresh 255000 1000000" ]
  run jq -e '.version == 1 and .session_id == "'"$SESSION_ID"'" and .used_percentage == 25.5 and .used_tokens == 255000 and .context_window_size == 1000000 and .written_at == 1700000000' "$(context_file)"
  [ "$status" -eq 0 ]
  run find "$MAIN/.gaia/local/cache/shared/context" -name '*.tmp.*'
  [ -z "$output" ]
  echo "case: no compaction point is stored when none is given"
  run jq -e 'has("compaction_tokens") | not' "$(context_file)"
  [ "$status" -eq 0 ]
}

@test "write then read: the compaction point round-trips and stands only for its window" {
  gaia_context_write "$MAIN" "$SESSION_ID" 25.5 255000 1000000 1700000000 467000
  run jq -e '.compaction_tokens == 467000' "$(context_file)"
  [ "$status" -eq 0 ]
  run gaia_context_session_compaction "$MAIN" "$SESSION_ID" 1000000
  [ "$output" = 467000 ]
  echo "case: another window reads that window's auto point"
  run gaia_context_session_compaction "$MAIN" "$SESSION_ID" 200000
  [ "$output" = "$(gaia_context_compaction_from_setting auto 200000)" ]
  echo "case: a file without the field reads the auto point"
  gaia_context_write "$MAIN" "$SESSION_ID" 25.5 255000 1000000 1700000000
  run gaia_context_session_compaction "$MAIN" "$SESSION_ID" 1000000
  [ "$output" = "$DEFAULT_COMPACTION" ]
  echo "case: a non-number compaction point is left out"
  gaia_context_write "$MAIN" "$SESSION_ID" 25.5 255000 1000000 1700000000 abc
  run jq -e 'has("compaction_tokens") | not' "$(context_file)"
  [ "$status" -eq 0 ]
}

@test "write then read: the compaction setting round-trips and stands only for its window" {
  gaia_context_write "$MAIN" "$SESSION_ID" 51.075 204300 1000000 1700000000 367000 400000
  run jq -e '.version == 1 and .compaction_tokens == 367000 and .compaction_setting_tokens == 400000' "$(context_file)"
  [ "$status" -eq 0 ]
  gaia_context_read "$MAIN" "$SESSION_ID" 1700000000 >/dev/null
  [ "$_gaia_context_reading_setting" = 400000 ]
  run gaia_context_session_compaction_setting "$MAIN" "$SESSION_ID" 1000000
  [ "$status" -eq 0 ]
  [ "$output" = 400000 ]
  echo "case: another window reads no setting"
  run gaia_context_session_compaction_setting "$MAIN" "$SESSION_ID" 200000
  [ "$status" -eq 1 ]
  [ -z "$output" ]
  echo "case: a file without the field reads no setting"
  gaia_context_write "$MAIN" "$SESSION_ID" 25.5 255000 1000000 1700000000 367000
  run jq -e 'has("compaction_setting_tokens") | not' "$(context_file)"
  [ "$status" -eq 0 ]
  gaia_context_read "$MAIN" "$SESSION_ID" 1700000000 >/dev/null
  [ -z "$_gaia_context_reading_setting" ]
  run gaia_context_session_compaction_setting "$MAIN" "$SESSION_ID" 1000000
  [ "$status" -eq 1 ]
  [ -z "$output" ]
}

@test "write: used_tokens_source is stored for transcript and percentage and left out for anything else" {
  local token_source
  for token_source in transcript percentage; do
    gaia_context_write "$MAIN" "$SESSION_ID" 34 204300 1000000 1700000000 367000 400000 "$token_source"
    run jq -e --arg token_source "$token_source" '.version == 1 and .used_tokens_source == $token_source' "$(context_file)"
    [ "$status" -eq 0 ]
  done
  for token_source in "" window Transcript 'transcript"'; do
    gaia_context_write "$MAIN" "$SESSION_ID" 34 204300 1000000 1700000000 367000 400000 "$token_source"
    run jq -e '.version == 1 and .compaction_setting_tokens == 400000 and (has("used_tokens_source") | not)' "$(context_file)"
    [ "$status" -eq 0 ]
  done
  echo "case: the reader still parses a file with the field"
  gaia_context_write "$MAIN" "$SESSION_ID" 34 204300 1000000 1700000000 367000 400000 transcript
  run gaia_context_read "$MAIN" "$SESSION_ID" 1700000000
  [ "$output" = "fresh 204300 1000000" ]
}

@test "compaction setting forms: tokens, k and M suffixes, bare thousands, auto, and refusals" {
  local row value expected
  for row in "400000 400000" "500k 500000" "1M 1000000" "200 200000" "auto auto" "100000 100000"; do
    read -r value expected <<<"$row"
    run gaia_context_compaction_setting_tokens "$value"
    [ "$status" -eq 0 ]
    [ "$output" = "$expected" ]
  done
  for value in 99999 50k 99 1.5M "" junk -1; do
    run gaia_context_compaction_setting_tokens "$value"
    [ "$status" -eq 1 ]
  done
}

@test "compaction point: auto sits the trigger gap below the setting, capped at the window" {
  run gaia_context_compaction_from_setting auto 1000000
  [ "$output" = "$((GAIA_CONTEXT_COMPACTION_AUTO_SETTING - GAIA_CONTEXT_COMPACTION_TRIGGER_GAP))" ]
  run gaia_context_compaction_from_setting auto "$GAIA_CONTEXT_COMPACTION_AUTO_WINDOW_LIMIT"
  [ "$output" = "$((GAIA_CONTEXT_COMPACTION_AUTO_WINDOW_LIMIT - GAIA_CONTEXT_COMPACTION_TRIGGER_GAP))" ]
  echo "case: a setting above the window is capped at it"
  run gaia_context_compaction_from_setting 1000000 200000
  [ "$output" = "$((200000 - GAIA_CONTEXT_COMPACTION_TRIGGER_GAP))" ]
  echo "case: a bad window is rc 2"
  run gaia_context_compaction_from_setting auto 0
  [ "$status" -eq 2 ]
}

@test "compaction point sources: env, then per-model, then top-level, merged by settings precedence" {
  echo "case: no settings file reads auto"
  run compaction_for 1000000 claude-opus-5-5
  [ "$output" = "$DEFAULT_COMPACTION" ]

  printf '%s' '{"autoCompactWindow":600000,"modelSettings":{"claude-opus-5-5":{"autoCompactWindow":"500k"}}}' >"$HOME/.claude/settings.json"
  echo "case: the model's own entry wins, matched through a [1m] or date suffix"
  run compaction_for 1000000 'claude-opus-5-5[1m]'
  [ "$output" = "$(gaia_context_compaction_from_setting 500000 1000000)" ]
  run compaction_for 1000000 claude-opus-5-5-20261101
  [ "$output" = "$(gaia_context_compaction_from_setting 500000 1000000)" ]
  echo "case: another model reads the top-level key"
  run compaction_for 1000000 claude-sonnet-5
  [ "$output" = "$(gaia_context_compaction_from_setting 600000 1000000)" ]

  echo "case: shared project beats user, local beats shared, managed beats local"
  printf '%s' '{"modelSettings":{"claude-opus-5-5":{"autoCompactWindow":650000}}}' >"$PROJECT/.claude/settings.json"
  run compaction_for 1000000 claude-opus-5-5
  [ "$output" = "$(gaia_context_compaction_from_setting 650000 1000000)" ]
  printf '%s' '{"modelSettings":{"claude-opus-5-5":{"autoCompactWindow":700000}}}' >"$PROJECT/.claude/settings.local.json"
  run compaction_for 1000000 claude-opus-5-5
  [ "$output" = "$(gaia_context_compaction_from_setting 700000 1000000)" ]
  printf '%s' '{"modelSettings":{"claude-opus-5-5":{"autoCompactWindow":750000}}}' >"$MANAGED/managed-settings.json"
  run compaction_for 1000000 claude-opus-5-5
  [ "$output" = "$(gaia_context_compaction_from_setting 750000 1000000)" ]
  echo "case: a managed drop-in merges after managed-settings.json, in name order"
  printf '%s' '{"modelSettings":{"claude-opus-5-5":{"autoCompactWindow":800000}}}' >"$MANAGED/managed-settings.d/10-first.json"
  printf '%s' '{"modelSettings":{"claude-opus-5-5":{"autoCompactWindow":850000}}}' >"$MANAGED/managed-settings.d/20-second.json"
  run compaction_for 1000000 claude-opus-5-5
  [ "$output" = "$(gaia_context_compaction_from_setting 850000 1000000)" ]

  echo "case: the environment variable beats every file"
  CLAUDE_CODE_AUTO_COMPACT_WINDOW=300k run compaction_for 1000000 claude-opus-5-5
  [ "$output" = "$(gaia_context_compaction_from_setting 300000 1000000)" ]

  echo "case: CLAUDE_CONFIG_DIR moves the user settings file"
  rm -f "$PROJECT"/.claude/*.json "$MANAGED"/managed-settings.json "$MANAGED"/managed-settings.d/*.json
  mkdir -p "$BATS_TEST_TMPDIR/profile"
  printf '%s' '{"autoCompactWindow":450000}' >"$BATS_TEST_TMPDIR/profile/settings.json"
  CLAUDE_CONFIG_DIR="$BATS_TEST_TMPDIR/profile" run compaction_for 1000000 claude-sonnet-5
  [ "$output" = "$(gaia_context_compaction_from_setting 450000 1000000)" ]
}

@test "compaction point fallbacks: an unusable value is skipped, and none usable reads auto" {
  echo "case: an unusable environment value falls to the files"
  printf '%s' '{"autoCompactWindow":600000}' >"$HOME/.claude/settings.json"
  CLAUDE_CODE_AUTO_COMPACT_WINDOW=junk run compaction_for 1000000 claude-opus-5-5
  [ "$output" = "$(gaia_context_compaction_from_setting 600000 1000000)" ]
  echo "case: an unparseable per-model value falls to the top-level key"
  printf '%s' '{"autoCompactWindow":600000,"modelSettings":{"claude-opus-5-5":{"autoCompactWindow":"lots"}}}' >"$HOME/.claude/settings.json"
  run compaction_for 1000000 claude-opus-5-5
  [ "$output" = "$(gaia_context_compaction_from_setting 600000 1000000)" ]
  echo "case: a value below the minimum reads the 1M auto point"
  printf '%s' '{"autoCompactWindow":50000}' >"$HOME/.claude/settings.json"
  run compaction_for 1000000 claude-opus-5-5
  [ "$output" = "$DEFAULT_COMPACTION" ]
  echo "case: on a smaller window it reads the window less the trigger gap"
  run compaction_for 200000 claude-opus-5-5
  [ "$output" = "$((200000 - GAIA_CONTEXT_COMPACTION_TRIGGER_GAP))" ]
  echo "case: an unparseable settings file reads auto"
  printf '%s' '{not json' >"$HOME/.claude/settings.json"
  run compaction_for 1000000 claude-opus-5-5
  [ "$output" = "$DEFAULT_COMPACTION" ]
  echo "case: a bad window is rc 2"
  run compaction_for abc claude-opus-5-5
  [ "$status" -eq 2 ]
}

@test "bands fit before compaction at a 400,000 and a 367,000 point, an override at the maximum included" {
  local compaction step maximum line yellow red fire skull
  for compaction in 400000 367000; do
    step=$(gaia_context_band_step "$compaction")
    maximum=$(gaia_context_ask_tokens_maximum "$compaction")
    for line in "$GAIA_CONTEXT_ASK_TOKENS_DEFAULT" "$maximum" "$GAIA_CONTEXT_ASK_TOKENS_MINIMUM"; do
      line=$(gaia_context_line 1000000 "$line" "$GAIA_CONTEXT_ASK_WINDOW_PERCENT_DEFAULT" "$compaction")
      read -r yellow red fire skull <<<"$(gaia_context_bands 1000000 "$line" "$compaction")"
      [ "$yellow" -lt "$red" ] || return 1
      [ "$red" -lt "$fire" ] || return 1
      [ "$fire" -lt "$skull" ] || return 1
      [ $((compaction - skull)) -ge "$step" ] || return 1
      [ $((compaction - red)) -ge $((3 * step)) ] || return 1
    done
  done
}

@test "constants: each numeric value is defined once and no function body inlines one" {
  local library="$REPO_ROOT/.gaia/scripts/context-checkpoint-lib.sh" definition
  for definition in GAIA_CONTEXT_ASK_TOKENS_DEFAULT=300000 GAIA_CONTEXT_ASK_TOKENS_MINIMUM=200000 \
    GAIA_CONTEXT_COMPACTION_AUTO_SETTING=400000 GAIA_CONTEXT_COMPACTION_AUTO_WINDOW_LIMIT=200000 \
    GAIA_CONTEXT_COMPACTION_SETTING_MINIMUM=100000 GAIA_CONTEXT_COMPACTION_TRIGGER_GAP=33000 \
    GAIA_CONTEXT_BAND_STEP=25000 GAIA_CONTEXT_ASK_WINDOW_PERCENT_DEFAULT=50 GAIA_CONTEXT_YELLOW_WINDOW_PERCENT=30; do
    [ "$(grep -c "^$definition\$" "$library")" = "1" ] || return 1
  done
  # No band or compaction literal in code lines past the constants block.
  run bash -c 'sed -n "/^_GAIA_CONTEXT_SKEW_SECONDS/,\$p" "$1" | grep -v "^ *#" | grep -nE "(^|[^0-9a-zA-Z_.-])(300000|200000|400000|100000|33000|25000|50|30)([^0-9]|$)"' _ "$library"
  [ "$status" -eq 1 ]
}

# band_at <used> <window>: the band for a reading under the lib's effective line on the scratch main root.
band_at() {
  local line
  line=$(gaia_context_effective_line "$MAIN" "$2") || return 2
  gaia_context_band "$1" "$2" "$line"
}

# expect_edges <window> <yellow> <red> <fire> <skull> [<compaction>]: one
# below and at each threshold reads the band below and the band itself.
expect_edges() {
  local window="$1" line row reading expected
  line=$(gaia_context_effective_line "$MAIN" "$window" "${6:-}") || return 1
  for row in "$(($2 - 1)) green" "$2 yellow" "$(($3 - 1)) yellow" "$3 red" "$(($4 - 1)) red" "$4 fire" "$(($5 - 1)) fire" "$5 skull"; do
    read -r reading expected <<<"$row"
    [ "$(gaia_context_band "$reading" "$window" "$line" "${6:-}")" = "$expected" ] || { echo "reading $reading: expected $expected"; return 1; }
  done
}

@test "band: 1M window edges with no override" {
  local yellow red fire skull
  read -r yellow red fire skull <<<"$(gaia_context_bands 1000000 "$(gaia_context_effective_line "$MAIN" 1000000)")"
  expect_edges 1000000 "$yellow" "$red" "$fire" "$skull"
  echo "case: the shipped default on a 1M window at Claude Code's auto point"
  [ "$yellow $red $fire $skull" = "243333 292000 317000 342000" ]
}

@test "checkpoint line and effective line" {
  local small_compaction
  small_compaction=$(gaia_context_compaction_from_setting auto 200000)
  echo "case: line: the compaction cap on a large window"
  run gaia_context_line 1000000 300000 50
  [ "$status" -eq 0 ]
  [ "$output" = "$DEFAULT_LINE" ]

  echo "case: line: the compaction cap on a small window"
  run gaia_context_line 200000 300000 50
  [ "$output" = "$(gaia_context_ask_tokens_maximum "$small_compaction")" ]

  echo "case: line: a lowered ask_tokens wins"
  run gaia_context_line 1000000 200000 50
  [ "$output" = "200000" ]

  echo "case: line: a raised compaction point lets the tokens through, and the window share caps"
  run gaia_context_line 1000000 300000 50 867000
  [ "$output" = "300000" ]
  run gaia_context_line 1000000 900000 50 967000
  [ "$output" = "500000" ]

  echo "case: effective_line: no override reads the default cap"
  run gaia_context_effective_line "$MAIN" 1000000
  [ "$status" -eq 0 ]
  [ "$output" = "$DEFAULT_LINE" ]
  run gaia_context_effective_line "$MAIN" 200000
  [ "$output" = "$(gaia_context_ask_tokens_maximum "$small_compaction")" ]

  echo "case: effective_line: an in-range override wins, a raised one clamps, and 0 is off"
  write_settings '{"version":1,"context_checkpoint":{"ask_tokens":200000}}'
  run gaia_context_effective_line "$MAIN" 1000000
  [ "$output" = "200000" ]
  write_settings '{"version":1,"context_checkpoint":{"ask_tokens":900000}}'
  run gaia_context_effective_line "$MAIN" 1000000
  [ "$output" = "$DEFAULT_MAXIMUM" ]
  run gaia_context_effective_line "$MAIN" 1000000 567000
  [ "$output" = "$(gaia_context_ask_tokens_maximum 567000)" ]
  write_settings '{"version":1,"context_checkpoint":{"ask_tokens":0}}'
  run gaia_context_effective_line "$MAIN" 1000000
  [ "$output" = "0" ]

  echo "case: effective_line: the small window's compaction cap applies after the clamp"
  write_settings '{"version":1,"context_checkpoint":{"ask_tokens":250000}}'
  run gaia_context_effective_line "$MAIN" 200000
  [ "$output" = "$(gaia_context_ask_tokens_maximum "$small_compaction")" ]
}

@test "rc 2 on a non-integer or empty argument" {
  echo "case: line: a non-integer or empty argument is rc 2"
  run gaia_context_line abc 300000 50
  [ "$status" -eq 2 ]
  run gaia_context_line 1000000 "" 50
  [ "$status" -eq 2 ]

  echo "case: bands: a bad argument is rc 2"
  run gaia_context_bands 1000000 x
  [ "$status" -eq 2 ]

  echo "case: effective_line: a non-integer window is rc 2"
  run gaia_context_effective_line "$MAIN" abc
  [ "$status" -eq 2 ]
  run gaia_context_effective_line "$MAIN" ""
  [ "$status" -eq 2 ]

  echo "case: band: a bad argument is rc 2"
  run gaia_context_band abc 1000000 300000
  [ "$status" -eq 2 ]
  run gaia_context_band 100 abc 300000
  [ "$status" -eq 2 ]
  run gaia_context_band 100 1000000 ""
  [ "$status" -eq 2 ]
  run gaia_context_band "" 1000000 300000
  [ "$status" -eq 2 ]

  echo "case: summary: a non-integer argument is rc 2 and prints nothing"
  run gaia_context_summary abc 1000000
  [ "$status" -eq 2 ]
  [ -z "$output" ]
  run gaia_context_summary 100 1.5
  [ "$status" -eq 2 ]
  run gaia_context_summary 100 ""
  [ "$status" -eq 2 ]
}

@test "bands per window size" {
  local step small_compaction small_step
  step=$(gaia_context_band_step "$DEFAULT_COMPACTION")
  echo "case: 1M window: fire and skull step down from the compaction point"
  run gaia_context_bands 1000000 "$DEFAULT_LINE"
  [ "$output" = "$((DEFAULT_LINE * 5 / 6)) $DEFAULT_LINE $((DEFAULT_COMPACTION - 2 * step)) $((DEFAULT_COMPACTION - step))" ]

  echo "case: 200K window: the window share anchors yellow"
  small_compaction=$(gaia_context_compaction_from_setting auto 200000)
  small_step=$(gaia_context_band_step "$small_compaction")
  run gaia_context_bands 200000 "$(gaia_context_ask_tokens_maximum "$small_compaction")"
  [ "$output" = "$((200000 * GAIA_CONTEXT_YELLOW_WINDOW_PERCENT / 100)) $(gaia_context_ask_tokens_maximum "$small_compaction") $((small_compaction - 2 * small_step)) $((small_compaction - small_step))" ]

  echo "case: a lowered compaction point shrinks the step and keeps the bands in order"
  local low_compaction low_step low_line
  low_compaction=$(gaia_context_compaction_from_setting 100000 200000)
  low_step=$(gaia_context_band_step "$low_compaction")
  low_line=$(gaia_context_ask_tokens_maximum "$low_compaction")
  [ "$low_step" -lt "$GAIA_CONTEXT_BAND_STEP" ] || return 1
  run gaia_context_bands 200000 "$(gaia_context_line 200000 300000 50 "$low_compaction")" "$low_compaction"
  [ "$output" = "$((low_line * 5 / 6)) $low_line $((low_compaction - 2 * low_step)) $((low_compaction - low_step))" ]

  echo "case: a line past fire lifts fire and skull to it, never below"
  run gaia_context_bands 1000000 500000
  [ "$output" = "$((1000000 * GAIA_CONTEXT_YELLOW_WINDOW_PERCENT / 100)) 500000 500000 500000" ]

  echo "case: yellow sits below red across the range, on a large and a small window"
  local window line yellow red rest
  for window in 1000000 200000; do
    for line in 200000 250000 300000 350000 400000; do
      line=$(gaia_context_line "$window" "$line" "$GAIA_CONTEXT_ASK_WINDOW_PERCENT_DEFAULT")
      read -r yellow red rest <<<"$(gaia_context_bands "$window" "$line")"
      [ "$yellow" -lt "$red" ] || return 1
    done
  done

  echo "case: a zero line (checkpoint off) has no bands"
  run gaia_context_bands 1000000 0
  [ "$status" -eq 1 ]
  [ -z "$output" ]
  run gaia_context_band 500000 1000000 0
  [ "$status" -eq 1 ]
  [ -z "$output" ]
}

# expect_override <label> <settings json, or - for no file> <expected "tokens pct">:
# one row of the override table, each starting from a clean settings location.
expect_override() {
  echo "case: $1"
  rm -f "$MAIN/.gaia/local/protected/checkpoint-override.json" "$(old_override_file)"
  [ "$2" = "-" ] || write_settings "$2"
  run gaia_context_override "$MAIN"
  [ "$output" = "$3" ]
}

# expect_state <label> <settings json, or - for no file> <expected state line>:
# one row of the override table, through the state the warnings key off.
expect_state() {
  echo "case: $1"
  rm -f "$MAIN/.gaia/local/protected/checkpoint-override.json" "$(old_override_file)"
  [ "$2" = "-" ] || write_settings "$2"
  run gaia_context_override_state "$MAIN"
  [ "$output" = "$3" ]
}

@test "override reads: the range, the clamps, off, and invalid" {
  local default="$DEFAULT_LINE" maximum="$DEFAULT_MAXIMUM" minimum="$GAIA_CONTEXT_ASK_TOKENS_MINIMUM"
  expect_override "no file reads the defaults" - "$default 50"
  expect_override "an in-range ask_tokens is honoured" \
    '{"version":1,"context_checkpoint":{"ask_tokens":250000}}' "250000 50"
  expect_override "ask_window_pct is not read" \
    '{"version":1,"context_checkpoint":{"ask_window_pct":20}}' "$default 50"

  expect_state "no file is absent" - "absent $default -"
  expect_state "no context_checkpoint is absent" '{"version":1}' "absent $default -"
  expect_state "no ask_tokens is absent" '{"version":1,"context_checkpoint":{"ask_window_pct":20}}' "absent $default -"
  expect_state "the minimum is accepted" "{\"version\":1,\"context_checkpoint\":{\"ask_tokens\":$minimum}}" "ok $minimum $minimum"
  expect_state "the maximum is accepted" "{\"version\":1,\"context_checkpoint\":{\"ask_tokens\":$maximum}}" "ok $maximum $maximum"
  expect_state "one below the minimum clamps up" "{\"version\":1,\"context_checkpoint\":{\"ask_tokens\":$((minimum - 1))}}" "clamped-low $minimum $((minimum - 1))"
  expect_state "1 clamps up" '{"version":1,"context_checkpoint":{"ask_tokens":1}}' "clamped-low $minimum 1"
  expect_state "one above the maximum clamps down" "{\"version\":1,\"context_checkpoint\":{\"ask_tokens\":$((maximum + 1))}}" "clamped-high $maximum $((maximum + 1))"
  expect_state "0 is off" '{"version":1,"context_checkpoint":{"ask_tokens":0}}' "off 0 0"
  expect_state "a string is invalid" '{"version":1,"context_checkpoint":{"ask_tokens":"abc"}}' "invalid $default -"
  expect_state "a negative is invalid" '{"version":1,"context_checkpoint":{"ask_tokens":-1}}' "invalid $default -"
  expect_state "a fraction is invalid" '{"version":1,"context_checkpoint":{"ask_tokens":1.5}}' "invalid $default -"
  expect_state "version 2 is invalid" '{"version":2,"context_checkpoint":{"ask_tokens":250000}}' "invalid $default -"
  expect_state "bad JSON is invalid" '{not json' "invalid $default -"
  expect_state "two JSON values are invalid" '{"version":1}{"version":1}' "invalid $default -"
  expect_state "a non-object context_checkpoint is invalid" '{"version":1,"context_checkpoint":5}' "invalid $default -"

  echo "case: a compaction point below the minimum's room lowers the minimum to the maximum"
  write_settings '{"version":1,"context_checkpoint":{"ask_tokens":150000}}'
  local small_maximum
  small_maximum=$(gaia_context_ask_tokens_maximum "$(gaia_context_compaction_from_setting auto 200000)")
  run gaia_context_override_state "$MAIN" "$(gaia_context_compaction_from_setting auto 200000)"
  [ "$output" = "clamped-high $small_maximum 150000" ]

  echo "case: with files at both locations only the protected one counts"
  rm -f "$MAIN/.gaia/local/protected/checkpoint-override.json"
  write_old_override '{"version":1,"context_checkpoint":{"ask_tokens":100000}}'
  write_settings '{"version":1,"context_checkpoint":{"ask_tokens":250000}}'
  run gaia_context_override "$MAIN"
  [ "$output" = "250000 50" ]
}

@test "write refuses bad input and a bad session id creates no file" {
  echo "case: write: non-integer tokens or window write nothing"
  run gaia_context_write "$MAIN" "$SESSION_ID" 10 abc 1000000 1700000000
  [ "$status" -ne 0 ]
  run gaia_context_write "$MAIN" "$SESSION_ID" 10 100 1.5 1700000000
  [ "$status" -ne 0 ]
  [ ! -e "$(context_file)" ]

  echo "case: session id: a bad id is refused and creates no file"
  local bad
  for bad in "../../etc" "" "12345678-1234-1234-1234-123456789ab"; do
    run gaia_context_file "$MAIN" "$bad"
    [ "$status" -ne 0 ]
    run gaia_context_write "$MAIN" "$bad" 10 100 1000000 1700000000
    [ "$status" -ne 0 ]
  done
  [ ! -e "$MAIN/.gaia/local/cache" ]
  [ ! -e "$MAIN/.gaia/etc" ]
}

@test "read classifies a reading: fresh, missing, stale, future, unparseable" {
  echo "case: missing is rc 1"
  run gaia_context_read "$MAIN" "$SESSION_ID" 1700000000
  [ "$status" -eq 1 ]
  [ "$output" = "missing" ]

  echo "case: a 31 minute old reading is stale"
  put_context "$(context_json 1 $((1700000000 - 1860)))"
  run gaia_context_read "$MAIN" "$SESSION_ID" 1700000000
  [ "$status" -eq 1 ]
  [ "$output" = "stale" ]

  echo "case: a reading 10 minutes in the future is future"
  put_context "$(context_json 1 $((1700000000 + 600)))"
  run gaia_context_read "$MAIN" "$SESSION_ID" 1700000000
  [ "$status" -eq 1 ]
  [ "$output" = "future" ]

  echo "case: a small clock skew is still fresh"
  put_context "$(context_json 1 $((1700000000 + 30)))"
  run gaia_context_read "$MAIN" "$SESSION_ID" 1700000000
  [ "$status" -eq 0 ]
  [ "$output" = "fresh 100000 1000000" ]

  echo "case: garbage bytes are unparseable"
  put_context 'garbage bytes {{{'
  run gaia_context_read "$MAIN" "$SESSION_ID" 1700000000
  [ "$status" -eq 1 ]
  [ "$output" = "unparseable" ]

  echo "case: version 2 is unparseable"
  put_context "$(context_json 2 1700000000)"
  run gaia_context_read "$MAIN" "$SESSION_ID" 1700000000
  [ "$status" -eq 1 ]
  [ "$output" = "unparseable" ]

  echo "case: a non-integer field is unparseable"
  put_context '{"version":1,"used_tokens":"x","context_window_size":1000000,"written_at":1700000000}'
  run gaia_context_read "$MAIN" "$SESSION_ID" 1700000000
  [ "$status" -eq 1 ]
  [ "$output" = "unparseable" ]
}

@test "sourcing is safe: empty PATH and twice" {
  echo "case: succeeds with an empty PATH and defines every function"
  run env PATH= "$BASH" -c '. "$1"; for function_name in gaia_context_is_session_id gaia_context_file gaia_context_override gaia_context_override_state gaia_context_line gaia_context_bands gaia_context_write gaia_context_read gaia_context_effective_line gaia_context_band gaia_context_summary gaia_context_compaction_setting_tokens gaia_context_compaction_from_setting gaia_context_compaction_point gaia_context_band_step gaia_context_ask_tokens_maximum gaia_context_session_compaction; do [ "$(type -t "$function_name")" = function ] || exit 1; done' _ "$REPO_ROOT/.gaia/scripts/context-checkpoint-lib.sh"
  [ "$status" -eq 0 ]

  echo "case: double sourcing is harmless"
  run "$BASH" -c '. "$1"; . "$1"; echo "$GAIA_CONTEXT_UNIT_ROUNDS"' _ "$REPO_ROOT/.gaia/scripts/context-checkpoint-lib.sh"
  [ "$status" -eq 0 ]
  [ "$output" = "3" ]
}

@test "band: 200k window edges, an override at the minimum, and off" {
  local yellow red fire skull
  echo "case: 200k window edges with no override"
  read -r yellow red fire skull <<<"$(gaia_context_bands 200000 "$(gaia_context_effective_line "$MAIN" 200000)")"
  expect_edges 200000 "$yellow" "$red" "$fire" "$skull"
  [ "$skull" -lt "$(gaia_context_compaction_from_setting auto 200000)" ] || return 1

  echo "case: an override at the minimum keeps yellow below red, and fire and skull stay at the compaction steps"
  write_settings "{\"version\":1,\"context_checkpoint\":{\"ask_tokens\":$GAIA_CONTEXT_ASK_TOKENS_MINIMUM}}"
  read -r yellow red fire skull <<<"$(gaia_context_bands 1000000 "$(gaia_context_effective_line "$MAIN" 1000000)")"
  [ "$red" = "$GAIA_CONTEXT_ASK_TOKENS_MINIMUM" ]
  expect_edges 1000000 "$yellow" "$red" "$fire" "$skull"

  echo "case: a stored compaction point moves fire and skull"
  read -r yellow red fire skull <<<"$(gaia_context_bands 1000000 "$(gaia_context_effective_line "$MAIN" 1000000 567000)" 567000)"
  expect_edges 1000000 "$yellow" "$red" "$fire" "$skull" 567000
  [ "$skull" = "$((567000 - $(gaia_context_band_step 567000)))" ]

  echo "case: off has no band at any reading"
  write_settings '{"version":1,"context_checkpoint":{"ask_tokens":0}}'
  run band_at 900000 1000000
  [ "$status" -eq 1 ]
  [ -z "$output" ]
}

@test "summary text reads against the setting, else the window, and a zero window is unavailable" {
  echo "case: with a setting, the percentage and the denominator are the setting's"
  run gaia_context_summary 204300 1000000 400000
  [ "$status" -eq 0 ]
  [ "$output" = "Context 51% (204k of 400k)" ]
  run gaia_context_summary 204300 1000000 600000
  [ "$output" = "Context 34% (204k of 600k)" ]

  echo "case: with no setting, the window stands in and says so"
  run gaia_context_summary 204300 1000000
  [ "$status" -eq 0 ]
  [ "$output" = "Context 20% (204k of 1000k window)" ]
  run gaia_context_summary 12345 200000
  [ "$output" = "Context 6% (12k of 200k window)" ]

  echo "case: a setting that is not a positive whole number is rc 2 and prints nothing"
  for setting in 0 abc 1.5 -400000; do
    run gaia_context_summary 204300 1000000 "$setting"
    [ "$status" -eq 2 ]
    [ -z "$output" ]
  done

  echo "case: a zero window prints unavailable"
  run gaia_context_summary 100 0
  [ "$status" -eq 0 ]
  [ "$output" = "Context unavailable" ]
}
