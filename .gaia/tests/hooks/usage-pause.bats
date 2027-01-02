#!/usr/bin/env bats

# The usage pause of .claude/skills/gaia-mod: what Claude is told at 99%, the
# start after the reset, and what ends it. The message before the pause is in
# usage-message.bats.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   .gaia/scripts/bats5.sh .gaia/tests/hooks/usage-pause.bats < /dev/null

bats_require_minimum_version 1.5.0

# shellcheck source=../helpers/usage-message-fixture.sh
. "$BATS_TEST_DIRNAME/../helpers/usage-message-fixture.sh"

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

@test "a refused prompt leaves the pause and the stop as they were" {
  local refused='{"prompt":"composer","drop":"blocked"}'
  play "$TURN_START" "$(five_hour 99)" "$TURN_END" "$refused" '{"prompt":"composer"}'
  expect_line "case: the next prompt carries the pause" 2 '*Pause now*' || return 1
  play "$TURN_START" "$(five_hour 99)" "$TOOL" "$TURN_END" "$refused" "$PAST_RESET" "$SENT"
  expect_line "case: the start still comes" 3 'The 5-hour usage limit has reset.*' || return 1
  play "$TURN_START" "$(five_hour 91)" "$TOOL" '{"answer":"save_and_stop"}' "$TURN_END" "$refused" '{"prompt":"peer"}'
  expect_line "case: the stop still holds" 4 'The person chose to save and stop,*'
}

@test "what happens while a prompt is checked stands when the prompt is refused" {
  local meanwhile paused
  paused="$TURN_START,$(five_hour 99),$TOOL,$TURN_END"
  for meanwhile in '{"event":"session.stop","input":{"source":"user"}}' '{"event":"session.end","input":{"reason":"clear"}}'; do
    play "$paused" '{"prompt":"composer","drop":"blocked","meanwhile":['"$meanwhile"']}' "$PAST_RESET" "$SENT"
    expect_line "case: $meanwhile, no start" 3 - || return 1
  done
  play "$TURN_START" "$(five_hour 99)" '{"prompt":"composer","input":{"turnId":"t1"},"drop":"blocked","meanwhile":['"$TOOL"']}' \
    "$TURN_END" "$PAST_RESET" "$SENT"
  expect_line "case: a pause begun by a tool result" 1 '*Pause now*' || return 1
  expect_line "case: its start" 3 'The 5-hour usage limit has reset.*' || return 1
  play "$TURN_START" "$(five_hour 91)" "$TOOL" '{"answer":"save_and_stop"}' "$TURN_END" \
    '{"prompt":"composer","drop":"blocked","meanwhile":[{"answer":"keep_going"}]}' '{"prompt":"peer"}'
  expect_line "case: an answer that ends the stop" 5 -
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

@test "Save and stop now tells Claude to save, and then only the person starts it again" {
  play "$TURN_START" "$(five_hour 91)" "$TOOL" "$DRAW" '{"press":"pause"}' "$SENT" "$(five_hour 99)" "$TOOL" "$DRAW" "$TURN_END" '{"prompt":"peer"}' "$PAST_RESET" "$SENT"
  output="$(tail -n +3 <<<"$output" | grep -v '^$')"
  expect_line "what only Claude reads" 1 'hidden: The person chose to save and stop now: finish the current step, save the state*say that the 5-hour limit resets at 15:51 and how to go on.*do not go on by yourself*' || return 1
  expect_line "the button's message" 2 'Save your work and stop now.' || return 1
  expect_line "no second message at 99%" 3 - || return 1
  expect_line "the message is gone" 4 engine || return 1
  expect_line "another session writes" 5 'The person chose to save and stop, and has not asked you to go on since.*' || return 1
  expect_line "no start" 6 - || return 1

  play "$TURN_START" "$(five_hour 91)" "$TOOL" '{"answer":"save_and_stop"}' "$(five_hour 99)" "$TOOL" "$TURN_END" '{"prompt":"composer"}'
  expect_line "typed" 2 'The person chose to save and stop now:*' || return 1
  expect_line "typed, no second message" 3 - || return 1
  expect_line "the person writes at 99%, and the pause is back" 4 '*Pause now*'
}

@test "words written while Claude is still saving for a stop end it only by a recorded answer" {
  local words='{"prompt":"composer","input":{"turnId":"t1"}}' pressed
  # The button is pressed before any tool call, so the words' note is what makes
  # the answer tool available.
  pressed="$TURN_START,$(five_hour 98),$DRAW,{\"press\":\"pause\"},$words"
  play "$pressed" "$(five_hour 99)" "$TOOL" "$TURN_END" "$PAST_RESET" "$SENT"
  [[ "$output" == *"You still stop, and nothing starts you again."*"keep_going"*"do_not_pause"* ]] || { echo "$output"; return 1; }
  [[ "$output" == *"Pause now"* ]] && { echo "$output"; return 1; }
  [[ "$output" == *"limit has reset"* ]] && { echo "$output"; return 1; }

  play "$pressed" '{"answer":"keep_going"}' "$(five_hour 99)" "$TOOL"
  [[ "$(tail -n 1 <<<"$output")" == *"Pause now"* ]] || { echo "$output"; return 1; }

  play "$pressed" '{"answer":"do_not_pause"}' "$(five_hour 99)" "$TOOL" '{"prompt":"peer"}'
  [ "$(tail -n 2 <<<"$output")" = "-
-" ] || { echo "$output"; return 1; }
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
  expect_line "case: a later keep going brings no pause back" 6 '*Go on with the work.*no further pause until this limit resets.' || return 1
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
