# shellcheck shell=bash
#
# The picker's give-up skip. An attended /loop re-runs the picker in the same
# session, and a pull request whose job ended with no progress (a required check
# failing on infrastructure the run cannot fix, a wait on a human review), or
# with a person's `Stop here` to the audit's question, would be handed back every
# wake. After such an ending gaia-next-give-up.sh records
# the PR's head and last-updated time for the branch, and the picker skips that
# pull request in the same session until either moves: a new commit changes the
# head, new activity changes the last-updated time. Any other session never
# matches the record, and the skip applies in every run, attended or not.
#
# Reads only, except gaia_next_give_up_write. Every unknown (no session id, an
# absent, corrupt, unreadable or incomplete record, an unkeyable branch, an
# empty PR value) is no skip: the picker never hides work it cannot account
# for. That differs on purpose from the parked marker, where an unreadable
# marker still stands, because a wrongly kept park costs one wake and a wrongly
# kept give-up would hide a pull request for good.
#
# The record, one per branch (a second session's write replaces the first), at
# the path gaia_next_give_up_file prints:
#   {"schema":1,"session_id","branch","pr","head","updated_at","recorded_at"}
#
# Sourcing defines functions and a variable and runs no external command. It
# deliberately does not source the context libraries: the protected-folder guard
# lists every library that loads the context writer. Bash 3.2 compatible.

_gaia_next_give_up_directory="${BASH_SOURCE[0]%/*}"
[ "$_gaia_next_give_up_directory" = "${BASH_SOURCE[0]}" ] && _gaia_next_give_up_directory="."
# shellcheck source=/dev/null
. "$_gaia_next_give_up_directory/audit-loop-state-lib.sh" || return 2
unset _gaia_next_give_up_directory

# Read by gaia-next.sh, which sources this library.
# shellcheck disable=SC2034
GAIA_NEXT_GIVE_UP_REASON='this session gave up on it; a new commit or new activity on the pull request offers it again'

# gaia_next_give_up_file <main-root> <branch>: the record's path, the one
# definition the writer and the skip share; rc 1 and nothing printed when the
# branch cannot name a run folder.
gaia_next_give_up_file() {
  local branch_key
  branch_key="$(gaia_branch_normalize "${2-}")"
  _gaia_loop_keyable "$branch_key" || return 1
  printf '%s/gaia-next-give-up.json\n' "$(gaia_loop_run_directory "${1-}" "$branch_key")"
}

# gaia_next_give_up_skip <main-root> <branch> <pr-head> <pr-updated-at>: rc 0
# when this session's record for the branch holds exactly that head and
# updated time, else rc 1.
gaia_next_give_up_skip() {
  local record_file
  [ -n "${CLAUDE_CODE_SESSION_ID:-}" ] && [ -n "${3-}" ] && [ -n "${4-}" ] || return 1
  record_file="$(gaia_next_give_up_file "${1-}" "${2-}")" || return 1
  [ -f "$record_file" ] || return 1
  # The arguments are non-empty, so equality alone refuses an absent, empty or non-string field.
  jq -e --arg session "$CLAUDE_CODE_SESSION_ID" --arg head "$3" --arg updated "$4" \
    '.session_id == $session and .head == $head and .updated_at == $updated' \
    "$record_file" >/dev/null 2>&1
}

# gaia_next_give_up_write <main-root> <branch> <pr> <head> <updated-at>: rc 0
# once the record lands; rc 2 and nothing written with no session id or an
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
    '{schema: 1, session_id: $session, branch: $branch, pr: $pr, head: $head, updated_at: $updated, recorded_at: $recorded}' \
    >"$scratch_file" && mv -f "$scratch_file" "$record_file"; then
    return 0
  fi
  rm -f "$scratch_file"
  return 1
}
