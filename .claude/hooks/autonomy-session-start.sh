#!/usr/bin/env bash
# SessionStart hook: tells the person and Claude that this session is
# unattended while the autonomy switch is live. The switch is checkout-wide, so
# this notice is the only way a session learns it. It goes out as
# systemMessage, which only the person sees, and as additionalContext for
# Claude. Silent when autonomy-lib.sh reads the switch as off.
#
# The checkout comes from the payload cwd; when the payload has no absolute
# cwd, or no jq can read it, the hook's own working directory stands in (with
# no jq, autonomy-lib.sh reads the switch as off anyway). Every path exits 0:
# a notice that cannot be shown never blocks a session.

set -uo pipefail
trap 'exit 0' ERR

here="${BASH_SOURCE[0]}"
case "$here" in */*) here="${here%/*}" ;; *) here=. ;; esac

# Switch-off fast exit, before any read or load. This tree's .gaia/local
# answers only when it links to the main checkout's, or the tree is the main
# checkout; any other tree goes on to the resolver.
tree="$here/../.."
switch="$tree/.gaia/local/protected/autonomy.json"
if [ -L "$tree/.gaia/local" ] || { [ -d "$tree/.gaia/local" ] && [ -d "$tree/.git" ]; }; then
  [ -e "$switch" ] || exit 0
  # Bytes that cannot read as a live switch load nothing; a backslash could
  # spell the key.
  content=''
  IFS= read -r -d '' content 2>/dev/null <"$switch" || true
  live='"enabled"[[:space:]]*:[[:space:]]*true'
  [[ "$content" =~ $live || "$content" == *\\* ]] || exit 0
fi

payload=$(cat) || payload=""

# shellcheck source=../../.gaia/scripts/main-root-lib.sh
. "$here/../../.gaia/scripts/main-root-lib.sh" 2>/dev/null || exit 0
# shellcheck source=../../.gaia/scripts/autonomy-lib.sh
. "$here/../../.gaia/scripts/autonomy-lib.sh" 2>/dev/null || exit 0

cwd=""
if command -v jq >/dev/null 2>&1; then
  cwd=$(jq -r '.cwd // "" | strings' <<<"$payload" 2>/dev/null) || cwd=""
fi
case "$cwd" in /*) ;; *) cwd=$PWD ;; esac

expires_at=$(autonomy_field expires_at "$cwd") || exit 0
may_merge=$(autonomy_field may_merge "$cwd") || exit 0
file=$(autonomy_file "$cwd") || exit 0

notice="GAIA unattended run: the autonomy switch $file is live until $expires_at (UTC), so every session in this checkout and its worktrees runs unattended. may_merge is $may_merge. Only a human turns it off, from their own terminal, with the off command in wiki/concepts/Autonomy Switch.md (Turning it on and off)."
# The text is fixed wording, a timestamp, a boolean and a filesystem path, so
# escaping backslash and double quote is the whole JSON encoding.
notice=${notice//\\/\\\\}
notice=${notice//\"/\\\"}
printf '{"systemMessage":"%s","hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"%s"}}\n' "$notice" "$notice"
exit 0
