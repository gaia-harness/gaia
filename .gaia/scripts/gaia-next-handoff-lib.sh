# shellcheck shell=bash
#
# The picker's band handoff: before any queue tier, a session whose own context
# reading (any age: context only grows within a session, except after
# compaction) is at the red band or past it is handed a `handoff` object
# instead of a job.
#
# Reads only. Every unknown (no session id, no usable reading) is no handoff:
# the picker never hides work it cannot account for.

_gaia_next_handoff_directory="${BASH_SOURCE[0]%/*}"
[ "$_gaia_next_handoff_directory" = "${BASH_SOURCE[0]}" ] && _gaia_next_handoff_directory="."
# shellcheck source=/dev/null
. "$_gaia_next_handoff_directory/context-any-age-lib.sh" || return 2

# gaia_next_band_handoff <main-root>: when this session's context is at the red
# band or past it, print the `handoff` job object, say so on stderr and return
# 0; every other case returns 1 with nothing printed.
gaia_next_band_handoff() {
  local main_root="${1-}" session_id="${CLAUDE_CODE_SESSION_ID:-}" now="${EPOCHSECONDS:-}"
  local reading used_tokens window compaction line band save_path
  [ -n "$now" ] || now="$(date +%s)"
  reading="$(gaia_context_read_any_age "$main_root" "$session_id" "$now")" || return 1
  read -r used_tokens window <<<"$reading"
  compaction="$(gaia_context_session_compaction "$main_root" "$session_id" "$window")" || return 1
  line="$(gaia_context_effective_line "$main_root" "$window" "$compaction")" || return 1
  band="$(gaia_context_band "$used_tokens" "$window" "$line" "$compaction")" || return 1
  gaia_context_band_at_or_past_line "$band" || return 1
  save_path="$(gaia_context_session_save_path "$main_root" "$session_id")" || return 1
  jq -cn --arg band "$band" --argjson used_tokens "$used_tokens" --argjson window "$window" --arg save_path "$save_path" \
    '{job: "handoff", band: $band, used_tokens: $used_tokens, context_window_size: $window, save_path: $save_path}' || return 1
  printf 'gaia-next: context at the %s band (%s tokens); no new job this session\n' "$band" "$used_tokens" >&2
}
