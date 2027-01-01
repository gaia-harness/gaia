# shellcheck shell=bash
#
# Display source of the usage windows for the GAIA statusline. Sourced by
# gaia-statusline.sh as "$GAIA_DIRECTORY/statusline/rate-limits-reading.sh"; defines
# one function and runs nothing at source time.
#
# A window Claude Code hands the statusline is drawn from that figure, or as
# `reset` once its reset time has passed. Each other window comes from the
# stored readings, which this file never writes: the usage mod
# (.claude/skills/gaia-usage) does. The file shape, the choice between sessions
# and the bands live in scripts/rate-limits-lib.sh.
#
# Silent by design, like the rest of the statusline: a failure never prints and
# never stops the render.

# gaia_statusline_rate_limits <main-root> <now> <session-id> <five_hour_percentage> <five_hour_resets_at> <seven_day_percentage> <seven_day_resets_at>
# Sets _GAIA_RATE_LIMITS_FIVE_HOUR_PERCENTAGE, _GAIA_RATE_LIMITS_FIVE_HOUR_RESETS_AT,
# _GAIA_RATE_LIMITS_SEVEN_DAY_PERCENTAGE and _GAIA_RATE_LIMITS_SEVEN_DAY_RESETS_AT:
# each percentage is a whole number, `reset` or empty. Only the 5-hour and 7-day
# windows are ever drawn. Always returns 0.
gaia_statusline_rate_limits() {
  local root="${1:-}" now="${2:-}" session_id="${3:-}" mode=display
  local records="" kind name percentage resets_at
  _GAIA_RATE_LIMITS_FIVE_HOUR_PERCENTAGE="${4:-}"
  _GAIA_RATE_LIMITS_FIVE_HOUR_RESETS_AT="${5:-}"
  _GAIA_RATE_LIMITS_SEVEN_DAY_PERCENTAGE="${6:-}"
  _GAIA_RATE_LIMITS_SEVEN_DAY_RESETS_AT="${7:-}"

  if [ -z "$_GAIA_RATE_LIMITS_FIVE_HOUR_PERCENTAGE" ] || [ -z "$_GAIA_RATE_LIMITS_SEVEN_DAY_PERCENTAGE" ]; then
    # With one window in hand the session's account is known, and another
    # session's reading may belong to another account: only the own file counts.
    [ -z "$_GAIA_RATE_LIMITS_FIVE_HOUR_PERCENTAGE$_GAIA_RATE_LIMITS_SEVEN_DAY_PERCENTAGE" ] || mode=windows
    if command -v gaia_rate_limits_report >/dev/null 2>&1; then
      records=$(gaia_rate_limits_report "$root" "$now" "$mode" "$session_id" 2>/dev/null) || records=""
    fi
    while IFS=$'\t' read -r kind name percentage resets_at _; do
      [ "$kind" = window ] || continue
      case "$name" in
        five_hour)
          [ -z "$_GAIA_RATE_LIMITS_FIVE_HOUR_PERCENTAGE" ] || continue
          _GAIA_RATE_LIMITS_FIVE_HOUR_PERCENTAGE="$percentage"
          _GAIA_RATE_LIMITS_FIVE_HOUR_RESETS_AT="$resets_at"
          ;;
        seven_day)
          [ -z "$_GAIA_RATE_LIMITS_SEVEN_DAY_PERCENTAGE" ] || continue
          _GAIA_RATE_LIMITS_SEVEN_DAY_PERCENTAGE="$percentage"
          _GAIA_RATE_LIMITS_SEVEN_DAY_RESETS_AT="$resets_at"
          ;;
      esac
    done <<<"$records"
  fi

  # An idle session keeps handing over the figure of a window that has reset.
  if [ -n "$_GAIA_RATE_LIMITS_FIVE_HOUR_PERCENTAGE" ] && [ "${_GAIA_RATE_LIMITS_FIVE_HOUR_RESETS_AT:-$((now + 1))}" -le "$now" ]; then
    _GAIA_RATE_LIMITS_FIVE_HOUR_PERCENTAGE=reset
  fi
  if [ -n "$_GAIA_RATE_LIMITS_SEVEN_DAY_PERCENTAGE" ] && [ "${_GAIA_RATE_LIMITS_SEVEN_DAY_RESETS_AT:-$((now + 1))}" -le "$now" ]; then
    _GAIA_RATE_LIMITS_SEVEN_DAY_PERCENTAGE=reset
  fi
  return 0
}
