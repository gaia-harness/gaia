# shellcheck shell=bash
#
# The residual recorder of audit-dispositions-check.sh (record-residual), split
# out of audit-pr-sections-lib.sh, which sources it. It relies on that file's
# _evaluator, _ROW_TEXT_JQ and _open_round_entries, the helpers
# audit-recorded-decision-lib.sh defines, audit-triage-lib.sh's
# _SECURITY_CLASS_JQ, and audit-dispositions-check.sh's
# _error, RUN_FOLDER, FINDING_FILE and DECISION. Runs nothing at source time.

# _command_record_residual: append one row for the finding in FINDING_FILE to
# the run's recorded residuals, unless its member's key already has a latest
# row saying the same. Without DECISION it is a filing-replay row. With it, it
# is a human's decision on a round no dispositions file covers, its reason the
# finding's own reason when it carries one, else its failure mode. An accept or
# waive is refused unless the open round's live read reports the key and it is
# not security-class: severity and security come from that read, never from
# the caller's file, so once the round is closed only fix is left. A fix also
# vetoes the key from the next unit's start round (_veto_recorded_fix), and is
# refused on a cross_remit finding whose path the roster gives to no member,
# since no review could satisfy that veto, and on any finding whose
# repair_paths names a path the roster gives to no member or one spelled
# other than the way git reports a changed file, for the same reason. A fixed records a cross_remit finding of the open round that the main thread fixed, with no veto, since its member
# never reviews that file; a security-class one only on such an unowned path,
# where fixed is its one exit. It is refused unless the finding's path differs
# between the open round's tree (round-history) and HEAD's, and it stores the
# latest commit on HEAD touching that path. A merge from main that touches the
# path also passes. A discard withdraws the veto on a key whose drafted
# enforcement-path repair the human threw away and records it as accepted
# (_discard_allowed gates it, _veto_withdraw removes it after the row, so a
# retry finishes). A repaired marks the veto on a key the human calls repaired
# with the round whose review confirmed it, which its row stores with the
# reviewer, and renders nothing (_repaired_review gates it, _veto_mark_repaired
# marks it after the row). Every row stores `round`, the latest round in the history
# when it was written, and decides its key in that round and earlier ones only,
# so a later re-report needs a new decision. The reason is stored as given; pr-sections normalizes
# it on read. rc 3 on an unreadable or refused finding.
_command_record_residual() {
  local recorded_file="$RUN_FOLDER/recorded-residuals.jsonl" open_entries="null" history latest row fixing_commit="" path_owned=false review="" confirmed_round=0 reviewer=""
  history="$(_evaluator round-history)" || { _error "the evaluator could not read the round history"; return 3; }
  latest="$(printf '%s' "$history" | jq 'length')" || { _error "the evaluator could not read the round history"; return 3; }
  if [ -n "$DECISION" ]; then
    open_entries="$(_open_round_entries "$history")" || { _error "the evaluator could not read the open round's findings"; return 3; }
  fi
  [ "$DECISION" != fixed ] || fixing_commit="$(_fixed_commit "$history")"
  [ "$DECISION" != discard ] || _discard_allowed "$history" || return 3
  if [ "$DECISION" = repaired ]; then
    review="$(_repaired_review "$history")" || return 3
    confirmed_round="${review%% *}"; reviewer="${review#* }"
  fi
  case "$DECISION" in fix | fixed) path_owned="$(_finding_path_owned)" ;; esac
  if [ "$DECISION" = fix ]; then _repair_paths_owned || return 3; fi
  row="$(jq -c --arg decision "$DECISION" --argjson open "$open_entries" --argjson round "$latest" --arg commit "$fixing_commit" \
    --argjson path_owned "$path_owned" --argjson confirmed_round "$confirmed_round" --arg reviewer "$reviewer" "$_SECURITY_CLASS_JQ"'
    def text($value): if ($value | type) == "string" and ($value | test("\\S")) then $value else "" end;
    . as $finding
    | def open_key(condition): $open != null and any($open[]; [.member, .finding_class, .path, .line] == ($finding | [.member, .finding_class, .path, .line]) and condition);
    if type == "object" and (.member | type) == "string" and (.finding_class | type) == "string"
       and (.path | type) == "string" and (.line | type) == "number"
       and ((($decision | IN("accept", "waive")) | not) or open_key(security_class | not))
       and (($decision == "fix" and ($path_owned | not) and open_key(.cross_remit == true)) | not)
       and ($decision != "fixed" or ($commit != "" and open_key(.cross_remit == true and ((security_class | not) or $path_owned == false))))
    then if $decision == "" then {source: "filing-replay", round: $round, member, finding_class, path, line,
           reason: (if (.failure_mode | type) == "string" then .failure_mode else "" end)}
         else {source: "human", decision: $decision, round: $round, member, finding_class, path, line,
               reason: (text(.reason) | if . == "" then text($finding.failure_mode) else . end)}
           + (if $decision == "fixed" then {commit: $commit} else {} end)
           + (if $decision == "repaired" then {confirmed_round: $confirmed_round, reviewer: $reviewer} else {} end) end
    else error("unreadable finding") end' "$FINDING_FILE" 2>/dev/null)" ||
    { _error "unreadable or refused finding $FINDING_FILE: an accept or waive needs the open round to report it as not security-class (else record --decision fix); a fix is refused on a cross_remit one when the roster gives its path to no member (no review could satisfy the veto): record --decision fixed once its path has changed since the open round's tree, else --decision waive (a security-class one has no waive: change its path first); a fixed is refused on any other finding, and on a security-class one whose path a member owns, or any security-class one while the .gaia/audit-ci.yml roster cannot be read"; return 3; }
  [ -n "$row" ] || { _error "unreadable finding $FINDING_FILE"; return 3; }
  if [ "$DECISION" = fix ]; then _veto_recorded_fix "$row" || return 3; fi
  if ! { [ -f "$recorded_file" ] && jq -e -R -n --argjson row "$row" "$_ROW_TEXT_JQ"'
      def full: [.member, .finding_class, .path, (.line | line_of)];
      [inputs | fromjson? | select(type == "object") | select(full == ($row | full))] | last
      | . != null and .source == $row.source and .decision == $row.decision and .round == $row.round and .reason == $row.reason' <"$recorded_file" >/dev/null 2>&1; }; then
    mkdir -p "$RUN_FOLDER" 2>/dev/null || { _error "cannot create $RUN_FOLDER"; return 3; }
    printf '%s\n' "$row" >>"$recorded_file" || { _error "cannot write $recorded_file"; return 3; }
  fi
  if [ "$DECISION" = discard ]; then _veto_withdraw "$row" || return 3; fi
  if [ "$DECISION" = repaired ]; then _veto_mark_repaired "$row" "$confirmed_round" || return 3; fi
}
