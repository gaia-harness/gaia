# shellcheck shell=bash
#
# The per-session effort reading: the level a session last ended a turn at, in
# <main>/.gaia/local/cache/shared/effort/<session_id>.json. The end-of-turn
# hook (usage-capture.sh) writes it, and `usage.sh record` reads it for the
# sessions of a run other than the one recording.
#
# Sourcing defines functions and one constant and runs no external command.
# Returns 1 when session-id-lib.sh, which must sit beside this file, cannot be
# loaded. Bash 3.2 compatible, never `cd`s, and has no `set -e`.

_gaia_effort_library_directory="${BASH_SOURCE[0]%/*}"
[ "$_gaia_effort_library_directory" = "${BASH_SOURCE[0]}" ] && _gaia_effort_library_directory=.
# shellcheck source=.gaia/scripts/session-id-lib.sh
. "$_gaia_effort_library_directory/session-id-lib.sh" || return 1

GAIA_EFFORT_FILE_VERSION=1

# gaia_is_effort_level <level>: rc 0 for a level Claude Code reports.
gaia_is_effort_level() {
  case "${1:-}" in
    low | medium | high | xhigh | max) return 0 ;;
    *) return 1 ;;
  esac
}

# gaia_effort_file <main-root> <session_id>: print the effort file path.
gaia_effort_file() {
  gaia_is_session_id "${2:-}" || return 1
  printf '%s/.gaia/local/cache/shared/effort/%s.json\n' "${1:-}" "$2"
}

# gaia_effort_write <main-root> <session_id> <level> <epoch>
# Atomic: write <file>.tmp.$$ beside the target, then mv -f. The `.tmp.<pid>`
# pattern is what the state housekeeping sweep removes when orphaned.
gaia_effort_write() {
  local root="${1:-}" session_id="${2:-}" level="${3:-}" epoch="${4:-}"
  local integer_pattern='^[0-9]{1,12}$' file directory temporary_file
  gaia_is_effort_level "$level" || return 1
  [[ $epoch =~ $integer_pattern ]] || return 1
  file=$(gaia_effort_file "$root" "$session_id") || return 1
  directory="${file%/*}"
  mkdir -p "$directory" 2>/dev/null || return 1
  temporary_file="$file.tmp.$$"
  printf '{"version":%s,"session_id":"%s","effort":"%s","written_at":%s}\n' \
    "$GAIA_EFFORT_FILE_VERSION" "$session_id" "$level" "$epoch" >"$temporary_file" 2>/dev/null || { rm -f "$temporary_file"; return 1; }
  mv -f "$temporary_file" "$file" 2>/dev/null || { rm -f "$temporary_file"; return 1; }
}

# gaia_effort_remove <main-root> <session_id>: drop the stored reading, if any.
gaia_effort_remove() {
  local file
  file=$(gaia_effort_file "${1:-}" "${2:-}") || return 1
  rm -f "$file" 2>/dev/null
}

# gaia_effort_read <main-root> <session_id>: print the level and return 0, or
# print nothing and return 1. No freshness window: the value is the level last
# seen, whatever its age, and the directory's age sweep bounds it.
gaia_effort_read() {
  local file level
  file=$(gaia_effort_file "${1:-}" "${2:-}") || return 1
  [ -f "$file" ] || return 1
  command -v jq >/dev/null 2>&1 || return 1
  level=$(jq -r --argjson version "$GAIA_EFFORT_FILE_VERSION" --arg session_id "$2" '
    if type == "object" and .version == $version and .session_id == $session_id and (.effort | type) == "string"
    then .effort else empty end' "$file" 2>/dev/null) || return 1
  gaia_is_effort_level "$level" || return 1
  printf '%s\n' "$level"
}
