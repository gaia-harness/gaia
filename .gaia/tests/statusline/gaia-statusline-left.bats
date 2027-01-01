#!/usr/bin/env bats

# Tests for the default left side of .gaia/statusline/gaia-statusline.sh
# (sourced sibling gaia-statusline-left.sh): project, branch with a linked-worktree
# marker, model and effort, and a 10-cell context bar colored from the shared
# threshold lib's bands. A user global statusLine.command still wins.
#
# The bar color is asserted on the ANSI code that immediately precedes the
# 10-cell bar (green 32, yellow 33, red 31), and the fire and skull markers on
# their glyphs.

setup() {
  STATUSLINE_SOURCE=$(cd "$BATS_TEST_DIRNAME/../../statusline" && pwd)
  SCRIPTS_SOURCE=$(cd "$BATS_TEST_DIRNAME/../../scripts" && pwd)
  SESSION_ID="0a1b2c3d-1111-4222-8333-444455556666"

  MAIN=$(mktemp -d -t gaia-left-main-XXXXXX)
  git -C "$MAIN" init --quiet --initial-branch=main
  git -C "$MAIN" config user.email "test@example.com"
  git -C "$MAIN" config user.name "Test"
  git -C "$MAIN" config commit.gpgsign false
  mkdir -p "$MAIN/.gaia/statusline" "$MAIN/.gaia/scripts" "$MAIN/.gaia/local/protected"
  cp "$STATUSLINE_SOURCE"/*.sh "$MAIN/.gaia/statusline/"
  cp "$SCRIPTS_SOURCE/main-root-lib.sh" "$SCRIPTS_SOURCE/context-checkpoint-lib.sh" "$SCRIPTS_SOURCE/session-id-lib.sh" "$SCRIPTS_SOURCE/rate-limits-lib.sh" "$SCRIPTS_SOURCE/rate-limits-programs-lib.sh" "$MAIN/.gaia/scripts/"
  echo x >"$MAIN/README.md"
  git -C "$MAIN" add -A
  git -C "$MAIN" commit --quiet -m init
  printf '{"completed_at":"2026-01-01T00:00:00Z"}' >"$MAIN/.gaia/local/setup-state.json"
  WORKTREE="${MAIN}-wt"
  TEMPORARY_HOME=$(mktemp -d -t gaia-left-home-XXXXXX)
  ESCAPE_CHARACTER=$'\033'
}

teardown() {
  [ -n "${MAIN:-}" ] && rm -rf "$MAIN" "${MAIN}-wt" || true
  [ -n "${TEMPORARY_HOME:-}" ] && rm -rf "$TEMPORARY_HOME" || true
  return 0
}

# render_at <cwd> <used_tokens> <window>: the percentage is <used_tokens> over
# the auto-compact setting the lib resolves for this render, so the
# statusline's percentage fallback (no transcript) writes <used_tokens> exactly.
render_at() {
  local cwd="$1" tokens="$2" window="$3" model_id="${MODEL_ID:-claude-opus-5-5}" setting json
  setting=$(env -u CLAUDE_CODE_AUTO_COMPACT_WINDOW -u CLAUDE_CONFIG_DIR HOME="$TEMPORARY_HOME" bash -c '. "$1"; gaia_context_compaction_setting "$2" "$3" "$4"' _ "$SCRIPTS_SOURCE/context-checkpoint-lib.sh" "$window" "$model_id" "$cwd") || return 1
  json=$(jq -n --arg current_directory "$cwd" --arg session_id "$SESSION_ID" --argjson tokens "$tokens" --argjson window "$window" --argjson setting "$setting" \
    --arg model_id "$model_id" \
    '{session_id: $session_id, workspace: {current_dir: $current_directory}, cwd: $current_directory, model: {display_name: "Claude Opus", id: $model_id}, effort: {level: "xhigh"},
      context_window: {used_percentage: ($tokens / $setting * 100), context_window_size: $window}}')
  PAYLOAD="$json" run env -u CLAUDE_CODE_AUTO_COMPACT_WINDOW -u CLAUDE_CONFIG_DIR HOME="$TEMPORARY_HOME" COLUMNS=300 bash -c "printf '%s' \"\$PAYLOAD\" | bash '$MAIN/.gaia/statusline/gaia-statusline.sh'"
}

# expect_bar_edges <window> <line> [<compaction_tokens>]: one below and at each
# of the lib's thresholds for that line draws the band below and the band
# itself. The lib is sourced in a child bash so the test's own state stays clean.
expect_bar_edges() {
  local window="$1" yellow red fire skull
  read -r yellow red fire skull <<<"$(bash -c '. "$1"; gaia_context_bands "$2" "$3" "$4"' _ "$SCRIPTS_SOURCE/context-checkpoint-lib.sh" "$window" "$2" "${3:-}")"
  [ -n "$skull" ] || { echo "no bands for window=$window line=$2"; return 1; }
  expect_band "$window" "$((yellow - 1))" green none || return 1
  expect_band "$window" "$yellow" yellow none || return 1
  expect_band "$window" "$((red - 1))" yellow none || return 1
  expect_band "$window" "$red" red none || return 1
  expect_band "$window" "$((fire - 1))" red none || return 1
  expect_band "$window" "$fire" red fire || return 1
  expect_band "$window" "$((skull - 1))" red fire || return 1
  expect_band "$window" "$skull" red skull
}

# library <function> <arguments...>: one lib function's output.
library() {
  bash -c '. "$1"; shift; "$@"' _ "$SCRIPTS_SOURCE/context-checkpoint-lib.sh" "$@"
}

# The color digit (1, 2 or 3 of 31/32/33) immediately before the 10-cell bar.
bar_color() {
  local bar_pattern="${ESCAPE_CHARACTER}\[01;3([123])m(▓|░){10}"
  [[ $output =~ $bar_pattern ]] || { echo "no 10-cell bar in: $output"; return 1; }
  printf '%s' "${BASH_REMATCH[1]}"
}

# expect_band <window> <tokens> <green|yellow|red> <none|fire|skull>
expect_band() {
  local window="$1" tokens="$2" want_color="$3" want_marker="$4" code got
  case "$want_color" in green) code=2 ;; yellow) code=3 ;; red) code=1 ;; esac
  render_at "$MAIN" "$tokens" "$window"
  [ "$status" -eq 0 ] || { echo "status $status"; return 1; }
  got=$(bar_color) || return 1
  [ "$got" = "$code" ] || { echo "window=$window tokens=$tokens: color digit $got, want $code ($want_color)"; return 1; }
  case "$want_marker" in
    none) { grep -qF "🔥" <<<"$output" || grep -qF "💀" <<<"$output"; } && { echo "window=$window tokens=$tokens: unexpected marker"; return 1; } ;;
    fire) grep -qF "🔥" <<<"$output" || { echo "window=$window tokens=$tokens: no fire marker"; return 1; } ;;
    skull) grep -qF "💀" <<<"$output" || { echo "window=$window tokens=$tokens: no skull marker"; return 1; } ;;
  esac
  return 0
}

@test "UAT-018: from a linked worktree the default left side names the main project, the marked branch, model and effort, and a 10-cell bar with a percent" {
  git -C "$MAIN" worktree add --quiet "$WORKTREE" -b feature
  # 100000 of the 1M window's auto setting, 400000, is the 25% shown.
  render_at "$WORKTREE" 100000 1000000
  [ "$status" -eq 0 ]
  grep -qF "$(basename "$MAIN")" <<<"$output"
  grep -qF "🌳 feature" <<<"$output"
  grep -qF "Opus (XHigh)" <<<"$output"
  grep -qF " 25%" <<<"$output"
  bar_color >/dev/null
  # The worktree's own folder name must not be the project shown.
  grep -qF "$(basename "$WORKTREE")" <<<"$output" && return 1
  true
}

@test "the main checkout shows its branch with no worktree marker" {
  render_at "$MAIN" 250000 1000000
  [ "$status" -eq 0 ]
  grep -qF "main" <<<"$output"
  grep -qF "🌳" <<<"$output" && return 1
  true
}

# user_left_with_choice <settings.json content|-> : a global statusLine.command
# that prints USERLEFT, plus the main checkout's opt-ins file (- writes none).
user_left_with_choice() {
  mkdir -p "$TEMPORARY_HOME/.claude"
  printf '{"statusLine":{"type":"command","command":"printf USERLEFT"}}' >"$TEMPORARY_HOME/.claude/settings.json"
  [ "$1" = "-" ] || printf '%s' "$1" >"$MAIN/.gaia/local/settings.json"
}

assert_gaia_left() {
  grep -qF "USERLEFT" <<<"$output" && { echo "user left side drawn: $output"; return 1; }
  grep -qF "$(basename "$MAIN")" <<<"$output" || { echo "no GAIA left side: $output"; return 1; }
  grep -qE "(▓|░){10}" <<<"$output" || { echo "no bar: $output"; return 1; }
}

assert_user_left() {
  grep -qF "USERLEFT" <<<"$output" || { echo "user left side missing: $output"; return 1; }
  grep -qE "(▓|░){10}" <<<"$output" && { echo "GAIA bar drawn: $output"; return 1; }
  true
}

# choice_case <label> <opt-ins content|-> <cwd> <gaia|user>: one render of a
# global statusLine.command that prints USERLEFT against the given opt-ins file
# (- removes it), asserting which left side is drawn.
choice_case() {
  echo "case: $1"
  rm -f "$MAIN/.gaia/local/settings.json"
  user_left_with_choice "$2"
  render_at "$3" 250000 1000000
  [ "$status" -eq 0 ]
  "assert_${4}_left"
}

@test "the left-side choice: a global command replaces the default, statusline.left gaia, user, missing and malformed" {
  git -C "$MAIN" worktree add --quiet "$WORKTREE" -b feature
  choice_case "UAT-018: a user global statusLine.command replaces the default left side" - "$MAIN" user
  grep -qF "$(basename "$MAIN")" <<<"$output" && return 1
  choice_case "left choice gaia: statusline.left gaia draws GAIA's left side over a global statusLine.command" '{"version":1,"statusline":{"left":"gaia"}}' "$MAIN" gaia
  choice_case "left choice gaia: a linked worktree reads the main checkout's choice" '{"version":1,"statusline":{"left":"gaia"}}' "$WORKTREE" gaia
  choice_case "left choice user: statusline.left user keeps the global statusLine.command" '{"version":1,"statusline":{"left":"user"}}' "$MAIN" user
  choice_case "left choice missing: no opt-ins file keeps the global statusLine.command" - "$MAIN" user
  choice_case "left choice missing: an opt-ins file with no statusline.left keeps the global statusLine.command" '{"version":1}' "$MAIN" user
  choice_case "left choice malformed: a version-less file reads as missing" '{"statusline":{"left":"gaia"}}' "$MAIN" user
  choice_case "left choice malformed: invalid JSON reads as missing" '{"version":1,"statusline":{"left":"gaia"' "$MAIN" user
  choice_case "left choice malformed: an unknown left value reads as missing" '{"version":1,"statusline":{"left":"GAIA"}}' "$MAIN" user
}

@test "last resort: when the default left side cannot render, the bare label does" {
  rm "$MAIN/.gaia/statusline/gaia-statusline-left.sh"
  render_at "$MAIN" 250000 1000000
  [ "$status" -eq 0 ]
  grep -qF "Claude Code" <<<"$output"
}

@test "a payload with no context_window renders the left side without a bar" {
  PAYLOAD=$(jq -n --arg current_directory "$MAIN" '{workspace: {current_dir: $current_directory}, model: {display_name: "Claude Opus"}}') \
    run env HOME="$TEMPORARY_HOME" COLUMNS=300 bash -c "printf '%s' \"\$PAYLOAD\" | bash '$MAIN/.gaia/statusline/gaia-statusline.sh'"
  [ "$status" -eq 0 ]
  grep -qF "Opus" <<<"$output"
  grep -qE "(▓|░){10}" <<<"$output" && return 1
  true
}

# render_usage <rate_limits JSON, or - for no key>: a full payload with the given
# rate_limits value, printed with its ANSI escapes stripped into PLAIN_OUTPUT.
render_usage() {
  local rate_limits="$1" json
  # Each call stands for one session: start from no stored readings.
  rm -rf "$MAIN/.gaia/local/cache/shared/rate-limits"
  json=$(jq -n --arg current_directory "$MAIN" --arg session_id "$SESSION_ID" \
    '{session_id: $session_id, workspace: {current_dir: $current_directory}, model: {display_name: "Claude Opus"}, effort: {level: "xhigh"},
      context_window: {used_percentage: 21, context_window_size: 1000000}}')
  [ "$rate_limits" = "-" ] || json=$(jq --argjson rate_limits "$rate_limits" '. + {rate_limits: $rate_limits}' <<<"$json")
  PAYLOAD="$json" run env -u CLAUDE_CODE_SESSION_ID -u CLAUDE_CONFIG_DIR HOME="$TEMPORARY_HOME" COLUMNS=300 bash -c "printf '%s' \"\$PAYLOAD\" | bash '$MAIN/.gaia/statusline/gaia-statusline.sh'"
  PLAIN_OUTPUT=$(sed "s/${ESCAPE_CHARACTER}\[[0-9;]*m//g" <<<"$output")
}

# expect_usage_color <percentage> <31|32|33>: the ANSI color right before the
# 5-hour percentage.
expect_usage_color() {
  render_usage "{\"five_hour\":{\"used_percentage\":$1}}"
  [ "$status" -eq 0 ] || { echo "status $status"; return 1; }
  grep -qF "🕔 ${ESCAPE_CHARACTER}[01;$2m$1%" <<<"$output" || { echo "percentage $1: no color $2 in: $output"; return 1; }
}

@test "usage windows render by presence and type: both, one, zero, absent, wrong-typed" {
  echo "case: both render after the context bar, rounded and divided like every other segment"
  render_usage '{"five_hour":{"used_percentage":23.5},"seven_day":{"used_percentage":41.2}}'
  [ "$status" -eq 0 ]
  grep -qF "21% │ 🕔 24% │ 📅 41%" <<<"$PLAIN_OUTPUT"
  echo "case: only the 7-day window renders when the 5-hour window is absent"
  render_usage '{"seven_day":{"used_percentage":41}}'
  [ "$status" -eq 0 ]
  grep -qF "21% │ 📅 41%" <<<"$PLAIN_OUTPUT"
  grep -qF "🕔" <<<"$PLAIN_OUTPUT" && return 1
  echo "case: only the 5-hour window renders when the 7-day window is absent"
  render_usage '{"five_hour":{"used_percentage":23}}'
  [ "$status" -eq 0 ]
  grep -qF "21% │ 🕔 23%" <<<"$PLAIN_OUTPUT"
  grep -qF "📅" <<<"$PLAIN_OUTPUT" && return 1
  echo "case: a real 0% renders rather than reading as absent"
  render_usage '{"five_hour":{"used_percentage":0}}'
  [ "$status" -eq 0 ]
  grep -qF "🕔 0%" <<<"$PLAIN_OUTPUT"
  echo "case: a payload with no rate_limits renders no usage segment and keeps the rest"
  render_usage -
  [ "$status" -eq 0 ]
  grep -qF "Opus (XHigh)" <<<"$PLAIN_OUTPUT"
  grep -qF "21%" <<<"$PLAIN_OUTPUT"
  grep -qE "🕔|📅" <<<"$PLAIN_OUTPUT" && return 1
  local malformed
  for malformed in '"soon"' '{"five_hour":"soon"}' '{"five_hour":{"used_percentage":"23"}}' '{"five_hour":{"used_percentage":-1}}'; do
    echo "case: wrong-typed value $malformed drops the window and never takes the other fields down"
    render_usage "$malformed"
    [ "$status" -eq 0 ] || { echo "$malformed: status $status"; return 1; }
    grep -qF "Opus (XHigh)" <<<"$PLAIN_OUTPUT" || { echo "$malformed: other fields lost: $PLAIN_OUTPUT"; return 1; }
    grep -qF "🕔" <<<"$PLAIN_OUTPUT" && { echo "$malformed: window rendered: $PLAIN_OUTPUT"; return 1; }
  done
  true
}

@test "usage windows: the color bands change at their edges" {
  expect_usage_color 74 32
  expect_usage_color 75 33
  expect_usage_color 89 33
  expect_usage_color 90 31
}

@test "usage windows: reset countdown shows by color and reset time" {
  local now
  now=$(date +%s)
  # Each offset sits mid-minute, so the run has about 30 seconds before it
  # crosses a rounding edge.
  echo "case: the 5-hour window shows its reset countdown from yellow, the 7-day window only from red"
  render_usage "{\"five_hour\":{\"used_percentage\":92,\"resets_at\":$((now + 3690))}}"
  grep -qF "🕔 92% (1h2m)" <<<"$PLAIN_OUTPUT" || { echo "hours: $PLAIN_OUTPUT"; return 1; }
  render_usage "{\"five_hour\":{\"used_percentage\":92,\"resets_at\":$((now + 690))}}"
  grep -qF "🕔 92% (12m)" <<<"$PLAIN_OUTPUT" || { echo "minutes: $PLAIN_OUTPUT"; return 1; }
  render_usage "{\"seven_day\":{\"used_percentage\":92,\"resets_at\":$((now + 187230))}}"
  grep -qF "📅 92% (2d4h)" <<<"$PLAIN_OUTPUT" || { echo "days: $PLAIN_OUTPUT"; return 1; }
  render_usage "{\"five_hour\":{\"used_percentage\":80,\"resets_at\":$((now + 3690))}}"
  grep -qF "🕔 80% (1h2m)" <<<"$PLAIN_OUTPUT" || { echo "5h yellow: $PLAIN_OUTPUT"; return 1; }
  render_usage "{\"five_hour\":{\"used_percentage\":74,\"resets_at\":$((now + 3690))}}"
  grep -qF "🕔 74% (" <<<"$PLAIN_OUTPUT" && { echo "5h green countdown: $PLAIN_OUTPUT"; return 1; }
  render_usage "{\"seven_day\":{\"used_percentage\":80,\"resets_at\":$((now + 187230))}}"
  grep -qF "📅 80% (" <<<"$PLAIN_OUTPUT" && { echo "7d yellow countdown: $PLAIN_OUTPUT"; return 1; }
  echo "case: a red window with a past or missing reset time shows no countdown"
  render_usage "{\"five_hour\":{\"used_percentage\":92,\"resets_at\":$((now - 60))}}"
  grep -qF "🕔 reset" <<<"$PLAIN_OUTPUT" || { echo "past: $PLAIN_OUTPUT"; return 1; }
  grep -qF "🕔 reset (" <<<"$PLAIN_OUTPUT" && { echo "past countdown: $PLAIN_OUTPUT"; return 1; }
  grep -qF "🕔 92%" <<<"$PLAIN_OUTPUT" && { echo "past percentage: $PLAIN_OUTPUT"; return 1; }
  render_usage '{"five_hour":{"used_percentage":92}}'
  grep -qF "🕔 92%" <<<"$PLAIN_OUTPUT" || { echo "missing: $PLAIN_OUTPUT"; return 1; }
  grep -qF "🕔 92% (" <<<"$PLAIN_OUTPUT" && { echo "missing countdown: $PLAIN_OUTPUT"; return 1; }
  true
}

@test "context bar band edges by window and ask_tokens override" {
  local default_line small_line maximum yellow red rest
  default_line=$(library gaia_context_line 1000000 300000 50)
  small_line=$(library gaia_context_line 200000 300000 50)
  maximum=$(library gaia_context_ask_tokens_maximum "$(library gaia_context_compaction_from_setting auto 1000000)")
  echo "case: UAT-022 1M window band edges with no override"
  expect_bar_edges 1000000 "$default_line"
  echo "case: UAT-022 200k window band edges with no override"
  expect_bar_edges 200000 "$small_line"
  echo "case: an override at the retired location leaves the band at the default"
  printf '{"version":1,"context_checkpoint":{"ask_tokens":200000}}' >"$MAIN/.gaia/local/checkpoint-override.json"
  expect_band 1000000 "$default_line" red none
  expect_band 1000000 "$((default_line - 1))" yellow none
  local override_file="$MAIN/.gaia/local/protected/checkpoint-override.json"
  echo "case: UAT-019 an ask_tokens at the minimum moves the red edge and keeps yellow first, with no marker"
  printf '{"version":1,"context_checkpoint":{"ask_tokens":200000}}' >"$override_file"
  expect_bar_edges 1000000 200000
  grep -qF "⚠ override" <<<"$output" && { echo "unexpected override marker"; return 1; }
  echo "case: UAT-019 an ask_tokens above the maximum clamps to it and shows the marker"
  printf '{"version":1,"context_checkpoint":{"ask_tokens":600000}}' >"$override_file"
  read -r yellow red rest <<<"$(library gaia_context_bands 1000000 "$maximum")"
  expect_band 1000000 "$((red - 1))" yellow none
  expect_band 1000000 "$red" red none
  grep -qF "⚠ override" <<<"$output" || { echo "no override marker"; return 1; }
  echo "case: a raised /autocompact setting lifts the maximum, so the same override draws clean at the higher line"
  printf '{"version":1,"context_checkpoint":{"ask_tokens":450000}}' >"$override_file"
  mkdir -p "$TEMPORARY_HOME/.claude"
  printf '%s' '{"modelSettings":{"claude-opus-5-5":{"autoCompactWindow":800000}}}' >"$TEMPORARY_HOME/.claude/settings.json"
  expect_bar_edges 1000000 450000 "$(library gaia_context_compaction_from_setting 800000 1000000)"
  grep -qF "⚠ override" <<<"$output" && { echo "unexpected override marker"; return 1; }
  jq -e --argjson compaction "$(library gaia_context_compaction_from_setting 800000 1000000)" '.compaction_tokens == $compaction' "$MAIN/.gaia/local/cache/shared/context/$SESSION_ID.json" >/dev/null || { echo "reading lacks the compaction point"; return 1; }
  rm -f "$TEMPORARY_HOME/.claude/settings.json"
  echo "case: UAT-019 a non-integer ask_tokens reads as the default and shows the marker"
  printf '{"version":1,"context_checkpoint":{"ask_tokens":"abc"}}' >"$override_file"
  expect_band 1000000 "$((default_line - 1))" yellow none
  expect_band 1000000 "$default_line" red none
  grep -qF "⚠ override" <<<"$output" || { echo "no override marker"; return 1; }
  echo "case: an ask_tokens of 0 (checkpoint off) draws no bands at any reading"
  printf '{"version":1,"context_checkpoint":{"ask_tokens":0}}' >"$override_file"
  expect_band 1000000 900000 green none
  grep -qF "⚠ override" <<<"$output" && { echo "unexpected override marker"; return 1; }
  true
}

