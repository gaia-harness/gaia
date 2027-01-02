#!/usr/bin/env bash
# shellcheck shell=bash
#
# gaia-next-give-up.sh: records that this session gave up on a pull request, so
# the picker skips it until a new commit or new activity lands (the rule is
# gaia-next-give-up-lib.sh's).
#
#   gaia-next-give-up.sh --pr <n> --branch <b>
#     [--every-session | --every-unattended-session | --clear]
#     [--seen-head <oid> --seen-updated-at <time>] [--root <path>]
#
# The /gaia-next command runs it as the last action on the PR after an ending its
# step 3 names, and before a merge that is put to the person. --every-session is
# for a pull request that only waits for a review on GitHub: then no session is
# offered it while it has no merge conflict. --every-unattended-session is the
# same wait when the run withheld comments: only unattended sessions are held
# off, so an attended one still sees them. --clear removes the branch's record.
# It runs when the merge hook denied such a merge, since nobody was asked, and
# once the person approved one: a queued merge does not move the last-updated
# time, and a check that fails later has to bring the pull request back. The
# script runs from inside the job's worktree: once that is left, a hook the branch
# added can refuse the call. When the run also parks the pull request, it comes
# after the park, so the recorded last-updated time already includes the park's own
# PR comment. It reads the PR's head and last-updated time itself, so the record is
# what the picker will compare against. A run that decides from what it read on the
# PR passes the two values it took before that read as --seen-head and
# --seen-updated-at, and those are recorded instead: anything posted since then
# differs from the record, so the picker offers the PR again. --root names the
# checkout (default the working directory); the record lands in the main checkout's
# run folder from any linked worktree.
#
# Exit: 0 recorded, cleared, or approved already and not recorded; 1 a read or
# the write failed, with one stderr line and any earlier record left as it
# was; 2 usage, a library that will not load, a --root outside a git working
# tree, an unresolvable main checkout, no session id, or a branch that cannot
# name a run folder, all before any gh call.

set -u

GIVE_UP_SCRIPT_DIRECTORY="${BASH_SOURCE[0]%/*}"
[ "$GIVE_UP_SCRIPT_DIRECTORY" = "${BASH_SOURCE[0]}" ] && GIVE_UP_SCRIPT_DIRECTORY="."

give_up_fail() {
  printf 'gaia-next-give-up: %s\n' "$1" >&2
  exit "${2:-1}"
}

give_up_usage() {
  printf 'gaia-next-give-up: usage: gaia-next-give-up.sh --pr <n> --branch <b> [--every-session | --every-unattended-session | --clear] [--seen-head <oid> --seen-updated-at <time>] [--root <path>]\n' >&2
  exit 2
}

# shellcheck source=/dev/null
. "$GIVE_UP_SCRIPT_DIRECTORY/gaia-next-give-up-lib.sh" || give_up_fail "cannot load gaia-next-give-up-lib.sh" 2

pr="" branch="" root_argument="" every_session=false every_unattended=false clear_record=false
unset seen_head seen_updated_at
while [ "$#" -gt 0 ]; do
  case "$1" in
    --pr) [ "$#" -ge 2 ] || give_up_usage; pr="$2"; shift 2 ;;
    --branch) [ "$#" -ge 2 ] || give_up_usage; branch="$2"; shift 2 ;;
    --every-session) every_session=true; shift ;;
    --every-unattended-session) every_unattended=true; shift ;;
    --clear) clear_record=true; shift ;;
    --seen-head) [ "$#" -ge 2 ] && [ -n "$2" ] || give_up_usage; seen_head="$2"; shift 2 ;;
    --seen-updated-at) [ "$#" -ge 2 ] && [ -n "$2" ] || give_up_usage; seen_updated_at="$2"; shift 2 ;;
    --root) [ "$#" -ge 2 ] || give_up_usage; root_argument="$2"; shift 2 ;;
    *) give_up_usage ;;
  esac
done
[[ "$pr" =~ ^[1-9][0-9]{0,8}$ ]] && [ -n "$branch" ] || give_up_usage
[ "${seen_head+set}" = "${seen_updated_at+set}" ] || give_up_usage

tree_root="$(gaia_resolve_tree_root "${root_argument:-$PWD}")" ||
  give_up_fail "not inside a git working tree: ${root_argument:-$PWD}" 2
main_root="$(gaia_resolve_main_root "$tree_root" 2>/dev/null)" || give_up_fail "cannot resolve the main checkout" 2
[ -n "${CLAUDE_CODE_SESSION_ID:-}" ] || give_up_fail "no CLAUDE_CODE_SESSION_ID: a record needs the session that gave up" 2
gaia_next_give_up_file "$main_root" "$branch" >/dev/null ||
  give_up_fail "branch '$branch' cannot name a run folder" 2

if [ "$clear_record" = true ]; then
  rm -f "$(gaia_next_give_up_file "$main_root" "$branch")" || give_up_fail "cannot remove the record for $branch"
  printf 'gaia-next-give-up: no record is left for pr #%s on %s\n' "$pr" "$branch"
  exit 0
fi

command -v gh >/dev/null 2>&1 || give_up_fail "gh is required and was not found on PATH"
command -v jq >/dev/null 2>&1 || give_up_fail "jq is required and was not found on PATH"
pr_json="$(cd "$tree_root" && gh pr view "$pr" --json headRefOid,updatedAt,reviewDecision 2>/dev/null)" ||
  give_up_fail "gh pr view $pr failed"
head="" updated_at=""
IFS=$'\t' read -r head updated_at < <(printf '%s' "$pr_json" | jq -r '"\(.headRefOid // "")\t\(.updatedAt // "")"' 2>/dev/null)
# A review wait (either wider scope, or the --seen values only that ending passes)
# records nothing on an approved pull request: an approval can be inside the
# recorded updated time, so the record would hide the pull request it released.
# A plain give-up still records one, as for a merge the person did not approve.
if { [ "$every_session" = true ] || [ "$every_unattended" = true ] || [ -n "${seen_head+set}" ]; } && printf '%s' "$pr_json" | jq -e '.reviewDecision == "APPROVED"' >/dev/null 2>&1; then
  printf 'gaia-next-give-up: pr #%s is approved, so nothing was recorded\n' "$pr"
  exit 0
fi
head="${seen_head-$head}" updated_at="${seen_updated_at-$updated_at}"
[ -n "$head" ] && [ -n "$updated_at" ] || give_up_fail "pull request #$pr has no head or last-updated time to record"

gaia_next_give_up_write "$main_root" "$branch" "$pr" "$head" "$updated_at" "$every_session" "$every_unattended" ||
  give_up_fail "cannot write the record for $branch"
scope='this session'
[ "$every_unattended" = false ] || scope='every unattended session'
[ "$every_session" = false ] || scope='every session'
printf 'gaia-next-give-up: recorded pr #%s on %s for %s\n' "$pr" "$branch" "$scope"
