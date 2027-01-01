#!/usr/bin/env bash
# Stop and SessionStart hook: launches the usage flusher detached and returns,
# so spend is recorded while transcripts still exist. A Stop also stores the
# session's effort level, which the usage record of a run reads for its other
# sessions, detached too because finding the main checkout runs git. Stop fires
# every turn, so the synchronous path is a cheap gate plus forks; it reads no
# transcript byte and never parses the flusher. Always exits 0, prints nothing,
# decides nothing.

set -uo pipefail
trap 'exit 0' ERR

command -v jq >/dev/null 2>&1 || exit 0

payload=$(cat)
fields=$(jq -r '[.hook_event_name // "", .session_id // "", .transcript_path // "", (.stop_hook_active // false | tostring),
  ((.effort.level? | strings) // ""), ((.cwd | strings) // "")] | join("\u001f")' <<<"$payload") || exit 0
IFS=$'\037' read -r event session_id transcript_path active effort_level cwd <<<"$fields"
[ -n "$session_id" ] || exit 0
[ "$event" = "Stop" ] && [ "$active" = "true" ] && exit 0

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)" || exit 0

# store_effort: a turn that ends with no valid level removes the stored one, so a
# run never records an earlier turn's level. A payload outside a git checkout
# leaves it as it is.
store_effort() {
  local main_root now
  # shellcheck source=/dev/null
  . "$here/../../.gaia/scripts/main-root-lib.sh" && . "$here/../../.gaia/scripts/effort-lib.sh" || return 0
  # A payload that names no folder leaves only this hook's own checkout.
  main_root="$(gaia_resolve_main_root "${cwd:-$here}")" || return 0
  if gaia_is_effort_level "$effort_level"; then
    now="$(date +%s)" || return 0
    gaia_effort_write "$main_root" "$session_id" "$effort_level" "$now"
  else
    gaia_effort_remove "$main_root" "$session_id"
  fi
}
if [ "$event" = "Stop" ]; then
  store_effort </dev/null >/dev/null 2>&1 &
  disown "$!" 2>/dev/null || true
fi

flusher="$here/../../.gaia/scripts/usage-flush.sh"
[ -f "$flusher" ] || exit 0

# String work only: the flusher's projects root is two levels above the
# transcript, and reading the file here would put a turn-synchronous read on
# every Stop.
root_args=()
case "$transcript_path" in
  */*/*)
    pr="${transcript_path%/*}"
    pr="${pr%/*}"
    [ -n "$pr" ] && root_args=(--projects-root "$pr")
    ;;
esac

# The redirects are what release the hook's pipes; without them the harness
# waits for the flusher to exit.
if [ "$event" = "Stop" ]; then
  "${BASH:-bash}" "$flusher" --session "$session_id" --transcript "$transcript_path" --finished-main \
    ${root_args[@]+"${root_args[@]}"} </dev/null >/dev/null 2>&1 &
else
  "${BASH:-bash}" "$flusher" --sweep --self-session "$session_id" \
    ${root_args[@]+"${root_args[@]}"} </dev/null >/dev/null 2>&1 &
fi
disown "$!" 2>/dev/null || true
exit 0
