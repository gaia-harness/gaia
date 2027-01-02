# shellcheck shell=bash
#
# The picker's give-up skip. An attended /loop re-runs the picker in the same
# session, and a pull request whose job ended with no progress (a required check
# failing on infrastructure the run cannot fix), with a person's `Stop here` to
# the audit's question, or with a merge the person did not approve, would be
# handed back every wake. For such an ending gaia-next-give-up.sh records
# the PR's head and last-updated time for the branch, and the picker skips that
# pull request in the same session until either moves: a new commit changes the
# head, new activity changes the last-updated time. Any other session never
# matches the record, and the skip applies in every run, attended or not.
#
# A pull request that only waits for a person's review on GitHub is different: no
# session has anything to do on it until that changes, so its record, written
# with --every-session, makes every session skip it until the same two things
# move. When the run withheld comments on it, the record is written with
# --every-unattended-session instead, because an attended session still has to
# see them. A merge conflict is work a session can do, and a merge to the base
# branch moves neither, so neither of those two scopes applies to a pull request
# GitHub reports CONFLICTING. While GitHub has not computed the answer (UNKNOWN),
# they apply.
#
# Reads only, except gaia_next_give_up_write. Every unknown (an absent, corrupt,
# unreadable or incomplete record, an unkeyable branch, an empty PR value, and no
# session id unless the record's scope covers this session without one) is no
# skip: the picker never hides work it cannot account for. That differs on
# purpose from the parked marker, where an unreadable marker still stands,
# because a wrongly kept park costs one wake and a wrongly kept give-up would
# hide a pull request for good.
#
# The record, one per branch (a second session's write replaces the first), at
# the path gaia_next_give_up_file prints:
#   {"schema":1,"session_id","every_session","every_unattended_session","branch","pr","head","updated_at","recorded_at"}
#
# Sourcing defines functions and variables and runs no external command.
# Bash 3.2 compatible.

_gaia_next_give_up_directory="${BASH_SOURCE[0]%/*}"
[ "$_gaia_next_give_up_directory" = "${BASH_SOURCE[0]}" ] && _gaia_next_give_up_directory="."
# shellcheck source=/dev/null
. "$_gaia_next_give_up_directory/audit-loop-state-lib.sh" || return 2
unset _gaia_next_give_up_directory

# The reasons gaia_next_give_up_skip prints.
GAIA_NEXT_GIVE_UP_REASON='this session gave up on it; a new commit or new activity on the pull request offers it again'
GAIA_NEXT_REVIEW_WAIT_REASON='it waits for a review on GitHub; a new commit, new activity or a merge conflict on the pull request offers it again'

# gaia_next_give_up_file <main-root> <branch>: the record's path, the one
# definition the writer and the skip share; rc 1 and nothing printed when the
# branch cannot name a run folder.
gaia_next_give_up_file() {
  local branch_key
  branch_key="$(gaia_branch_normalize "${2-}")"
  _gaia_loop_keyable "$branch_key" || return 1
  printf '%s/gaia-next-give-up.json\n' "$(gaia_loop_run_directory "${1-}" "$branch_key")"
}

# gaia_next_give_up_skip <main-root> <branch> <pr-head> <pr-updated-at>
# [<pr-mergeable> [<unattended, 1 or 0>]]: rc 0, with the reason for the skip
# line on stdout, when the branch's record holds exactly that head and updated
# time, and either its scope is every session (or every unattended session, and
# this run is unattended) and the pull request is not CONFLICTING, or it is this
# session's own record with neither scope; else rc 1.
gaia_next_give_up_skip() {
  local record_file every_session
  [ -n "${3-}" ] && [ -n "${4-}" ] || return 1
  record_file="$(gaia_next_give_up_file "${1-}" "${2-}")" || return 1
  [ -f "$record_file" ] || return 1
  # The arguments are non-empty, so equality alone refuses an absent, empty or non-string field.
  every_session="$(jq -r --arg session "${CLAUDE_CODE_SESSION_ID:-}" --arg head "$3" --arg updated "$4" --arg mergeable "${5-}" --arg unattended "${6:-0}" \
    'if .head != $head or .updated_at != $updated then empty
     elif .every_session == true or ($unattended == "1" and .every_unattended_session == true) then (if $mergeable == "CONFLICTING" then empty else "true" end)
     elif .every_unattended_session == true then empty
     elif $session != "" and .session_id == $session then "false"
     else empty end' "$record_file" 2>/dev/null)" || return 1
  case "$every_session" in
    true) printf '%s\n' "$GAIA_NEXT_REVIEW_WAIT_REASON" ;;
    false) printf '%s\n' "$GAIA_NEXT_GIVE_UP_REASON" ;;
    *) return 1 ;;
  esac
}

# gaia_next_give_up_write <main-root> <branch> <pr> <head> <updated-at>
# [<every session, true or false> [<every unattended session, true or false>]]:
# rc 0 once the record lands; rc 2 and nothing written with no session id or an
# unkeyable branch; rc 1 when a step fails, leaving any earlier record as it
# was.
gaia_next_give_up_write() {
  local record_file record_directory scratch_file
  [ -n "${CLAUDE_CODE_SESSION_ID:-}" ] || return 2
  record_file="$(gaia_next_give_up_file "${1-}" "${2-}")" || return 2
  record_directory="${record_file%/*}"
  mkdir -p "$record_directory" || return 1
  scratch_file="$(mktemp "$record_directory/gaia-next-give-up.XXXXXX")" || return 1
  if jq -n --arg session "$CLAUDE_CODE_SESSION_ID" --arg branch "${2-}" --argjson pr "${3-}" \
    --arg head "${4-}" --arg updated "${5-}" --arg recorded "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    --argjson every_session "${6:-false}" --argjson every_unattended "${7:-false}" \
    '{schema: 1, session_id: $session, every_session: $every_session, every_unattended_session: $every_unattended, branch: $branch, pr: $pr, head: $head, updated_at: $updated, recorded_at: $recorded}' \
    >"$scratch_file" && mv -f "$scratch_file" "$record_file"; then
    return 0
  fi
  rm -f "$scratch_file"
  return 1
}
