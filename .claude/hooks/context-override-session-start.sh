#!/usr/bin/env bash
# SessionStart hook (startup|resume): shows the person a context checkpoint
# override that is off, clamped or invalid, at every start while the file stays
# that way. The status comes from context-checkpoint-lib.sh; the text is owned
# here. It goes out as systemMessage, which only the person sees, and as
# additionalContext so Claude can answer questions about it.
# Silent when the override is absent or in range.
#
# The main root comes from the payload cwd; with no jq to read the payload, the
# hook's own working directory stands in. The compaction point that sets the
# override's maximum is resolved for the payload's model on the default
# window, since the hook reads no window. Every path
# exits 0: a warning that cannot be shown never blocks a session.

set -uo pipefail
trap 'exit 0' ERR

here="${BASH_SOURCE[0]}"
case "$here" in */*) here="${here%/*}" ;; *) here=. ;; esac
scripts="$here/../../.gaia/scripts"

payload=$(cat) || payload=""

# shellcheck source=/dev/null
. "$scripts/main-root-lib.sh" 2>/dev/null || exit 0
# shellcheck source=/dev/null
. "$scripts/context-checkpoint-lib.sh" 2>/dev/null || exit 0

# thousands <whole number>: the number with comma separators.
thousands() {
  local digits="$1" grouped=""
  while [ "${#digits}" -gt 3 ]; do
    grouped=",${digits:${#digits}-3}$grouped"
    digits="${digits:0:${#digits}-3}"
  done
  printf '%s%s\n' "$digits" "$grouped"
}

# window_label <tokens>: the window as millions or thousands, such as 1M.
window_label() {
  if [ $(($1 % 1000000)) -eq 0 ]; then printf '%sM\n' "$(($1 / 1000000))"
  else printf '%sK\n' "$(($1 / 1000))"; fi
}

# file_warning <main-root> <compaction_tokens>: print the one-line warning for
# an override that is off, clamped or invalid and return 0; print nothing and
# return 1 when it is absent or in range. Each one names the file and the fix.
file_warning() {
  local file="${1:-}/.gaia/local/protected/checkpoint-override.json" compaction="${2:-}" status read_value
  local used_tokens maximum_tokens minimum maximum default_tokens compaction_text window
  read -r status used_tokens read_value <<<"$(gaia_context_override_state "${1:-}" "$compaction")"
  maximum_tokens=$(gaia_context_ask_tokens_maximum "$compaction") || return 1
  # The used value is the lib's own clamp result for clamped-low (the minimum),
  # clamped-high (the maximum) and invalid (the default). Off reads 0, so its
  # warning names no default figure.
  default_tokens=$used_tokens
  minimum=$(thousands "$used_tokens")
  maximum=$(thousands "$maximum_tokens")
  default_tokens=$(thousands "$default_tokens")
  compaction_text=$(thousands "$compaction")
  window=$(window_label "$GAIA_CONTEXT_DEFAULT_WINDOW")
  case "$status" in
    off) printf 'GAIA context checkpoint is OFF: %s sets ask_tokens to 0, so GAIA neither warns nor hands off before Claude Code auto-compacts (near %s tokens on a %s window), which can lose work in flight. Not recommended: remove the key to restore the default.\n' "$file" "$compaction_text" "$window" ;;
    clamped-low) printf 'WARNING: GAIA context checkpoint override raised to its minimum: %s sets ask_tokens to %s, below the %s minimum, so %s is used. Set ask_tokens from %s to %s (the maximum on a %s window).\n' "$file" "$read_value" "$minimum" "$minimum" "$used_tokens" "$maximum_tokens" "$window" ;;
    clamped-high) printf 'WARNING: GAIA context checkpoint override capped: %s sets ask_tokens to %s, above the %s limit, which leaves room for a handoff before Claude Code auto-compacts near %s tokens on a %s window, so %s is used. Raising Claude Code'"'"'s compaction point with /autocompact lifts the checkpoint line; ask_tokens 0 turns the checkpoint off and does not let a session run past compaction.\n' "$file" "$read_value" "$maximum" "$compaction_text" "$window" "$maximum" ;;
    invalid) printf 'WARNING: GAIA context checkpoint override is invalid: %s is not {"version":1,"context_checkpoint":{"ask_tokens":<whole number>}}, or jq is not installed, so the %s default is used. Fix or delete the file.\n' "$file" "$default_tokens" ;;
    *) return 1 ;;
  esac
}

cwd=""
model=""
if command -v jq >/dev/null 2>&1; then
  cwd=$(jq -r '.cwd // "" | strings' <<<"$payload" 2>/dev/null) || cwd=""
  model=$(jq -r '.model | if type == "object" then .id else . end | strings' <<<"$payload" 2>/dev/null) || model=""
fi
case "$cwd" in /*) ;; *) cwd="" ;; esac
if [ -n "$cwd" ]; then
  main_root=$(gaia_resolve_main_root "$cwd" 2>/dev/null) || exit 0
else
  main_root=$(gaia_resolve_main_root 2>/dev/null) || exit 0
fi
[ -n "$main_root" ] || exit 0

compaction=$(gaia_context_compaction_point "$GAIA_CONTEXT_DEFAULT_WINDOW" "$model" "${cwd:-$main_root}") || exit 0
warning=$(file_warning "$main_root" "$compaction") || exit 0
# The text is one line built from fixed wording, numbers and a filesystem
# path, so escaping backslash and double quote is the whole JSON encoding.
warning=${warning//\\/\\\\}
warning=${warning//\"/\\\"}
printf '{"systemMessage":"%s","hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"%s"}}\n' "$warning" "$warning"
exit 0
