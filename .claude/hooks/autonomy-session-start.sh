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
# answers only when it is a symlink, as a linked worktree's link to the main
# checkout's is (a dangling one does not), or the tree is the main checkout;
# any other tree goes on to the resolver.
tree="$here/../.."
switch="$tree/.gaia/local/protected/autonomy.json"

# switch_cannot_be_live <file>: rc 0 when its bytes cannot read as a live
# switch (autonomy-lib.sh reads them properly). A backslash could spell a key,
# a second expires_at could be the one jq keeps, and with jq missing the file
# reads as off below anyway. expires_at is ISO-8601 UTC, so its digits compare
# as one number; `date` forks only for a file that may be live. The same check
# sits in autonomy-gate.sh and autonomy-sweep.sh: a shared file would be a
# library load on every call.
switch_cannot_be_live() {
  local content='' live='"enabled"[[:space:]]*:[[:space:]]*true'
  local expiry='"expires_at"[[:space:]]*:[[:space:]]*"([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z)"'
  command -v jq >/dev/null 2>&1 || return 1
  IFS= read -r -d '' content 2>/dev/null <"$1" || true
  [[ "$content" != *\\* ]] || return 1
  [[ "$content" =~ $live ]] || return 0
  [[ "$content" =~ $expiry && "${content#*expires_at}" != *expires_at* ]] || return 1
  expiry=${BASH_REMATCH[1]//[!0-9]/}
  [ "$expiry" -le "$(date -u +%Y%m%d%H%M%S)" ]
}

# -d follows the link, so a dangling one is not trusted.
if [ -d "$tree/.gaia/local" ] && { [ -L "$tree/.gaia/local" ] || [ -d "$tree/.git" ]; }; then
  [ -e "$switch" ] || exit 0
  ! switch_cannot_be_live "$switch" || exit 0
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
