#!/usr/bin/env bats

# The usage message of .claude/skills/gaia-mod: when it shows, what an answer
# to it does, and /gaia-limits. The pause at 99% and the start after the reset
# are in usage-pause.bats.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   .gaia/scripts/bats5.sh .gaia/tests/hooks/usage-message.bats < /dev/null

bats_require_minimum_version 1.5.0

# shellcheck source=../helpers/usage-message-fixture.sh
. "$BATS_TEST_DIRNAME/../helpers/usage-message-fixture.sh"

@test "at its red percentage a window shows the message, and nothing else changes the area" {
  play "$(five_hour 90.4)" "$DRAW" '{"draw":{"surface":"terminal"}}' '{"draw":{"surface":"desktop","hasSurvey":true}}'
  expect "case: at red, in an app, in a terminal and during a survey" "${MESSAGE/91/90}
${MESSAGE/91/90}
engine" || return 1
  play "$(five_hour 89.4)" "$DRAW"
  expect "case: under red" engine || return 1
  play "$(measure)" "$DRAW"
  expect "case: no window reported" engine || return 1
  play "$(measure "$(window five_hour 92 "$RESET")" "$(window seven_day 91 "$TUESDAY")")" "$DRAW"
  expect "case: both at red names the one that resets last, with its day" "column | column | error(You've used 91% of your 7-day limit.) At 99%, Claude will save its work and pause until Tuesday 01:00. | $BUTTONS" || return 1
  play "$(five_hour 91)" "$PAST_RESET" "$DRAW"
  expect "case: after the reset" engine || return 1
  mv "$MAIN/.gaia/scripts/autonomy-lib.sh" "$TEMPORARY_DIRECTORY/away"
  play "$(five_hour 99)" "$DRAW" "$TOOL"
  expect "case: the percentages cannot be read" "engine
-"
}

@test "the nudges show only when the usage message does not" {
  mkdir -p "$MAIN/.gaia/local/debt"
  printf '{"completed_at":"2026-01-01T00:00:00Z"}' >"$MAIN/.gaia/local/setup-state.json"
  printf '{"openCount":5}' >"$MAIN/.gaia/local/debt/count.json"
  play "$TURN_END" "$DRAW" "$(five_hour 91)" "$DRAW" '{"press":"go-on"}' "$DRAW"
  [ "$(grep -v '^$' <<<"$output")" = "wrap | [🐛 /gaia-debt (5)]
$MESSAGE
wrap | [🐛 /gaia-debt (5)]" ] || { echo "$output"; return 1; }
}

@test "the person sets the percentages with /gaia-limits, and nobody else can" {
  local origin typed
  mkdir -p "${LEVELS_FILE%/*}"
  printf '{"enabled":false,"expires_at":"2026-01-01T00:00:00Z","may_merge":false}' >"$LEVELS_FILE"
  play '{"limits":""}' '{"limits":"5-hour 70% 85%"}' "$(five_hour 85)" "$DRAW"
  [ "$(grep -v '^Yellow\|^To change' <<<"$output")" = "5-hour: yellow from 75%, red from 90%
7-day: yellow from 75%, red from 90%
5-hour: yellow from 70%, red from 85%
7-day: yellow from 75%, red from 90%
${MESSAGE/91/85}" ] || { echo "$output"; return 1; }
  [ "$(jq -cS . "$LEVELS_FILE")" = '{"enabled":false,"expires_at":"2026-01-01T00:00:00Z","may_merge":false,"usage_line_five_hour":85,"usage_yellow_five_hour":70}' ] || { cat "$LEVELS_FILE"; return 1; }
  cp "$LEVELS_FILE" "$TEMPORARY_DIRECTORY/before"
  for origin in plugin peer task-notification unclassified; do
    play '{"limits":"5-hour 10 20","origin":"'"$origin"'"}'
    expect "case: $origin" "Only the person can run /gaia-limits." || return 1
  done
  for typed in '5-hour 70' '5-hour 0 90' '5-hour 70 101' 'hour 70 90' '5-hour 70 90 95'; do
    play '{"limits":"'"$typed"'"}'
    expect_line "case: $typed" 1 'Nothing changed.*' || return 1
  done
  cmp "$LEVELS_FILE" "$TEMPORARY_DIRECTORY/before"
}

# bats test_tags=protected
@test "/gaia-limits changes no percentage in a session without a screen" {
  play '{"event":"turn.start","surfaces":[]}' '{"limits":"5-hour 10 20"}' '{"limits":"5-hour 10 20","origin":"sdk"}' '{"limits":""}'
  expect_line "case: typed" 1 'Nothing changed:*' || return 1
  expect_line "case: from an app" 2 'Nothing changed:*' || return 1
  expect_line "case: showing them works" 3 '5-hour: yellow from 75%, red from 90%' || return 1
  [ ! -e "$LEVELS_FILE" ] || { cat "$LEVELS_FILE"; return 1; }
  play '{"limits":"5-hour 10 20","origin":"sdk"}'
  expect_line "case: an app with a screen" 1 '5-hour: yellow from 10%, red from 20%'
}

@test "Claude says once per window that the message is there, in the agreed words" {
  play "$(five_hour 91)" "$TOOL" "$TOOL" "$(measure "$(window five_hour 92 "$RESET")" "$(window seven_day 91 "$TUESDAY")")" "$TOOL" "$TOOL"
  expect_line "case: the first tool call" 1 "*\"Your 5-hour limit is at 91%. At 99%, I'll save my work and pause until 15:51. To change that, write: save and stop now, or don't pause.\"*" || return 1
  expect_line "case: the second" 2 - || return 1
  expect_line "case: the other window" 3 "*\"Your 7-day limit is at 91%. At 99%, I'll save my work and pause until Tuesday 01:00.*" || return 1
  expect_line "case: after it" 4 - || return 1
  play "$(five_hour 91)" '{"tool":"Bash","input":{"agentId":"a1"}}' '{"prompt":"peer"}'
  expect_line "case: a subagent's tool call carries nothing" 1 - || return 1
  expect_line "case: with no tool call left, the next turn says it" 2 '*"Your 5-hour limit is at 91%.*'
}

@test "Keep going takes the message away until the window resets, and the pause stays" {
  local answer next_window
  next_window="$(measure "$(window five_hour 91 2026-11-23T20:51:00Z)")"
  for answer in '{"press":"go-on"}' '{"answer":"keep_going"}'; do
    play "$(five_hour 91)" "$TOOL" "$DRAW" "$answer" "$DRAW" "$(five_hour 99)" "$DRAW" "$TOOL" "$PAST_RESET" "$next_window" "$DRAW"
    [ "$(grep -c "You've used" <<<"$output")" -eq 2 ] || { echo "$answer: $output"; return 1; }
    [ "$(grep -c 'Pause now' <<<"$output")" -eq 1 ] || { echo "$answer: $output"; return 1; }
    [ "$(tail -1 <<<"$output")" = "${MESSAGE/15:51/20:51}" ] || { echo "$answer: $output"; return 1; }
  done
}

@test "a figure that falls under yellow before the reset starts the window over" {
  play "$TURN_START" "$(five_hour 99)" "$TOOL" "$TURN_END" '{"prompt":"composer"}' "$(five_hour 20)" "$(five_hour 99)" "$TOOL"
  expect_line "the first pause" 1 '*Pause now*' || return 1
  expect_line "a second one" 3 '*Pause now*' || return 1

  echo "case: a window does not start over while its pause stands"
  play "$TURN_START" "$(five_hour 99)" "$TOOL" "$TURN_END" "$(five_hour 20)" "$(five_hour 91)" "$DRAW"
  expect_line "no message" 2 engine || return 1

  echo "case: Keep going hides the message only until then"
  play "$(five_hour 91)" "$DRAW" '{"press":"go-on"}' "$(five_hour 80)" "$(five_hour 91)" "$DRAW" \
    "$(five_hour 20)" "$(five_hour 91)" "$DRAW"
  [ "$(grep -v '^$' <<<"$output")" = "$MESSAGE
engine
$MESSAGE" ] || { echo "$output"; return 1; }

  echo "case: no pause holds until the reset all the same"
  play "$(five_hour 91)" "$TOOL" '{"answer":"do_not_pause"}' "$(five_hour 20)" "$(five_hour 99)" "$TOOL"
  expect_line "no pause" 3 -
}

@test "after a typed answer that asks for no pause there is none until the window resets" {
  play "$(five_hour 91)" "$TOOL" '{"answer":"do_not_pause"}' "$DRAW" "$(five_hour 100)" "$TOOL" "$DRAW" "$PAST_RESET" "$SENT" \
    "$(measure "$(window five_hour 99 2026-11-23T20:51:00Z)")" "$TOOL"
  expect_line "the answer" 2 'Recorded: no pause*' || return 1
  [ "$(sed -n '3,6p' <<<"$output")" = "engine
-
engine
-" ] || { echo "$output"; return 1; }
  expect_line "the next window" 7 '*Pause now*until 20:51:*'
}

@test "no pause, asked for while every window is under red, holds" {
  local next_window=2026-11-23T20:51:00Z
  play "$(five_hour 91)" "$TOOL" "$PAST_RESET" "$(measure "$(window five_hour 50 "$next_window")")" \
    '{"answer":"do_not_pause"}' "$(measure "$(window five_hour 99 "$next_window")")" "$TOOL"
  expect_line "the answer" 2 'Recorded: no pause*' || return 1
  expect_line "no pause" 3 - || return 1
  play "$(five_hour 91)" "$TOOL" "$PAST_RESET" '{"answer":"do_not_pause"}'
  expect_line "case: no window to keep it for" 2 'Nothing was recorded:*'
}

@test "Keep going written to a paused session promises no second pause" {
  play "$TURN_START" "$(five_hour 91)" "$TOOL" "$(five_hour 99)" "$TOOL" "$TURN_END" '{"prompt":"composer"}' '{"answer":"keep_going"}'
  expect_line "the answer" 4 "*There is no further pause unless this limit's figure falls and climbs again before it resets."
}

@test "Keep going answered while a pause is pending does not take the pause back" {
  play "$TURN_START" "$(five_hour 91)" "$TOOL" "$(five_hour 99)" "$TURN_END" '{"prompt":"composer"}' '{"answer":"keep_going"}'
  expect_line "the pause comes with the prompt" 2 '*Pause now*' || return 1
  expect_line "the answer" 3 'Recorded: the message is gone. You still pause now, as you were told.'
}

@test "a window that reaches red under another's message is said in the chat too" {
  play "$(measure "$(window seven_day 91 "$TUESDAY")")" "$TOOL" \
    "$(measure "$(window five_hour 98 "$RESET")" "$(window seven_day 91 "$TUESDAY")")" "$TOOL" "$TOOL"
  expect_line "the 7-day window" 1 '*"Your 7-day limit is at 91%.*' || return 1
  expect_line "the 5-hour window" 2 "*\"Your 5-hour limit is at 98%. At 99%, I'll save my work and pause until 15:51.*" || return 1
  expect_line "each once" 3 -
}

@test "tool calls that end together say the usage line once" {
  play "$(five_hour 91)" '{"tool":"Bash","parallel":2}'
  expect_line "the first" 1 '*"Your 5-hour limit is at 91%.*' || return 1
  expect_line "the second" 2 -
}

@test "/gaia-limits says when the percentages it saved do not count" {
  mkdir -p "${LEVELS_FILE%/*}"
  printf '{"note":"x"}' >"$LEVELS_FILE"
  play '{"limits":"5-hour 60 80"}'
  [[ "$output" == *"Saved, but these percentages do not count:"* ]] || { echo "$output"; return 1; }

  echo "case: a symlinked .gaia/local, with no unknown field"
  rm "$LEVELS_FILE"
  mv "$MAIN/.gaia/local" "$TEMPORARY_DIRECTORY/elsewhere"
  ln -s "$TEMPORARY_DIRECTORY/elsewhere" "$MAIN/.gaia/local"
  play '{"limits":"5-hour 60 80"}'
  [[ "$output" == *".gaia or .gaia/local folder is a symlink"* ]] || { echo "$output"; return 1; }
}
