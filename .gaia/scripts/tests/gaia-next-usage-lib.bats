#!/usr/bin/env bats
# shellcheck disable=SC2016 # the gh stub source is literal text, not an expansion
# Guards the picker's usage pause in .gaia/scripts/gaia-next.sh and
# gaia-next-usage-lib.sh: a session whose own 5-hour or 7-day reading is at or
# past its line takes no job.
#
# Each test runs the real picker in place against a throwaway repository
# (--root) holding the session's reading file, and, where a case needs one, the
# autonomy file that carries the lines. The clock (GAIA_RATE_LIMITS_NOW) and the
# time zone are pinned. `gh` is a stub that reports no pull requests.
#
# Run: .gaia/scripts/bats5.sh .gaia/scripts/tests/gaia-next-usage-lib.bats < /dev/null

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  command -v jq >/dev/null 2>&1 || skip "jq missing"
  # The session running bats exports its own entrypoint; a test that wants one sets it.
  unset CLAUDE_CODE_ENTRYPOINT
  NEXT="$REPO_ROOT/.gaia/scripts/gaia-next.sh"
  SESSION=0a1b2c3d-1111-4222-8333-444455556666
  OTHER_SESSION=0a1b2c3d-2222-4222-8333-444455556666
  NOW=1790000000
  export GAIA_RATE_LIMITS_NOW="$NOW" TZ=UTC
  export GH_PR_HEADS="[]"
  BIN="$BATS_TEST_TMPDIR/bin"
  mkdir -p "$BATS_TEST_TMPDIR/work/apps/web" "$BATS_TEST_TMPDIR/work/.notebook" "$BIN"
  # Physical, as the script resolves it: macOS links /var to /private/var.
  WORK="$(cd "$BATS_TEST_TMPDIR/work" && pwd -P)"
  cp "$REPO_ROOT/apps/web/gaia.package.json" "$WORK/apps/web/gaia.package.json"
  printf '.notebook\n.gaia/local\n' >"$WORK/.gitignore"
  printf '{"version":1,"items":[]}\n' >"$WORK/.notebook/catalog.json"
  printf '%s\n' '#!/usr/bin/env bash' \
    'if [ "$1 $2" = "pr list" ]; then case "$*" in *--head*) printf "[]" ;; esac; exit 0; fi' \
    'if [ "$1 $2" = "issue list" ]; then printf "[]"; exit 0; fi' \
    'exit 9' >"$BIN/gh"
  chmod +x "$BIN/gh"
  export PATH="$BIN:$PATH"
  git -C "$WORK" init -q -b main
  git -C "$WORK" config user.email next@example.invalid
  git -C "$WORK" config user.name next
  git -C "$WORK" add -A
  git -C "$WORK" commit -q -m base
  git -C "$WORK" branch feat/1-plan-work
}

# reading <session> <five-hour percent|-> <five-hour reset|-> <seven-day percent|-> <seven-day reset|->:
# that session's reading file, one window per percent given.
reading() {
  local directory="$WORK/.gaia/local/cache/shared/rate-limits"
  mkdir -p "$directory"
  jq -n --argjson changed "$((NOW - 100))" \
    --arg five "$2" --arg five_reset "$3" --arg seven "$4" --arg seven_reset "$5" '
    def window($percent; $reset):
      {used_percentage: ($percent | tonumber), resets_at: ($reset | tonumber), changed_at: $changed,
            confirmed: true, history: [{used_percentage: ($percent | tonumber), changed_at: $changed}]};
    {version: 2, windows: ((if $five == "-" then {} else {five_hour: window($five; $five_reset)} end)
      + (if $seven == "-" then {} else {seven_day: window($seven; $seven_reset)} end))}' \
    >"$directory/$1.json"
}

# lines <json>: the autonomy file the usage lines come from.
lines() {
  mkdir -p "$WORK/.gaia/local/protected"
  printf '%s\n' "$1" >"$WORK/.gaia/local/protected/autonomy.json"
}

autonomy_on() {
  lines '{"enabled": true, "expires_at": "2099-01-01T00:00:00Z", "may_merge": false}'
}

running_plan() {
  mkdir -p "$WORK/.notebook/plans/$1"
  printf 'branch: %s\nmode: worktree\n' "$2" >"$WORK/.notebook/plans/$1/RUNNING"
}

# pick_session <session> [pick args]: the picker run as that session, attended
# unless ENTRYPOINT names a headless one.
pick_session() {
  local session="$1" extra=()
  shift
  [ -z "${ENTRYPOINT:-}" ] || extra=(CLAUDE_CODE_ENTRYPOINT="$ENTRYPOINT")
  run --separate-stderr env CLAUDE_CODE_SESSION_ID="$session" ${extra[@]+"${extra[@]}"} bash "$NEXT" pick "$@" --root "$WORK"
}

# own_pick [pick args]: the picker run as the session whose reading the test wrote.
own_pick() {
  pick_session "$SESSION" "$@"
}

# window_label <window>: the label the windows verb prints for the session's own window.
window_label() {
  (cd "$WORK" && env CLAUDE_CODE_SESSION_ID="$SESSION" bash "$REPO_ROOT/.gaia/scripts/rate-limits.sh" windows) |
    awk -F'\t' -v window="$1" '$1 == window { print $5 }'
}

# epoch <ISO-8601 UTC time>: that instant as epoch seconds.
epoch() {
  jq -nr --arg time "$1" '$time | fromdate'
}

# assert_pause <window> <percent> <line>: the last pick printed that pause.
assert_pause() {
  [ "$status" -eq 0 ] || { echo "status $status: $output"; return 1; }
  jq -e --arg window "$1" --argjson percent "$2" --argjson line "$3" \
    '.job == "pause" and .window == $window and .used_percentage == $percent and .line == $line' <<<"$output" >/dev/null ||
    { echo "wanted a $1 pause at $2 (line $3): $output"; return 1; }
}

# assert_no_pause: the last pick took a queue job or the backlog.
assert_no_pause() {
  [ "$status" -eq 0 ] || { echo "status $status: $output"; return 1; }
  [ "$(jq -r '.job' <<<"$output")" != pause ] || { echo "paused: $output"; return 1; }
}

@test "pick prints a pause job at or past a line with the window, figure, line, reset label and resume pin" {
  local reset=$((NOW + 7200)) label expected pin_epoch
  running_plan alpha-plan feat/1-plan-work
  reading "$SESSION" 92 "$reset" 40 "$((NOW + 86400))"
  label="$(window_label five_hour)"
  [ -n "$label" ] || return 1
  pin_epoch=$(((reset + 120 + 59) / 60 * 60))
  expected="$(jq -cn --argjson reset "$reset" --arg label "$label" --argjson pin "$pin_epoch" '
    {job: "pause", window: "five_hour", used_percentage: 92, line: 90, resets_at: $reset, resets_label: $label,
     resume_minute: ($pin | strftime("%M") | tonumber), resume_hour: ($pin | strftime("%H") | tonumber),
     resume_day: ($pin | strftime("%d") | tonumber), resume_month: ($pin | strftime("%m") | tonumber), skipped: []}')"
  own_pick
  [ "$status" -eq 0 ] || return 1
  [ "$output" = "$expected" ] || { echo "$output"; return 1; }
  [ "$stderr" = "gaia-next: five_hour usage at 92% (line 90); no new job until $label" ] || { echo "$stderr"; return 1; }

  # Exactly at the line pauses; one below it takes the queue's plan job.
  reading "$SESSION" 90 "$reset" 40 "$((NOW + 86400))"
  own_pick
  assert_pause five_hour 90 90 || return 1
  reading "$SESSION" 89 "$reset" 89 "$((NOW + 86400))"
  own_pick
  [ "$status" -eq 0 ] || return 1
  [ "$(jq -r '.job' <<<"$output")" = plan ] || { echo "$output"; return 1; }
  # A stored 89.5 shows as 90 and pauses; 89.4 shows as 89 and does not.
  reading "$SESSION" 89.5 "$reset" - -
  own_pick
  assert_pause five_hour 90 90 || return 1
  reading "$SESSION" 89.4 "$reset" - -
  own_pick
  assert_no_pause || return 1

  # The resume pin is the first whole minute at least 120 seconds past the reset.
  local resets_row at minute hour day month
  for resets_row in "2026-12-01T14:20:00Z 22 14 1 12" "2026-12-01T14:20:30Z 23 14 1 12" "2026-12-31T23:59:00Z 1 0 1 1"; do
    read -r at minute hour day month <<<"$resets_row"
    reading "$SESSION" 95 "$(epoch "$at")" - -
    GAIA_RATE_LIMITS_NOW="$(($(epoch "$at") - 600))" own_pick
    assert_pause five_hour 95 90 || return 1
    [ "$(jq -c '[.resume_minute, .resume_hour, .resume_day, .resume_month]' <<<"$output")" = "[$minute,$hour,$day,$month]" ] ||
      { echo "$resets_row: $output"; return 1; }
  done
}

@test "with more than one window over, the pause names the one whose reset comes last" {
  reading "$SESSION" 95 "$((NOW + 10800))" 93 "$((NOW + 172800))"
  own_pick
  assert_pause seven_day 93 90 || return 1
  reading "$SESSION" 93 "$((NOW + 10800))" 95 "$((NOW + 172800))"
  own_pick
  assert_pause seven_day 95 90 || return 1
  # A later five-hour reset names the five-hour window.
  reading "$SESSION" 95 "$((NOW + 10800))" 93 "$((NOW + 7200))"
  own_pick
  assert_pause five_hour 95 90 || return 1
  # One reset time for both names seven_day.
  reading "$SESSION" 95 "$((NOW + 10800))" 93 "$((NOW + 10800))"
  own_pick
  assert_pause seven_day 93 90 || return 1
}

@test "a missing own reading, a missing window or a passed reset never pauses" {
  # Another session's file reads 99%; this session has none.
  reading "$OTHER_SESSION" 99 "$((NOW + 7200))" 99 "$((NOW + 86400))"
  own_pick
  assert_no_pause || return 1
  [ "$(jq -r '.job' <<<"$output")" = backlog ] || return 1
  [ -z "$stderr" ] || return 1
  # Only a seven-day window, at 50%.
  reading "$SESSION" - - 50 "$((NOW + 86400))"
  own_pick
  assert_no_pause || return 1
  # A five-hour 97% whose reset is past.
  reading "$SESSION" 97 "$((NOW - 60))" - -
  own_pick
  assert_no_pause || return 1
  # A session with no id has no own file.
  run --separate-stderr env -u CLAUDE_CODE_SESSION_ID bash "$NEXT" pick --root "$WORK"
  assert_no_pause || return 1
}

@test "the context band handoff answers before the usage pause, with or without the usage skip" {
  local used=320000 percent=32
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/scripts/context-checkpoint-lib.sh"
  gaia_context_write "$WORK" "$SESSION" "$percent" "$used" 1000000 "$(date +%s)"
  reading "$SESSION" 95 "$((NOW + 7200))" - -
  own_pick
  [ "$status" -eq 0 ] || return 1
  [ "$(jq -r '.job' <<<"$output")" = handoff ] || { echo "$output"; return 1; }
  own_pick --skip-usage
  [ "$status" -eq 0 ] || return 1
  [ "$(jq -r '.job' <<<"$output")" = handoff ] || { echo "$output"; return 1; }
}

@test "the usage lines come from the autonomy file fields and read 90 when absent or invalid" {
  local reset=$((NOW + 7200)) value
  # No file: both lines 90.
  reading "$SESSION" 90 "$reset" - -
  own_pick
  assert_pause five_hour 90 90 || return 1
  reading "$SESSION" - - 90 "$((NOW + 86400))"
  own_pick
  assert_pause seven_day 90 90 || return 1
  # A valid five-hour line applies to that window alone.
  lines '{"usage_line_five_hour": 80}'
  reading "$SESSION" 80 "$reset" 89 "$((NOW + 86400))"
  own_pick
  assert_pause five_hour 80 80 || return 1
  reading "$SESSION" 79 "$reset" 89 "$((NOW + 86400))"
  own_pick
  assert_no_pause || return 1
  reading "$SESSION" - - 90 "$((NOW + 86400))"
  own_pick
  assert_pause seven_day 90 90 || return 1
  lines '{"usage_line_five_hour": 80.0}'
  reading "$SESSION" 80 "$reset" - -
  own_pick
  assert_pause five_hour 80 80 || return 1
  # An invalid value reads 90.
  for value in 0 101 -5 80.5 '"80"' true null; do
    lines "{\"usage_line_five_hour\": $value}"
    reading "$SESSION" 90 "$reset" - -
    own_pick
    assert_pause five_hour 90 90 || { echo "value $value"; return 1; }
    reading "$SESSION" 89 "$reset" - -
    own_pick
    assert_no_pause || { echo "value $value"; return 1; }
  done
  # A seven-day line of 100 pauses only at 100%.
  lines '{"usage_line_seven_day": 100}'
  reading "$SESSION" - - 99 "$((NOW + 86400))"
  own_pick
  assert_no_pause || return 1
  reading "$SESSION" - - 100 "$((NOW + 86400))"
  own_pick
  assert_pause seven_day 100 100 || return 1
  # A string line is invalid, so the seven-day line reads 90.
  lines '{"usage_line_seven_day": "80"}'
  reading "$SESSION" - - 95 "$((NOW + 86400))"
  own_pick
  assert_pause seven_day 95 90 || return 1
}

# bats test_tags=whole-tree
@test "only the picker reads the usage lines or runs the pause check, so a job under way runs to its end" {
  local files
  files="$(cd "$REPO_ROOT" && grep -rl --exclude-dir=tests --exclude='*.bats' \
    'gaia_next_usage_pause\|autonomy_usage_line\|gaia-next-usage-lib' .gaia/scripts .claude/hooks | LC_ALL=C sort)"
  [ "$files" = ".gaia/scripts/autonomy-lib.sh
.gaia/scripts/gaia-next-usage-lib.sh
.gaia/scripts/gaia-next.sh" ] || { echo "$files"; return 1; }
  # The other verbs never check usage, even over a line.
  reading "$SESSION" 99 "$((NOW + 7200))" 99 "$((NOW + 86400))"
  printf '[]\n' >"$BATS_TEST_TMPDIR/backlog.json"
  printf '{"candidates":[]}\n' >"$BATS_TEST_TMPDIR/report.json"
  run --separate-stderr env CLAUDE_CODE_SESSION_ID="$SESSION" bash "$NEXT" debt --root "$WORK" \
    --backlog "$BATS_TEST_TMPDIR/backlog.json" --report "$BATS_TEST_TMPDIR/report.json"
  [ "$status" -eq 0 ] || return 1
  [ "$output" = '{"job":"none","skipped":[]}' ] || { echo "$output"; return 1; }
  # --skip-usage belongs to pick alone.
  run --separate-stderr bash "$NEXT" debt --root "$WORK" --backlog "$BATS_TEST_TMPDIR/backlog.json" \
    --report "$BATS_TEST_TMPDIR/report.json" --skip-usage
  [ "$status" -eq 2 ] || return 1
  run --separate-stderr bash "$NEXT" comments --pr 1 --skip-usage --root "$WORK"
  [ "$status" -eq 2 ] || return 1
  run --separate-stderr bash "$NEXT" worktree --branch feat/1-plan-work --skip-usage --root "$WORK"
  [ "$status" -eq 2 ] || return 1
}

@test "a pick after a reset takes a job, and a window still over pauses until its own reset" {
  local five_reset=$((NOW + 3600)) seven_reset=$((NOW + 172800))
  running_plan alpha-plan feat/1-plan-work
  reading "$SESSION" 95 "$five_reset" 40 "$seven_reset"
  own_pick
  assert_pause five_hour 95 90 || return 1
  GAIA_RATE_LIMITS_NOW="$((five_reset + 10))" own_pick
  [ "$status" -eq 0 ] || return 1
  [ "$(jq -r '.job' <<<"$output")" = plan ] || { echo "$output"; return 1; }
  # Both over: the five-hour reset passes while the seven-day window still pauses.
  reading "$SESSION" 95 "$five_reset" 95 "$seven_reset"
  GAIA_RATE_LIMITS_NOW="$((five_reset + 10))" own_pick
  assert_pause seven_day 95 90 || return 1
  GAIA_RATE_LIMITS_NOW="$((seven_reset + 10))" own_pick
  [ "$(jq -r '.job' <<<"$output")" = plan ] || { echo "$output"; return 1; }
}

@test "the reset label and the resume pin are literal local-time values: HH:MM today, Ddd HH:MM on a later day" {
  local reset=$((NOW + 7200))
  running_plan alpha-plan feat/1-plan-work
  reading "$SESSION" 92 "$reset" 40 "$((NOW + 86400))"
  # UTC: the reset is later today, so the label is bare HH:MM and the pin is UTC.
  own_pick
  [ "$status" -eq 0 ] || return 1
  [ "$(jq -c '[.resets_label, .resume_hour, .resume_minute, .resume_day, .resume_month]' <<<"$output")" = '["16:13",16,16,21,9]' ] || { echo "$output"; return 1; }
  # Asia/Tokyo (UTC+9, no DST): the same instant is past local midnight, so the
  # label carries the weekday and the pin is the local time, not the UTC one.
  TZ=Asia/Tokyo own_pick
  [ "$status" -eq 0 ] || return 1
  [ "$(jq -c '[.resets_label, .resume_hour, .resume_minute, .resume_day, .resume_month]' <<<"$output")" = '["Tue 01:13",1,16,22,9]' ] || { echo "$output"; return 1; }
}

# bats test_tags=protected
@test "the usage skip is ignored in an unattended run and honored in an attended one" {
  running_plan alpha-plan feat/1-plan-work
  reading "$SESSION" 95 "$((NOW + 7200))" - -
  # Attended, switch off: the skip takes the queue's job.
  own_pick --skip-usage
  [ "$status" -eq 0 ] || return 1
  [ "$(jq -r '.job' <<<"$output")" = plan ] || { echo "$output"; return 1; }
  # The switch live: the skip is ignored.
  autonomy_on
  own_pick --skip-usage
  assert_pause five_hour 95 90 || return 1
  # A headless session: the skip is ignored.
  rm -f "$WORK/.gaia/local/protected/autonomy.json"
  ENTRYPOINT=sdk-cli own_pick --skip-usage
  assert_pause five_hour 95 90 || return 1
  # Without the skip, an attended run pauses.
  own_pick
  assert_pause five_hour 95 90 || return 1
}
