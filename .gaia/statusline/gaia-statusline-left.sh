# shellcheck shell=bash
#
# Default left side of the GAIA statusline; gaia-statusline.sh's left-side
# resolution decides when it renders. Sourced by gaia-statusline.sh as
# "$GAIA_DIRECTORY/statusline/gaia-statusline-left.sh"; defines functions and constants and runs
# nothing else at source time.
#
# Shape: project | branch | model (effort) | context bar | 5-hour usage | 7-day
# usage. The project is the MAIN checkout's folder name, so a linked worktree
# shows the main project; the branch carries a tree marker inside a linked
# worktree. A usage window renders from the payload or the stored readings
# (see rate-limits-reading.sh), so no plan logic lives here;
# a window absent from both is not drawn.
#
# The context percentage is Claude Code's own, a share of the session's
# auto-compact setting. Its colors only show that a compaction is near: nothing
# acts on them, and compaction runs a little before 100%. The usage windows turn
# yellow and red at the percentages a person can set, which the caller hands
# over. Hot path: bash arithmetic and builtins only, plus
# the one git call for the branch.

GAIA_CONTEXT_BAR_YELLOW_PERCENTAGE=70
GAIA_CONTEXT_BAR_RED_PERCENTAGE=80

# gaia_statusline_usage_segment <icon> <percentage|reset> <resets_at_epoch_seconds> <yellow> <red> <countdown_from: yellow|red> <now>
# Sets _GAIA_STATUSLINE_USAGE_SEGMENT rather than printing, so the hot path forks
# no subshell for it. The countdown shows once the reset time decides what
# happens next: from yellow for the 5-hour window, whose reset is near enough to
# plan around, and from red for the 7-day window, whose reset can still be days
# off at yellow. Red wins when yellow is at or above it. `reset` means the
# window's reset time has passed: no percentage and no countdown.
gaia_statusline_usage_segment() {
  local icon="${1:-}" percentage="${2:-}" resets_at="${3:-}" yellow="${4:-}" red="${5:-}" countdown_from="${6:-}" now="${7:-}"
  local color=$'\033[01;32m' reset=$'\033[00m' countdown="" has_countdown="" seconds_left minutes_left days hours minutes
  _GAIA_STATUSLINE_USAGE_SEGMENT=""
  [ -n "$percentage" ] || return 0
  [ -n "$yellow" ] && [ -n "$red" ] || return 0
  if [ "$percentage" = "reset" ]; then
    _GAIA_STATUSLINE_USAGE_SEGMENT="${icon} ${color}reset${reset}"
    return 0
  fi
  if [ "$percentage" -ge "$red" ]; then
    color=$'\033[01;31m'
    has_countdown=1
  elif [ "$percentage" -ge "$yellow" ]; then
    color=$'\033[01;33m'
    [ "$countdown_from" != yellow ] || has_countdown=1
  fi
  if [ -n "$has_countdown" ]; then
    if [ -n "$resets_at" ] && [ -n "$now" ]; then
      seconds_left=$((resets_at - now))
      if [ "$seconds_left" -gt 0 ]; then
        # Rounded up so the final minute reads 1m rather than 0m.
        minutes_left=$(((seconds_left + 59) / 60))
        days=$((minutes_left / 1440))
        hours=$((minutes_left % 1440 / 60))
        minutes=$((minutes_left % 60))
        if [ "$days" -gt 0 ]; then
          countdown=" (${days}d${hours}h)"
        elif [ "$hours" -gt 0 ]; then
          countdown=" (${hours}h${minutes}m)"
        else
          countdown=" (${minutes}m)"
        fi
      fi
    fi
  fi
  _GAIA_STATUSLINE_USAGE_SEGMENT="${icon} ${color}${percentage}%${reset}${countdown}"
}

# gaia_statusline_left <state-root> <session-directory> <is-worktree> <model> <effort> <context_percentage> <five_hour_percentage> <five_hour_resets_at> <seven_day_percentage> <seven_day_resets_at> <now> <usage levels>
# Sets _GAIA_STATUSLINE_LEFT to the rendered string (ANSI escapes included); returns 1
# and leaves it empty when there is nothing to show. The context percentage
# arrives as a whole number, the usage percentages as whole numbers or `reset`,
# and the usage levels as autonomy_usage_levels prints them.
gaia_statusline_left() {
  local root="${1:-}" session_directory="${2:-}" is_worktree="${3:-}" model="${4:-}" effort="${5:-}"
  local context_percentage="${6:-}"
  local five_hour_percentage="${7:-}" five_hour_resets_at="${8:-}" seven_day_percentage="${9:-}" seven_day_resets_at="${10:-}" now="${11:-}"
  local five_hour_yellow="" five_hour_red="" seven_day_yellow="" seven_day_red="" levels="${12:-}"
  local escape_character=$'\033' reset=$'\033[00m' rendered="" separator=" │ " project branch effort_capitalized
  local filled i bar="" color
  _GAIA_STATUSLINE_LEFT=""

  project="${root##*/}"
  [ -n "$project" ] && rendered="${escape_character}[01;34m${project}${reset}"

  if [ -n "$session_directory" ]; then
    branch=$(git -C "$session_directory" --no-optional-locks rev-parse --abbrev-ref HEAD 2>/dev/null) || branch=""
    if [ -n "$branch" ]; then
      [ "$is_worktree" = "true" ] && branch="🌳 ${branch}"
      rendered="${rendered:+$rendered$separator}${escape_character}[01;32m${branch}${reset}"
    fi
  fi

  model="${model#Claude }"
  if [ -n "$effort" ]; then
    case "$effort" in
      xhigh) effort_capitalized="XHigh" ;;
      low) effort_capitalized="Low" ;;
      medium) effort_capitalized="Medium" ;;
      high) effort_capitalized="High" ;;
      max) effort_capitalized="Max" ;;
      *) effort_capitalized="$effort" ;;
    esac
    model="${model:+$model }(${effort_capitalized})"
  fi
  [ -n "$model" ] && rendered="${rendered:+$rendered$separator}${escape_character}[01;36m${model}${reset}"

  if [ -n "$context_percentage" ]; then
    filled=$(((context_percentage + 5) / 10))
    [ "$filled" -gt 10 ] && filled=10
    i=0
    while [ "$i" -lt 10 ]; do
      if [ "$i" -lt "$filled" ]; then bar="${bar}▓"; else bar="${bar}░"; fi
      i=$((i + 1))
    done
    color="${escape_character}[01;32m"
    if [ "$context_percentage" -ge "$GAIA_CONTEXT_BAR_RED_PERCENTAGE" ]; then
      color="${escape_character}[01;31m"
    elif [ "$context_percentage" -ge "$GAIA_CONTEXT_BAR_YELLOW_PERCENTAGE" ]; then
      color="${escape_character}[01;33m"
    fi
    rendered="${rendered:+$rendered$separator}${color}${bar}${reset} ${context_percentage}%"
  fi

  # Split without a here-string, which bash 3.2 writes to a file.
  five_hour_yellow="${levels%% *}" levels="${levels#* }"
  five_hour_red="${levels%% *}" levels="${levels#* }"
  seven_day_yellow="${levels%% *}" seven_day_red="${levels#* }"
  gaia_statusline_usage_segment "🕔" "$five_hour_percentage" "$five_hour_resets_at" "$five_hour_yellow" "$five_hour_red" yellow "$now"
  [ -n "$_GAIA_STATUSLINE_USAGE_SEGMENT" ] && rendered="${rendered:+$rendered$separator}${_GAIA_STATUSLINE_USAGE_SEGMENT}"
  gaia_statusline_usage_segment "📅" "$seven_day_percentage" "$seven_day_resets_at" "$seven_day_yellow" "$seven_day_red" red "$now"
  [ -n "$_GAIA_STATUSLINE_USAGE_SEGMENT" ] && rendered="${rendered:+$rendered$separator}${_GAIA_STATUSLINE_USAGE_SEGMENT}"

  [ -n "$rendered" ] || return 1
  _GAIA_STATUSLINE_LEFT="$rendered"
}
