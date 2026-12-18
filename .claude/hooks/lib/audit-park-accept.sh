# shellcheck shell=bash
#
# Records a typed `audit-accept <pr> <n>: <reason>` for audit-loop-grant.sh,
# which sources this file after audit-loop-state-lib.sh (the lock), defines
# `_gl_say`, and sets `branch` to the branch key of the session's checkout (empty
# when it has none). An accept records only from a checkout of the parked run's
# branch, so a mistyped PR number cannot accept another PR's finding. Finding n comes from the
# stopping file `gaia audit run` wrote on its last park of that PR, never from
# the prompt, and the accept lands in that head's `accept-<head>.json` beside
# the verdict records. The driver reads it on its next run.

# gaia_record_park_accept <main root> <parsed line> <session id>: answers
# through `_gl_say`, recorded or declined, when audit-loop-grant.sh calls it.
# Any other caller records nothing and gets rc 1: a shell that sourced this file
# would otherwise record an accept nobody typed.
gaia_record_park_accept() {
  local main="$1" parsed="$2" session_id="$3"
  local accept_pr accept_number accept_reason record_directory stopping_file accept_head
  local accept_finding accept_verdict accept_file accepted_before accepted_after accept_temporary recorded_message
  local accept_branch
  local accept_is_conflict_park accept_is_fileless
  [ "${BASH_SOURCE[1]-}" -ef "${BASH_SOURCE[0]%/*}/../audit-loop-grant.sh" ] || return 1
  read -r _ accept_pr accept_number accept_reason <<<"$parsed"
  case "$accept_reason" in
    *"<why this is by design>"*)
      _gl_say "Not recorded: replace <why this is by design> with your own reason, then type the line again."
      return 0
      ;;
  esac
  record_directory="$main/.gaia/local/protected/audit"
  stopping_file="$record_directory/stopping-$accept_pr.json"
  accept_head="$(jq -r --argjson pr "$accept_pr" 'select(.schema == 1 and .pr == $pr) | .head | strings | select(test("^[0-9a-f]{40}$"))' "$stopping_file" 2>/dev/null)" || accept_head=""
  accept_finding=""
  [ -z "$accept_head" ] || accept_finding="$(jq -c --argjson number "$accept_number" '.findings[]? | select(.number == $number)' "$stopping_file" 2>/dev/null | head -n 1)" || accept_finding=""
  # Read with the head and the finding, before the write: a later park can
  # replace the stopping file by the time the message is chosen.
  accept_is_conflict_park="$(jq -r '.isConflictPark // false' "$stopping_file" 2>/dev/null)" || accept_is_conflict_park=false
  accept_verdict=""
  [ -z "$accept_head" ] || accept_verdict="$(jq -r '.verdict // empty | strings' "$record_directory/record-$accept_head.json" 2>/dev/null)" || accept_verdict=""
  if [ -z "$accept_head" ] || [ "$accept_verdict" != parked ]; then
    _gl_say "Not recorded: the last audit of PR #$accept_pr did not park on findings, so there is nothing to accept. Run the audit on the PR first."
    return 0
  fi
  if [ -z "$accept_finding" ]; then
    _gl_say "Not recorded: the last audit park on PR #$accept_pr lists no finding numbered $accept_number. Copy the number from the audit-accept line the session that ran the audit handed over or, for an unattended run, from the audit's comment on the PR; only a park that stopped on findings has them."
    return 0
  fi
  # The record's audit folder is <main>/.gaia/local/runs/<branch key>/audit/<time>.
  accept_branch="$(jq -r '.audit_folder | strings | capture("/[.]gaia/local/runs/(?<key>.+)/audit/[^/]+$").key' "$record_directory/record-$accept_head.json" 2>/dev/null)" || accept_branch=""
  if [ -z "$accept_branch" ] || [ "${branch-}" != "$accept_branch" ]; then
    _gl_say "Not recorded: PR #$accept_pr was audited on branch ${accept_branch:-(unknown)}, and this session is on ${branch:-(none)}. Type the line in a session in the checkout that holds that branch."
    return 0
  fi
  accept_file="$record_directory/accept-$accept_head.json"
  # Two sessions can type an accept for one head at once.
  if ! gaia_loop_lock "$accept_file" "$(($(date +%s) + 5))"; then
    _gl_say "Not recorded: the audit accept file is locked by another writer. Retry the line in a moment."
    return 0
  fi
  if [ -e "$accept_file" ]; then
    accepted_before="$(jq -c --argjson pr "$accept_pr" --arg head "$accept_head" 'select(.schema == 1 and .pr == $pr and .head == $head)' "$accept_file" 2>/dev/null)" || accepted_before=""
    # Replacing it would drop the accepts it holds.
    if [ -z "$accepted_before" ]; then
      gaia_loop_unlock "$accept_file"
      _gl_say "Not recorded: the audit accept file $accept_file does not parse as the accepts of this head, so it was left untouched. A human must repair it or move it aside outside Claude."
      return 0
    fi
  else
    accepted_before="$(jq -cn --argjson pr "$accept_pr" --arg head "$accept_head" '{schema: 1, pr: $pr, head: $head, accepted: []}')"
  fi
  accepted_after="$(printf '%s' "$accepted_before" | jq -c --argjson finding "$accept_finding" --arg reason "$accept_reason" \
    --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg session_id "$session_id" \
    'def same: [.id, .file, .summary];
     .accepted = [.accepted[] | select((.finding | same) != ($finding | same))]
       + [{finding: $finding, reason: $reason, at: $at, session_id: $session_id}]' 2>/dev/null)" || accepted_after=""
  accept_temporary="$accept_file.tmp.$$"
  if [ -z "$accepted_after" ] || ! printf '%s\n' "$accepted_after" >"$accept_temporary" 2>/dev/null || ! mv "$accept_temporary" "$accept_file" 2>/dev/null; then
    rm -f "$accept_temporary" 2>/dev/null
    gaia_loop_unlock "$accept_file"
    _gl_say "Not recorded: the audit accept file could not be written. Retry the line."
    return 0
  fi
  gaia_loop_unlock "$accept_file"
  recorded_message="Recorded: audit-accept $accept_pr $accept_number for commit ${accept_head:0:7}. Run the audit again once every finding the park listed is accepted: it then stops parking on them, and runs any stage the park cut short."
  # A conflict park listed only its conflicts, so its rerun runs the whole audit.
  if [ "$accept_is_conflict_park" = true ]; then
    recorded_message="Recorded: audit-accept $accept_pr $accept_number for commit ${accept_head:0:7}. Run the audit again once every conflict the park listed is accepted: it then runs the whole audit, settles those conflicts, and still fixes or parks on any other finding."
  fi
  # A finding that names no file is settled only by its own id or, for a
  # non-security scope-exceeded accept, by that accept's key when the review
  # echoes it. A review raising it again in other words may carry neither.
  accept_is_fileless="$(jq -r '.file == ""' <<<"$accept_finding" 2>/dev/null)" || accept_is_fileless=false
  if [ "$accept_is_fileless" = true ]; then
    recorded_message="$recorded_message This finding names no file, so a review that raises it again in other words can park on it again; to end that, fix it or give the reason in the pull request description."
  fi
  _gl_say "$recorded_message" "$recorded_message Claude: the human typed this line. Do not edit the accept or the stopping file."
  return 0
}
