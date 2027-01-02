#!/usr/bin/env bash
# The per-session rate-limit reading, from the command line.
#
#   rate-limits.sh read                           print one line per window, or
#                                                 `no reading`; always exits 0
#   rate-limits.sh windows                        print one tab-separated record per
#                                                 window of the session's own file,
#                                                 five_hour first, or nothing:
#                                                 <name> <whole %> <resets_at epoch>
#                                                 <live|reset> <resets HH:MM or Ddd HH:MM>;
#                                                 always exits 0
#   rate-limits.sh write <session-id> '<json>'    write one session's reading
#                                                 through the library's writer;
#                                                 exits with its return code (0
#                                                 written or unchanged, 1 write
#                                                 failed, 2 invalid reading)
#   rate-limits.sh levels                         print the percentages a person
#                                                 can set, as JSON:
#                                                 {"five_hour":{"yellow":75,"red":90},"seven_day":{...}}
#   rate-limits.sh write-levels <five_hour|seven_day> <yellow> <red>
#                                                 set one window's two; exits 0
#                                                 written, 1 write failed, 2 not
#                                                 whole numbers from 1 to 100
#
# GAIA's mod runs the last two and both write verbs. Claude may run neither write
# verb (.claude/hooks/block-audit-loop-write.sh): only a person changes the
# percentages, by typing /gaia-limits.
#
# `read` shows only the windows of the session CLAUDE_CODE_SESSION_ID names
# (Claude Code exports it to Bash tool commands) once that session has a valid
# reading file, else, per window, the reading whose figure changed most
# recently across sessions; a value that is not UUID-shaped reads as absent. `write` refuses a
# session id that is not UUID-shaped (usage, exit 2), since the id forms the file's path.
#
# `windows` never falls back to another session's file: it prints nothing when
# the session id is absent or not UUID-shaped or the own file is missing or invalid.
#
# Any other verb or argument count prints usage on stderr and exits 2. The
# main checkout comes from the working directory, so a linked worktree reads
# and writes the main checkout's files; outside a repository it falls back to
# this script's own checkout. GAIA_RATE_LIMITS_NOW and TZ pin the clock and the
# time zone.

set -uo pipefail

_rate_limits_script_directory="${BASH_SOURCE[0]%/*}"
[ "$_rate_limits_script_directory" = "${BASH_SOURCE[0]}" ] && _rate_limits_script_directory=.

_rate_limits_usage() {
  printf 'usage: bash .gaia/scripts/rate-limits.sh read\n       bash .gaia/scripts/rate-limits.sh windows\n       bash .gaia/scripts/rate-limits.sh write <session-id> <input-json>\n       bash .gaia/scripts/rate-limits.sh levels\n       bash .gaia/scripts/rate-limits.sh write-levels <five_hour|seven_day> <yellow> <red>\n' >&2
}

_rate_limits_main_root() {
  local root=""
  # shellcheck source=.gaia/scripts/main-root-lib.sh
  if . "$_rate_limits_script_directory/main-root-lib.sh" 2>/dev/null; then
    root=$(gaia_resolve_main_root "$PWD" 2>/dev/null) || root=""
  fi
  if [ -z "$root" ]; then
    root=$(cd "$_rate_limits_script_directory/../.." 2>/dev/null && pwd -P) || root=""
  fi
  [ -n "$root" ] || return 1
  printf '%s\n' "$root"
}

# _rate_limits_levels <main-root>: set the four percentages. autonomy-lib.sh owns
# their place, their rules and their defaults.
_rate_limits_levels() {
  # shellcheck source=.gaia/scripts/autonomy-lib.sh
  . "$_rate_limits_script_directory/autonomy-lib.sh" 2>/dev/null || return 1
  read -r five_hour_yellow five_hour_red seven_day_yellow seven_day_red <<<"$(autonomy_usage_levels "$1")"
}

_rate_limits_read() {
  local root now records line five_hour_yellow five_hour_red seven_day_yellow seven_day_red
  # shellcheck source=.gaia/scripts/rate-limits-lib.sh
  if . "$_rate_limits_script_directory/rate-limits-lib.sh" 2>/dev/null \
    && root=$(_rate_limits_main_root) \
    && now=$(gaia_rate_limits_now) \
    && _rate_limits_levels "$root" \
    && records=$(gaia_rate_limits_report "$root" "$now" reader "${CLAUDE_CODE_SESSION_ID:-}" "$five_hour_red" "$seven_day_red") \
    && [ -n "$records" ]; then
    while IFS= read -r line; do
      case $line in
        line$'\t'*) printf '%s\n' "${line#line$'\t'}" ;;
      esac
    done <<<"$records"
    return 0
  fi
  printf 'no reading\n'
}

_rate_limits_windows() {
  local root now records line
  # shellcheck source=.gaia/scripts/rate-limits-lib.sh
  . "$_rate_limits_script_directory/rate-limits-lib.sh" 2>/dev/null \
    && root=$(_rate_limits_main_root) \
    && now=$(gaia_rate_limits_now) \
    && records=$(gaia_rate_limits_report "$root" "$now" windows "${CLAUDE_CODE_SESSION_ID:-}") \
    && [ -n "$records" ] || return 0
  while IFS= read -r line; do
    case $line in
      window$'\t'*) printf '%s\n' "${line#window$'\t'}" ;;
    esac
  done <<<"$records"
}

_rate_limits_write() {
  local root now
  # shellcheck source=.gaia/scripts/rate-limits-lib.sh
  . "$_rate_limits_script_directory/rate-limits-lib.sh" 2>/dev/null || {
    printf 'rate-limits: cannot load %s\n' "$_rate_limits_script_directory/rate-limits-lib.sh" >&2
    return 1
  }
  gaia_is_session_id "$1" || {
    _rate_limits_usage
    return 2
  }
  root=$(_rate_limits_main_root) || return 1
  now=$(gaia_rate_limits_now) || return 1
  gaia_rate_limits_write "$root" "$now" "$1" "$2"
}

_rate_limits_print_levels() {
  local root five_hour_yellow five_hour_red seven_day_yellow seven_day_red
  root=$(_rate_limits_main_root) && _rate_limits_levels "$root" || return 1
  printf '{"five_hour":{"yellow":%s,"red":%s},"seven_day":{"yellow":%s,"red":%s}}\n' \
    "$five_hour_yellow" "$five_hour_red" "$seven_day_yellow" "$seven_day_red"
}

# The file also holds the autonomy switch, so every other field is kept and a
# file that is not an object is left alone. The two deleted fields belong to no
# GAIA feature any more, and left in they would make the whole file unreadable.
_rate_limits_write_levels() {
  local root file folder temporary_file pattern='^([1-9][0-9]?|100)$'
  case "$1" in five_hour | seven_day) ;; *) _rate_limits_usage; return 2 ;; esac
  [[ $2 =~ $pattern ]] && [[ $3 =~ $pattern ]] || { _rate_limits_usage; return 2; }
  root=$(_rate_limits_main_root) || return 1
  # shellcheck source=.gaia/scripts/autonomy-lib.sh
  . "$_rate_limits_script_directory/autonomy-lib.sh" 2>/dev/null || return 1
  file=$(autonomy_file "$root") || return 1
  folder="${file%/*}"
  [ ! -L "$folder" ] && [ ! -L "$file" ] && mkdir -p "$folder" 2>/dev/null || return 1
  temporary_file="$file.tmp.$$"
  if { if [ -e "$file" ]; then cat "$file"; else printf '{}'; fi; } 2>/dev/null \
    | jq -e --arg window "$1" --argjson yellow "$2" --argjson red "$3" '
      if type != "object" then error("not an object")
      else del(.audit_extra_units_per_pr, .audit_units_pool)
        | .["usage_yellow_" + $window] = $yellow | .["usage_line_" + $window] = $red end' >"$temporary_file" 2>/dev/null \
    && mv -f "$temporary_file" "$file" 2>/dev/null; then
    return 0
  fi
  rm -f "$temporary_file" 2>/dev/null
  return 1
}

case "${1-}" in
  read)
    [ $# -eq 1 ] || { _rate_limits_usage; exit 2; }
    _rate_limits_read
    exit 0
    ;;
  windows)
    [ $# -eq 1 ] || { _rate_limits_usage; exit 2; }
    _rate_limits_windows
    exit 0
    ;;
  write)
    [ $# -eq 3 ] || { _rate_limits_usage; exit 2; }
    _rate_limits_write "$2" "$3"
    exit $?
    ;;
  levels)
    [ $# -eq 1 ] || { _rate_limits_usage; exit 2; }
    _rate_limits_print_levels
    exit $?
    ;;
  write-levels)
    [ $# -eq 4 ] || { _rate_limits_usage; exit 2; }
    _rate_limits_write_levels "$2" "$3" "$4"
    exit $?
    ;;
  *)
    _rate_limits_usage
    exit 2
    ;;
esac
