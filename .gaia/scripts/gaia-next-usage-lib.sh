# shellcheck shell=bash
#
# The picker's usage pause. Before any queue tier, and after the context band
# handoff, a session whose own 5-hour or 7-day usage reading is at or past its
# human-set line takes no new job: the picker prints a `pause` object instead.
# The lines come from the autonomy switch file (autonomy_usage_line in
# autonomy-lib.sh, 90 by default) and apply whatever the switch says; the
# session's own windows come from `rate-limits.sh windows`, which never falls
# back to another session's file.
#
# A window is over when its state is live and its whole figure is at or past
# its line. When more than one is over, the pause names the window that resets
# last (seven_day on a tie), since the run may resume only once that one
# clears.
#
#   {"job":"pause","window":"five_hour","used_percentage":92,"line":90,"resets_at":<epoch>,
#    "resets_label":"14:20","resume_minute":22,"resume_hour":14,"resume_day":1,"resume_month":12}
#
# The resume pin is the first whole local minute at least 120 seconds after the
# reset, in the local time zone (TZ), so a one-shot scheduled at it fires after
# the window has cleared. The command (.claude/commands/gaia-next.md,
# `## 2. Pick the job`) turns the object into a loop stop and one resume.
#
# Reads only. Fails open: no reading, no window over, a failed read or a
# malformed record prints nothing and returns 1, so the picker never hides work
# it cannot account for. Deliberately does not source rate-limits-lib.sh, which
# holds the context writer.

_gaia_next_usage_directory="${BASH_SOURCE[0]%/*}"
[ "$_gaia_next_usage_directory" = "${BASH_SOURCE[0]}" ] && _gaia_next_usage_directory="."
# shellcheck source=/dev/null
. "$_gaia_next_usage_directory/autonomy-lib.sh" || return 2

# gaia_next_usage_pause <tree-root>: when a window is over its line, print the
# `pause` job object, say so on stderr and return 0; every other case returns 1
# with nothing printed.
gaia_next_usage_pause() {
  local tree_root="${1-}" records name percent resets_at state label tab=$'\t'
  local line_five_hour line_seven_day line
  local chosen_name="" chosen_percent="" chosen_line="" chosen_resets="" chosen_label=""
  local pin pause_job
  command -v jq >/dev/null 2>&1 || return 1
  [ -n "$tree_root" ] || return 1
  line_five_hour="$(autonomy_usage_line five_hour "$tree_root")" || return 1
  line_seven_day="$(autonomy_usage_line seven_day "$tree_root")" || return 1
  records="$(cd "$tree_root" 2>/dev/null && bash "$_gaia_next_usage_directory/rate-limits.sh" windows 2>/dev/null)" || return 1
  [ -n "$records" ] || return 1
  while IFS="$tab" read -r name percent resets_at state label; do
    case "$name" in
      five_hour) line="$line_five_hour" ;;
      seven_day) line="$line_seven_day" ;;
      *) continue ;;
    esac
    [ "$state" = live ] || continue
    [[ "$percent" =~ ^[0-9]{1,3}$ ]] && [[ "$resets_at" =~ ^[0-9]{1,12}$ ]] || continue
    [ -n "$label" ] || continue
    percent=$((10#$percent))
    resets_at=$((10#$resets_at))
    [ "$percent" -ge "$line" ] || continue
    if [ -z "$chosen_name" ] || [ "$resets_at" -gt "$chosen_resets" ] ||
      { [ "$resets_at" -eq "$chosen_resets" ] && [ "$name" = seven_day ]; }; then
      chosen_name="$name" chosen_percent="$percent" chosen_line="$line" chosen_resets="$resets_at" chosen_label="$label"
    fi
  done <<<"$records"
  [ -n "$chosen_name" ] || return 1
  pin="$(LC_ALL=C jq -cn --argjson resets_at "$chosen_resets" '
    ((($resets_at + 120) / 60 | ceil) * 60) as $epoch
    | def part($format): $epoch | strflocaltime($format) | sub("^0(?=[0-9])"; "") | tonumber;
    {resume_minute: part("%M"), resume_hour: part("%H"), resume_day: part("%d"), resume_month: part("%m")}')" || return 1
  pause_job="$(jq -cn --arg window "$chosen_name" --argjson used_percentage "$chosen_percent" --argjson line "$chosen_line" \
    --argjson resets_at "$chosen_resets" --arg resets_label "$chosen_label" --argjson pin "$pin" \
    '{job: "pause", window: $window, used_percentage: $used_percentage, line: $line, resets_at: $resets_at, resets_label: $resets_label} + $pin')" || return 1
  printf '%s\n' "$pause_job"
  printf 'gaia-next: %s usage at %s%% (line %s); no new job until %s\n' "$chosen_name" "$chosen_percent" "$chosen_line" "$chosen_label" >&2
}
