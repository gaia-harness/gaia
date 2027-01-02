#!/bin/bash
# Prints the due GAIA nudges as JSON for the GAIA mod, which draws them as
# buttons above the prompt.
#
#   nudges-json.sh [--refresh] <session directory>
#
# {"place": "statusline" | "buttons",
#  "nudges": [{"text": "🐛 /gaia-debt (5)", "command": "gaia-debt"}]}
#
# The most urgent nudge comes first. `place` says where a terminal shows them;
# the mod draws them in every other app whatever it says. `command` has no
# leading slash, and is null for a nudge that only informs.
#
# --refresh first runs the two background refreshers to their end. They reach
# the network, and return at once when nothing is due.
#
# Exits 1 and prints nothing when the list cannot be built: a nudge script is
# missing or unreadable, or jq fails. An unreadable cache file only leaves its
# nudges out.

# The mod can be loaded from the main checkout while the session runs in a
# linked worktree, so the state comes from the session's directory and never
# from this script's own path, as in gaia-statusline.sh.
GAIA_DIRECTORY="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

is_refresh="false"
if [ "${1:-}" = "--refresh" ]; then
  is_refresh="true"
  shift
fi
session_directory="${1:-}"

# shellcheck source=/dev/null
. "$GAIA_DIRECTORY/scripts/main-root-lib.sh" 2>/dev/null
# shellcheck source=/dev/null
. "$GAIA_DIRECTORY/statusline/nudges.sh" 2>/dev/null || exit 1
# gaia_nudges_read leaves the list empty without this file, which would print as
# nothing due.
[ -r "$GAIA_DIRECTORY/statusline/nudges-setup.sh" ] || exit 1

state_root=""
if command -v gaia_resolve_main_root >/dev/null 2>&1; then
  state_root="$(gaia_resolve_main_root "$session_directory" 2>/dev/null)"
fi
[ -n "$state_root" ] || state_root="$(cd "$GAIA_DIRECTORY/.." && pwd)"

is_worktree="false"
if command -v gaia_is_linked_worktree >/dev/null 2>&1 && gaia_is_linked_worktree "$session_directory"; then
  is_worktree="true"
fi

# The main checkout's own copies, because check-updates.sh measures the files of
# the checkout it sits in.
if [ "$is_refresh" = "true" ] && [ "$is_worktree" != "true" ]; then
  for refresher in check-updates.sh debt-count-refresh.sh; do
    if [ -x "$state_root/.gaia/scripts/$refresher" ]; then
      (cd "$state_root" && exec bash "$state_root/.gaia/scripts/$refresher") </dev/null >/dev/null 2>&1 &
    fi
  done
  wait
fi

dense_small=() dense_large=() dense_mid=() dense_icon=()
gaia_nudges_read "$GAIA_DIRECTORY" "$state_root" "$is_worktree" 2>/dev/null

# A button shows the statusline's Medium form: a short reason, such as a count.
# A nudge without one shows its full text.
for index in "${!dense_small[@]}"; do
  text="${dense_large[index]}"
  [ -z "${dense_mid[index]}" ] || text="${dense_small[index]} (${dense_mid[index]})"
  printf '%s %s\037%s\n' "${dense_icon[index]}" "$text" "${dense_small[index]}"
done | jq -Rsc --arg place "$(gaia_nudges_place "$state_root" 2>/dev/null)" '{
  place: $place,
  nudges: (split("\n") | map(select(. != "") | split("\u001f")
    | {text: .[0], command: (if .[1] | startswith("/") then .[1][1:] else null end)}))
}' 2>/dev/null || exit 1
