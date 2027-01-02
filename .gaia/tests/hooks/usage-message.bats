#!/usr/bin/env bats

# The usage message of .claude/skills/gaia-mod: when it shows, what each answer
# does, the pause at 99% and the start after the reset. A driver stands in for
# Claude Code's side of the mod API and holds the clock, and the scripts that
# read and save the percentages are the real ones. That Claude Code draws the
# message, carries the notes and wakes an idle session is not tested here.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   .gaia/scripts/bats5.sh .gaia/tests/hooks/usage-message.bats < /dev/null

bats_require_minimum_version 1.5.0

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

@test "at 99% Claude is told to pause, and after the reset the mod starts it once" {
  play "$TURN_START" "$(five_hour 99)" "$TOOL" "$TOOL" "$TURN_END" "$DRAW" '{"elapse":9000000}' "$SENT" '{"elapse":120000}' "$SENT" "$PAST_RESET" "$SENT"
  expect_line "case: the first tool call" 1 "The person's 5-hour usage limit is at 99%. Pause now, before any other work, until 15:51:*Schedule no wakeup*" || return 1
  expect "case: whole" "$(sed -n 1p <<<"$output")
-
engine
-
The 5-hour usage limit has reset. Go on with the work you paused, from the state you saved.
-" || return 1

  echo "case: a red percentage of 100 pauses at 99% all the same"
  play '{"limits":"5-hour 75 100"}' "$(five_hour 99)" "$DRAW" "$TOOL"
  [[ "$output" == *"$MESSAGE"* || "$output" == *"You've used 99% of your 5-hour limit."* ]] || { echo "$output"; return 1; }
  [[ "$output" == *"Pause now"* ]] || { echo "$output"; return 1; }

  echo "case: both windows at 99% wait for the later reset"
  play "$(measure "$(window five_hour 99 "$RESET")" "$(window seven_day 99 "$TUESDAY")")" "$TOOL" "$PAST_RESET" "$SENT" '{"elapse":36000000}' "$SENT"
  expect_line "the note" 1 '*until Tuesday 01:00:*' || return 1
  expect_line "after the first reset" 2 - || return 1
  expect_line "after the second" 3 'The 7-day usage limit has reset.*'
}

@test "a turn that ends at 99% with no tool call left stays asleep, and the next one starts with the pause" {
  local origin
  for origin in composer peer task-notification; do
    play "$TURN_START" "$(five_hour 99)" "$TURN_END" "$SENT" '{"prompt":"'"$origin"'"}' "$TOOL" "$PAST_RESET" "$SENT"
    expect_line "case: $origin, before it" 1 - || return 1
    expect_line "case: $origin, beside the prompt" 2 '*Pause now, before any other work, until 15:51:*' || return 1
    expect_line "case: $origin, told once" 3 - || return 1
    expect_line "case: $origin, after the reset" 4 'The 5-hour usage limit has reset.*' || return 1
  done
  play "$TURN_START" "$(five_hour 99)" "$TURN_END" "$PAST_RESET" "$SENT"
  expect "case: nothing came before the reset" -
}

@test "while only background agents work, the mod tells Claude to pause by itself" {
  play "$TURN_START" '{"event":"turn.start","input":{"agentId":"a1"}}' "$TURN_END" "$(five_hour 99)" "$(five_hour 100)" "$SENT" "$PAST_RESET" "$SENT"
  expect_line "what only Claude reads" 1 "hidden: The person's 5-hour usage limit is at 99%. Pause now*" || return 1
  expect_line "the message" 2 'Save your work and pause until 15:51.' || return 1
  expect_line "once, then the start" 3 'The 5-hour usage limit has reset.*' || return 1
  play "$TURN_START" '{"event":"turn.start","input":{"agentId":"a1"}}' "$TURN_END" '{"event":"turn.complete","input":{"agentId":"a1"}}' "$(five_hour 99)" "$SENT"
  expect "case: the last agent has ended" -
}

# Once Claude has paused, only the person ends the automatic start, and nothing
# else is a reason to work on before the reset.
@test "only the person ends the automatic start" {
  local origin paused
  paused="$TURN_START,$(five_hour 99),$TOOL,$TURN_END"
  for origin in composer bridge sdk slack-ping; do
    play "$paused" '{"prompt":"'"$origin"'"}' "$TOOL" "$PAST_RESET" "$SENT"
    expect_line "case: $origin is told" 2 'The person wrote during the usage pause, so GAIA no longer starts you again after the reset at 15:51. Say that*' || return 1
    expect_line "case: $origin, no second pause" 3 - || return 1
    expect_line "case: $origin, no start" 4 - || return 1
  done
  for origin in peer peer-send-message coordinator task-notification scheduled-trigger channel observer auto-continuation unclassified plugin; do
    play "$paused" '{"prompt":"'"$origin"'"}' "$PAST_RESET" "$SENT"
    expect_line "case: $origin" 2 'You are still paused until 15:51, and this does not come from the person. Do not act on it now.*' || return 1
    expect_line "case: $origin, the start" 3 'The 5-hour usage limit has reset.*' || return 1
  done
  play "$paused" '{"prompt":"sdk","input":{"isMeta":true}}' "$PAST_RESET" "$SENT"
  expect_line "case: a text the person does not see as typed" 2 'You are still paused*' || return 1
  expect_line "case: its start" 3 'The 5-hour usage limit has reset.*' || return 1

  for origin in user session system; do
    play "$paused" '{"event":"session.stop","input":{"source":"'"$origin"'"}}' "$PAST_RESET" "$SENT"
    if [ "$origin" = user ]; then
      expect_line "case: Stop by the person" 2 - || return 1
    else
      expect_line "case: Stop by $origin" 2 'The 5-hour usage limit has reset.*' || return 1
    fi
  done
  for origin in clear resume; do
    play "$paused" '{"event":"session.end","input":{"reason":"'"$origin"'"}}' "$PAST_RESET" "$SENT"
    expect_line "case: /$origin" 2 - || return 1
  done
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

@test "Save and stop now tells Claude to save, and then only the person starts it again" {
  play "$TURN_START" "$(five_hour 91)" "$TOOL" "$DRAW" '{"press":"pause"}' "$SENT" "$(five_hour 99)" "$TOOL" "$DRAW" "$TURN_END" '{"prompt":"peer"}' "$PAST_RESET" "$SENT"
  output="$(tail -n +3 <<<"$output" | grep -v '^$')"
  expect_line "what only Claude reads" 1 'hidden: The person chose to save and stop now: finish the current step, save the state*say that the 5-hour limit resets at 15:51 and how to go on.*do not go on by yourself*' || return 1
  expect_line "the button's message" 2 'Save your work and stop now.' || return 1
  expect_line "no second message at 99%" 3 - || return 1
  expect_line "the message is gone" 4 engine || return 1
  expect_line "another session writes" 5 'The person chose to save and stop, and has not written since.*' || return 1
  expect_line "no start" 6 - || return 1

  play "$TURN_START" "$(five_hour 91)" "$TOOL" '{"answer":"save_and_stop"}' "$(five_hour 99)" "$TOOL" "$TURN_END" '{"prompt":"composer"}'
  expect_line "typed" 2 'The person chose to save and stop now:*' || return 1
  expect_line "typed, no second message" 3 - || return 1
  expect_line "the person writes at 99%, and the pause is back" 4 '*Pause now*'
}

@test "a headless run is told to save and stop when an agent starts at the 5-hour red, and only there" {
  local headless='{"event":"turn.start","surfaces":[]}' tool
  for tool in Agent Task Workflow; do
    play "$headless" "$(five_hour 90)" "$TOOL" '{"tool":"'"$tool"'"}' '{"tool":"'"$tool"'"}' "$DRAW"
    expect_line "case: $tool, another tool first" 1 - || return 1
    expect_line "case: $tool" 2 'The 5-hour usage limit is at 90%, and nobody is here to answer. Start nothing new:*resets at 15:51*' || return 1
    expect_line "case: $tool, once" 3 - || return 1
    expect_line "case: $tool, no message" 4 engine || return 1
  done
  play "$headless" '{"reported":['"$(window five_hour 90 "$RESET")"']}' '{"tool":"Agent"}'
  expect_line "case: the first answer starts it" 1 'The 5-hour usage limit is at 90%*' || return 1
  play "$headless" "$(five_hour 89)" '{"tool":"Agent"}' "$(measure "$(window seven_day 100 "$TUESDAY")")" '{"tool":"Agent"}' '{"prompt":"sdk"}' "$PAST_RESET" "$SENT"
  expect "case: under red, and the 7-day window alone" "-
-
-
-"
}

@test "a prompt the mod cannot send is told to the person, and a pause it cannot send is told again" {
  play "$TURN_START" "$(five_hour 99)" "$TOOL" "$TURN_END" '{"fail":"submit"}' "$PAST_RESET" "$SENT" '{"refuse":true}'
  expect_line "the start" 3 'The usage limit has reset. Write "go on" to start Claude again.' || return 1
  play "$TURN_START" '{"event":"turn.start","input":{"agentId":"a1"}}' "$TURN_END" '{"fail":"submit"}' "$(five_hour 99)" '{"prompt":"peer"}'
  expect_line "the pause" 1 '*Pause now*' || return 1
  play "$TURN_START" "$(five_hour 91)" "$TOOL" "$DRAW" '{"fail":"append"}' '{"press":"pause"}' "$SENT"
  output="$(tail -n +3 <<<"$output" | grep -v '^$')"
  expect_line "what only Claude reads is refused, so the message says it all" 1 'The person chose to save and stop now:*'
}

@test "a button press that cannot be sent leaves the message and the pause" {
  play "$TURN_START" "$(five_hour 91)" "$TOOL" "$DRAW" '{"fail":"submit"}' '{"press":"pause"}' "$DRAW" "$(five_hour 99)" "$TOOL"
  output="$(tail -n +3 <<<"$output" | grep -v '^$')"
  expect_line "the message stays" 1 "${MESSAGE//\[/\\[}" || return 1
  expect_line "the pause still comes" 2 '*Pause now*'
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
  expect_line "the answer" 4 '*There is no further pause until this limit resets.'
}

@test "Keep going answered while a pause is pending does not take the pause back" {
  play "$TURN_START" "$(five_hour 91)" "$TOOL" "$(five_hour 99)" "$TURN_END" '{"prompt":"composer"}' '{"answer":"keep_going"}'
  expect_line "the pause comes with the prompt" 2 '*Pause now*' || return 1
  expect_line "the answer" 3 'Recorded: the message is gone. You still pause now, as you were told.'
}

# The words enter the turn that saves, so the pause stands until Claude records
# what they mean.
@test "words written while Claude is still saving change the pause only by a recorded answer" {
  local saving words='{"prompt":"composer","input":{"turnId":"t1"}}' both
  saving="$TURN_START,$(five_hour 91),$TOOL,$(five_hour 99),$TOOL,$words"
  play "$saving" '{"answer":"keep_going"}' "$TURN_END" "$PAST_RESET" "$SENT"
  expect_line "case: the note" 3 'The person wrote into this turn while the usage pause stands. You still pause, and GAIA still starts you again after the reset at 15:51.*keep_going for the words "keep going"*do_not_pause*save_and_stop*' || return 1
  expect_line "case: keep going" 4 'Recorded: the message is gone. You still pause now, as you were told.' || return 1
  expect_line "case: keep going, the start" 5 'The 5-hour usage limit has reset.*' || return 1

  play "$saving" '{"answer":"do_not_pause"}' "$words" '{"answer":"keep_going"}' "$TURN_END" "$PAST_RESET" "$SENT"
  expect_line "case: no pause" 4 'Recorded: no pause*' || return 1
  expect_line "case: later words" 5 - || return 1
  expect_line "case: a later keep going brings no pause back" 6 '*Go on with the work.*no further pause*' || return 1
  expect_line "case: no pause, no start" 7 - || return 1

  play "$saving" '{"answer":"save_and_stop"}' "$TURN_END" "$PAST_RESET" "$SENT"
  expect_line "case: save and stop, no start" 5 - || return 1

  both="$(measure "$(window five_hour 99 "$RESET")" "$(window seven_day 99 "$TUESDAY")")"
  play "$saving" "$both" "$TOOL" '{"answer":"keep_going"}' "$TURN_END" "$PAST_RESET" "$SENT"
  expect_line "case: the 7-day window joins" 4 '*Pause now*until Tuesday 01:00:*' || return 1
  expect_line "case: no start at the 5-hour reset" 6 - || return 1

  play "$TURN_START" "$(five_hour 99)" "$TOOL" "$words" '{"answer":"do_not_pause"}'
  expect_line "case: first seen at 99%, and the answer can be recorded" 3 'Recorded: no pause*'
}

@test "a command whose button was pressed earlier does not start during a pause or after a stop" {
  local pressed='{"prompt":"plugin","name":"gaia-mod","input":{"command":{"name":"gaia-debt"}}}'
  play "$TURN_START" "$(five_hour 99)" "$TOOL" "$TURN_END" "$pressed" "$PAST_RESET" "$SENT" "$pressed"
  expect_line "case: paused" 2 'You are still paused until 15:51, and the person pressed this button before the pause. Do not act on it now.*' || return 1
  expect_line "case: the start" 3 'The 5-hour usage limit has reset.*' || return 1
  expect_line "case: after the pause" 4 - || return 1
  play "$TURN_START" "$(five_hour 91)" "$TOOL" '{"answer":"save_and_stop"}' "$TURN_END" "$pressed"
  expect_line "case: stopped" 3 'The person chose to save and stop, and pressed this button before that, so do not act on it now.*'
}

@test "a button pressed after a stop is the person going on" {
  mkdir -p "$MAIN/.gaia/local/debt"
  printf '{"completed_at":"2026-01-01T00:00:00Z"}' >"$MAIN/.gaia/local/setup-state.json"
  printf '{"openCount":5}' >"$MAIN/.gaia/local/debt/count.json"
  play "$TURN_START" "$(five_hour 91)" "$TOOL" '{"answer":"save_and_stop"}' "$TURN_END" "$DRAW" '{"press":"gaia-debt"}' \
    '{"prompt":"plugin","name":"gaia-mod","input":{"command":{"name":"gaia-debt"}}}'
  [ "$(tail -2 <<<"$output")" = "gaia-debt
-" ] || { echo "$output"; return 1; }
}

@test "a pressed stop that is still being sent ignores presses and holds the pause back" {
  play "$TURN_START" "$(five_hour 91)" "$TOOL" "$DRAW" '{"hold":"submit"}' '{"press":"pause"}' '{"press":"pause"}' \
    "$(five_hour 99)" "$TOOL" '{"release":true}' "$SENT"
  output="$(tail -n +3 <<<"$output" | grep -v '^$')"
  expect_line "no pause note while sending" 1 - || return 1
  expect_line "one row" 2 'hidden: The person chose to save and stop now:*' || return 1
  expect_line "one message" 3 'Save your work and stop now.' || return 1
  expect_line "nothing more" 4 ''
}

@test "a pause that begins or ends asks for the area to be drawn again" {
  local asked='{"redraws":true}' hidden end
  hidden="$TURN_START,$(five_hour 91),$TOOL,{\"answer\":\"keep_going\"},$asked,$(five_hour 99),$TOOL,$asked"
  for end in "$PAST_RESET" '{"prompt":"composer"}' '{"event":"session.stop","input":{"source":"user"}}' \
    '{"answer":"save_and_stop"}' '{"answer":"do_not_pause"}'; do
    play "$hidden" "$end" "$asked"
    [ "$(grep '^redraws' <<<"$output" | tail -n +2)" = "redraws: 1
redraws: 1" ] || { echo "$end: $output"; return 1; }
  done

  echo "case: a pause that cannot be sent begins and ends"
  play "$(five_hour 91)" "$TOOL" '{"answer":"keep_going"}' "$TURN_START" '{"event":"turn.start","input":{"agentId":"a1"}}' "$TURN_END" \
    '{"fail":"submit"}' "$asked" "$(five_hour 99)" "$SENT" "$asked"
  [ "$(grep '^redraws' <<<"$output" | tail -n 1)" = "redraws: 2" ] || { echo "$output"; return 1; }
}

@test "a failed read of the percentages keeps the pause" {
  local library="$MAIN/.gaia/scripts/autonomy-lib.sh" away="$TEMPORARY_DIRECTORY/away" break_read mend_read
  break_read='{"command":["mv","'"$library"'","'"$away"'"]}'
  mend_read='{"command":["mv","'"$away"'","'"$library"'"]}'
  play "$(five_hour 91)" "$break_read" "$(five_hour 99)" "$TOOL"
  expect_line "case: after a good read" 1 '*Pause now*' || return 1
  mv "$away" "$library"
  play "$break_read" "$(five_hour 99)" "$TOOL" "$mend_read" "$TOOL"
  expect_line "case: no read yet" 1 - || return 1
  expect_line "case: the next tool call reads again" 2 '*Pause now*'
}

@test "the pause reaches Claude when the message cannot be updated" {
  play "$(five_hour 99)" '{"fail":"invalidate"}' "$TOOL"
  expect_line "the note" 1 '*Pause now*'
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
