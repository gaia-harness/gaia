#!/usr/bin/env bats

# The part of .claude/skills/gaia-mod that shows an audit this session started:
# the row above the prompt and the card its button opens, drawn from the file the
# audit's driver keeps (.gaia/cli/src/audit/progress-file.ts, whose own test is
# progress-file.test.ts). A driver stands in for Claude Code's side of the mod
# API and holds the clock.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   .gaia/scripts/bats5.sh .gaia/tests/hooks/audit-progress.bats < /dev/null

bats_require_minimum_version 1.5.0

source "${BATS_TEST_DIRNAME}/../helpers/usage-message-fixture.sh"

SESSION="0a1b2c3d-1111-4222-8333-444455556666"
OTHER_SESSION="1b2c3d4e-2222-4333-8444-555566667777"
AS_SESSION='{"session":"'"$SESSION"'"}'
# The fixture stops the clock there.
NOW=1795440000000
AUDIT='{"shell":"/main/.gaia/cli/gaia audit run --pr 123 --root /tree"}'
# What a timer finds 5 seconds later.
TICK='{"elapse":5000}'
TIMERS='{"timers":true}'

# progress <session> <pull request> <started> <renewed> <step>...: writes that
# audit's file. Times are seconds before the stopped clock, and a step is
# <name>:<start>[:<end>].
progress() {
  local folder="$MAIN/.gaia/local/cache/shared/audit-progress" session="$1" pr="$2" started="$3" renewed="$4"
  shift 4
  mkdir -p "$folder"
  printf '%s\n' "$@" | jq -Rn --argjson now "$NOW" --argjson pr "$pr" --argjson started "$started" --argjson renewed "$renewed" '
    def at: $now - (tonumber * 1000);
    {pr: $pr, startedAt: ($started | at), renewedAt: ($renewed | at),
     steps: [inputs | split(":") | {name: .[0], startedAt: (.[1] | at)} + (if .[2] then {endedAt: (.[2] | at)} else {} end)]}' \
    >"$folder/$session.$pr.json"
}

# The step that Claude Code starts the session with this id, then the command.
started() {
  printf '%s,{"event":"session.start"},%s' "$AS_SESSION" "$AUDIT"
}

# drawn <text>...: the area with these parts, as the driver prints it.
drawn() {
  printf 'column'
  printf ' | %s' "$@"
}

# expect_text <got> <wanted>
expect_text() {
  [ "$1" = "$2" ] || { printf 'wanted: %s\ngot: %s\n' "$2" "$1"; return 1; }
}

row() {
  printf 'wrap | Audit of #%s | [Details]' "$1"
}

@test "the row names the working step and the minutes, and Details opens and closes the card" {
  local row='wrap | Audit of #123: Fix review, 26 min | '
  progress "$SESSION" 123 1611 2 Brief:1611:1559 Review:1559:1308 Fixing:1308:766 "Waiting for CI:766:178" "Fix review:178" "Waiting for CI:177"
  play "$(started)" "$DRAW" '{"press":"details-123"}' "$DRAW" '{"press":"details-123"}' "$DRAW"
  expect card "$(drawn "${row}[Details]")

$(drawn 'column |  | *Audit of #123* | 26:51 |  | #a78bfa 3% | #60a5fa 14% | #f59e0b 30% | #9ca3af 43% | #2dd4bf 10%' \
    ' |  | #a78bfa(■) | Brief | 0:52' ' |  | #60a5fa(■) | Review | 4:11' ' |  | #f59e0b(■) | Fixing | 9:02' \
    ' |  | #9ca3af(■) | text(*Waiting for CI*) | text(*12:45*)' ' |  | #2dd4bf(■) | text(*Fix review*) | text(*2:58*)' "${row}[Hide details]")

$(drawn "${row}[Details]")"
}

# shares <step>...: the widths of the bar for those steps, in its order.
shares() {
  progress "$SESSION" 123 5000 0 "$@"
  play "$(started)" "$DRAW" '{"press":"details-123"}' "$DRAW"
  grep -oE '#[0-9a-f]{6} [0-9]+%' <<<"$output" | sed 's/.* //; s/%//' | paste -sd' ' -
}

@test "the parts of the bar add up to exactly 100 percent from the first second on" {
  local widths
  widths="$(shares Brief:104:99 Review:99:57 "Waiting for CI:57:52" Checks:52:40 Fixing:32)"
  expect_text "$widths" "5 44 5 13 33"
  widths="$(shares Brief:5000:4999 Review:4999:2999 Judge:2999:2998 Fixing:2998:998)"
  expect_text "$widths" "0 50 0 50"
  widths="$(shares Brief:30:20 Review:20:10 Fixing:10)"
  expect_text "$widths" "34 33 33"
  # No second has passed yet.
  widths="$(shares Review:0)"
  expect_text "$widths" "0"
}

@test "posting the result has a color of its own" {
  progress "$SESSION" 123 60 0 "Posting result:40:30" "A later driver's step:30:20" "Waiting for CI:20"
  play "$(started)" "$DRAW" '{"press":"details-123"}' "$DRAW"
  local colors
  colors="$(grep -oE '#[0-9a-f]{6}\(' <<<"$output" | sort -u)"
  [ "$(wc -l <<<"$colors")" -eq 3 ] || { echo "$output"; return 1; }
}

@test "the row names the CI wait only when nothing else runs, and between two steps the one that ended last" {
  progress "$SESSION" 1 60 0 Review:60:30 "Waiting for CI:30"
  progress "$SESSION" 2 60 0 "Waiting for CI:60:5" Fixing:30:10
  progress "$SESSION" 3 60 0 "Fix review:30" "Waiting for CI:20"
  play "$(started)" "$DRAW"
  expect names "$(drawn "$(row '1: Waiting for CI, 1 min')" "$(row '2: Waiting for CI, 1 min')" "$(row '3: Fix review, 1 min')")"
}

@test "every running time of the card and the total change in the same redraw" {
  progress "$SESSION" 123 100.7 0 "Waiting for CI:50.2" "Fix review:49.9"
  local steps=""
  for _ in 1 2 3 4 5 6 7 8 9 10; do steps+=",{\"elapse\":100},$DRAW"; done
  play "$(started)" "$DRAW" '{"press":"details-123"}'"$steps"
  # total, CI wait, fix review: ten redraws, a tenth of a second apart.
  [ "$(grep -oE '[0-9]+:[0-9]{2}' <<<"$output" | paste -d' ' - - - | uniq -c | tr -s ' ')" = " 2 1:40 0:50 0:50
 8 1:41 0:51 0:51" ] || { echo "$output"; return 1; }
}

@test "the card is redrawn every second while it is open, and an idle session has no timer" {
  progress "$SESSION" 123 60 0 Review:60
  play "$AS_SESSION" '{"event":"session.start"}' "$DRAW" "$TIMERS" '{"press":"details-123"}' "$TIMERS" '{"press":"details-123"}' "$TIMERS" \
    '{"command":["rm","'"$MAIN/.gaia/local/cache/shared/audit-progress/$SESSION.123.json"'"]}' "$TICK" "$DRAW" "$TIMERS"
  expect timers "$(drawn "$(row '123: Review, 1 min')")
timers: 1

timers: 2

timers: 1
engine
timers: 0"
}

@test "the usage message stands below the audit" {
  progress "$SESSION" 123 60 0 Review:60
  play "$(five_hour 91)" "$(started)" "$TURN_END" "$DRAW"
  expect both "$(drawn "$(row '123: Review, 1 min')" "${MESSAGE#column | }")"
}

@test "a file not renewed for 3 minutes shows no sign of life, and after 10 more minutes nothing" {
  local silent
  silent="$(drawn 'Audit of #123: no sign of life since 13:17')"
  progress "$SESSION" 123 900 179 Review:900
  play "$(started)" "$DRAW" '{"elapse":1000}' "$DRAW" '{"elapse":599000}' "$DRAW" '{"elapse":1000}' "$DRAW" "$TIMERS" \
    '{"elapse":120000}' "$TIMERS"
  expect silent "$(drawn "$(row '123: Review, 15 min')")
$silent
$silent
engine
timers: 1
timers: 0"
}

@test "an audit whose file is renewed after the computer slept gets its row back" {
  local folder="$MAIN/.gaia/local/cache/shared/audit-progress"
  progress "$SESSION" 123 900 0 Review:900
  progress "$OTHER_SESSION" 123 900 -900 Review:900
  play "$(started)" "$DRAW" '{"elapse":900000}' "$DRAW" \
    '{"command":["mv","'"$folder/$OTHER_SESSION.123.json"'","'"$folder/$SESSION.123.json"'"]}' "$TICK" "$DRAW"
  expect slept "$(drawn "$(row '123: Review, 15 min')")
engine
$(drawn "$(row '123: Review, 30 min')")"
}

@test "an audit started while another one runs still gets its row after the other one ends" {
  local folder="$MAIN/.gaia/local/cache/shared/audit-progress"
  progress "$SESSION" 1 60 0 Review:60
  progress "$OTHER_SESSION" 2 60 0 Review:60
  play "$(started)" "$AUDIT" '{"command":["rm","'"$folder/$SESSION.1.json"'"]}' "$TICK" \
    '{"command":["mv","'"$folder/$OTHER_SESSION.2.json"'","'"$folder/$SESSION.2.json"'"]}' "$TICK" "$DRAW"
  expect second "$(drawn "$(row '2: Review, 1 min')")"
}

@test "an audit that starts more than 5 minutes after its chained command still gets its row" {
  local folder="$MAIN/.gaia/local/cache/shared/audit-progress"
  # Written as of 8 minutes after the command, under a name nothing reads yet.
  progress "$OTHER_SESSION" 123 0 -485 Review:0
  play "$AS_SESSION" '{"shell":"gh run watch 1 && /main/.gaia/cli/gaia audit run --pr 123"}' '{"elapse":480000}' \
    '{"command":["mv","'"$folder/$OTHER_SESSION.123.json"'","'"$folder/$SESSION.123.json"'"]}' "$TICK" "$DRAW"
  expect chained "$(drawn "$(row '123: Review, 8 min')")"
}

@test "an audit that posts its result may go 13 minutes without renewing its file" {
  progress "$SESSION" 123 900 0 "Posting result:900"
  play "$(started)" '{"elapse":779000}' "$DRAW" '{"elapse":1000}' "$DRAW" '{"elapse":599000}' "$DRAW" '{"elapse":1000}' "$DRAW"
  local silent
  silent="$(drawn 'Audit of #123: no sign of life since 13:20')"
  expect posting "$(drawn "$(row '123: Posting result, 27 min')")
$silent
$silent
engine"
}

@test "a folder or a file that cannot be read for a moment leaves the row of a running audit" {
  local folder="$MAIN/.gaia/local/cache/shared/audit-progress"
  progress "$SESSION" 123 60 0 Review:60
  cp "$folder/$SESSION.123.json" "$TEMPORARY_DIRECTORY/whole.json"
  # No audit command, so only the row itself keeps the timer.
  play "$AS_SESSION" '{"event":"session.start"}' \
    '{"command":["mv","'"$folder"'","'"$folder.away"'"]}' "$TICK" "$DRAW" \
    '{"command":["mv","'"$folder.away"'","'"$folder"'"]}' \
    '{"command":["cp","/dev/null","'"$folder/$SESSION.123.json"'"]}' "$TICK" "$DRAW" \
    '{"command":["cp","'"$TEMPORARY_DIRECTORY/whole.json"'","'"$folder/$SESSION.123.json"'"]}' "$TICK" "$DRAW" "$TIMERS"
  expect unreadable "$(drawn "$(row '123: Review, 1 min')")
$(drawn "$(row '123: Review, 1 min')")
$(drawn "$(row '123: Review, 1 min')")
timers: 1"
}

@test "a session shows only the audits it started, also one that was resumed" {
  progress "$OTHER_SESSION" 7 60 0 Review:60
  progress "$SESSION" 123 60 0 Review:60
  play "$(started)" "$DRAW" '{"event":"session.end","input":{"reason":"clear"}}' '{"session":"'"$OTHER_SESSION"'"}' "$TICK" "$DRAW" "$TIMERS" \
    '{"event":"session.end","input":{"reason":"resume"}}' "$AS_SESSION" "$TICK" "$DRAW"
  expect sessions "$(drawn "$(row '123: Review, 1 min')")
engine
timers: 0
$(drawn "$(row '123: Review, 1 min')")"
}

@test "the mod looks for 5 minutes after the audit command, and not after another command or without a screen" {
  play "$AS_SESSION" "$AUDIT" "$TIMERS" '{"elapse":299000}' "$TIMERS" "$TICK" "$TIMERS"
  expect "no file" "timers: 1
timers: 1
timers: 0"
  play "$AS_SESSION" '{"shell":"gaia audit runs --pr 123"}' "$TIMERS"
  expect "another command" "timers: 0"
  play "$AS_SESSION" '{"event":"turn.start","surfaces":[]}' "$AUDIT" "$TIMERS"
  expect "no screen" "timers: 0"
}

@test "a file the mod cannot read draws nothing and leaves another audit's row" {
  local folder="$MAIN/.gaia/local/cache/shared/audit-progress" content
  progress "$SESSION" 123 60 0 Review:60
  for content in '' '{"pr":5,' 'null' '{"pr":5,"startedAt":1,"renewedAt":1795440000000,"steps":[]}' '{"pr":5,"startedAt":1,"renewedAt":1795440000000,"steps":[{"name":"Review"}]}'; do
    printf '%s' "$content" >"$folder/$SESSION.5.json"
    play "$(started)" "$DRAW"
    expect "$content" "$(drawn "$(row '123: Review, 1 min')")"
  done
}

@test "a session in a linked worktree finds the audit's file through the worktree's link" {
  progress "$SESSION" 123 60 0 Review:60
  git -C "$MAIN" worktree add -q "$TEMPORARY_DIRECTORY/linked" -b linked
  mkdir -p "$TEMPORARY_DIRECTORY/linked/.gaia" "$TEMPORARY_DIRECTORY/linked/.claude/skills"
  ln -s "$MAIN/.gaia/local" "$TEMPORARY_DIRECTORY/linked/.gaia/local"
  cp -R "$MAIN/.claude/skills/gaia-mod" "$TEMPORARY_DIRECTORY/linked/.claude/skills/"
  MAIN="$TEMPORARY_DIRECTORY/linked"
  play "$(started)" "$DRAW"
  expect linked "$(drawn "$(row '123: Review, 1 min')")"
}
