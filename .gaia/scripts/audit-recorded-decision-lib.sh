# shellcheck shell=bash
#
# The veto write behind a human's recorded fix decision (record-residual
# --decision fix, which writes or redoes a key, and amend-repair-paths, which
# adds attested repair_paths to a key and keeps its start round), the owner lookups that
# gate a cross-remit one and its repair paths, the commit lookup behind a fixed one, the gate
# and veto removal behind a discard one, and the review check and veto mark behind a
# repaired one. Sourced by audit-pr-sections-lib.sh
# and pr-review-record-lib.sh, and sources audit-veto-lib.sh for the fix-record
# pairing an amend attests against and the re-report tolerance. Relies on audit-triage-lib.sh's _roster_owners,
# _GAIA_REPAIR_PATHS_SHAPED_JQ, _GAIA_REPO_RELATIVE_PATH_JQ and _SECURITY_CLASS_JQ and the caller's _error, _evaluator,
# _round_lookup, gaia_exclusive_lock_take,
# _GAIA_DISPOSITIONS_DIRECTORY, ROOT, RUN_FOLDER and FINDING_FILE;
# pr-review-record-lib.sh calls only _veto_recorded_fix, _veto_withdraw and
# _repair_paths_owned, which need no _round_lookup or _SECURITY_CLASS_JQ. Runs
# nothing at source time. Never `cd`s.

. "${BASH_SOURCE[0]%/*}/audit-veto-lib.sh" || return 6 2>/dev/null || exit 6

# _finding_path_owned: true when the roster at ROOT gives FINDING_FILE's path
# to a member (_roster_owners), whose review is what satisfies a cross-remit
# fix's veto. Prints null when the roster cannot be read, which refuses a fix
# and a security-class fixed alike.
_finding_path_owned() {
  local owners
  owners="$(_roster_owners "$ROOT" "$_GAIA_DISPOSITIONS_DIRECTORY" "$(jq -c '[.path]' "$FINDING_FILE" 2>/dev/null)")" || owners=null
  printf '%s' "$owners" | jq 'if type == "object" then length > 0 else null end' 2>/dev/null || printf 'null\n'
}

# _repair_paths_owned: rc 0 when FINDING_FILE names no repair_paths, or every
# one is spelled the way git reports a changed file (audit-veto-lib.sh matches
# the diff by that exact string, so ./a, /a, a//b, a/./b, a/../b or a/ never
# matches) and the roster at ROOT gives it to a member, whose review is what
# satisfies the veto there. An ENFORCEMENT_PATHS entry passes: the fixer only
# drafts it and the unit stops at its enforcement-draft stop, so only a human
# lands it. rc 3 after naming the refusal otherwise, an unreadable roster included.
_repair_paths_owned() {
  local repair_paths owners unnormalized
  repair_paths="$(jq -c "$_GAIA_REPAIR_PATHS_SHAPED_JQ"'.repair_paths // [] | if repair_paths_shaped then . else error("bad") end' "$FINDING_FILE" 2>/dev/null)" ||
    { _error "repair_paths in $FINDING_FILE must be an array of non-empty paths"; return 3; }
  [ "$repair_paths" != "[]" ] || return 0
  unnormalized="$(printf '%s' "$repair_paths" | jq -r "$_GAIA_REPO_RELATIVE_PATH_JQ"'map(select(repo_relative_path | not)) | first // empty')"
  [ -z "$unnormalized" ] ||
    { _error "fix refused: repair path $unnormalized is not a repo-relative path; write it without a leading ./ or /, and with no . or .. or empty segment (src/b.sh)"; return 3; }
  owners="$(_roster_owners "$ROOT" "$_GAIA_DISPOSITIONS_DIRECTORY" "$repair_paths")" || owners="{}"
  printf '%s' "$owners" | jq -e --argjson paths "$repair_paths" '. as $owners | type == "object" and all($paths[]; . as $path | $owners | has($path))' >/dev/null 2>&1 ||
    { _error "fix refused: the roster gives a repair path to no member, so no review could satisfy the veto there; name only owned repair_paths"; return 3; }
}

# _veto_lock <directory>: gaia_exclusive_lock_take, so parallel record-residual
# calls never drop each other's veto; a dead holder's lock is taken over. rc 1 after ~5s.
_veto_lock() {
  local attempt=0 holder
  until gaia_exclusive_lock_take "$1"; do
    holder="$(cat "$1/owner" 2>/dev/null)"
    if [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null; then rm -rf "$1"; continue; fi
    attempt=$((attempt + 1)); [ "$attempt" -le 50 ] || return 1; sleep 0.1
  done
}

# _veto_recorded_fix <row>: a human's fix decision binds the next unit as a
# veto (vetoes.json, shape in audit-fix-verify.sh's header). A row alone binds
# nothing: a member whose clearance survives the commits after its round is
# never re-dispatched, so the next unit could stop clean with the fix unmade.
# The key's direction is the reason in FINDING_FILE, never the row's: the row
# falls back to the failure mode, which would brief the fixer with the defect
# as if it were the human's repair. FINDING_FILE's optional repair_paths names
# the other files the repair lands in, which the veto then reads as its fix.
# A key keeps one entry: a repeat decision updates it in place, replacing the
# direction and repair_paths (a blank reason or no repair_paths clears them) and
# moving effective_from_round forward to the new start round, so the fix counts
# from the redo; a second entry would block the clean stop on its own after a
# review satisfied the first. Copies an older file holds collapse into one.
# Writing the veto before the row lets a retry finish a failed call.
# _veto_recorded_fix <row> amend instead adds FINDING_FILE's repair_paths to the
# key's entry and changes nothing else, effective_from_round included, so a
# repair a fix round already made in a file the record left out still counts.
# An added path is taken only when the fix round attests it: some
# fixer-<k>-audit.json with k >= the key's effective_from_round reports this
# exact key fixed with the path in that result's changed_paths, and
# dispositions-<k>.json disposes the key fix. Without that, a change at the
# path (a fix round's edit for another finding, a commit outside a round) would
# count as this key's repair with the vetoed line untouched, so the amend
# refuses with rc 4, after naming record-residual --decision fix (a redo) as
# the route; pr-review-record's route-fix reads rc 4 as its cue to rewrite the
# key instead. An amend finding no entry holding the key (removed since the
# caller read vetoes.json) is rc 4 as well, so a concurrent removal re-routes.
# The attested rounds come from audit-veto-lib.sh's _gaia_veto_fix_records, the
# pairing veto satisfaction reads; a fixer file that cannot be read skips that
# round. rc 3 when FINDING_FILE is unreadable or its repair_paths is not
# an array of non-empty strings, an amend names no repair path, finds the
# key's entry without an effective_from_round,
# next-unit fails, the lock stays held, vetoes.json is
# unreadable or malformed, or the write fails. A hung live call's lock is
# cleared by removing vetoes.json.lock.
_veto_recorded_fix() {
  local vetoes_file="$RUN_FOLDER/vetoes.json" next_unit="0 0" veto_document='{"version":1,"keys":[]}' temporary_file="$RUN_FOLDER/vetoes.json.$$" direction repair_paths next_unit_id next_from_round amend="${2:-}"
  direction="$(jq -r 'if (.reason | type) == "string" and (.reason | test("\\S")) then .reason else "" end' "$FINDING_FILE" 2>/dev/null)" ||
    { _error "unreadable finding $FINDING_FILE, so the fix decision was not recorded"; return 3; }
  repair_paths="$(jq -c "$_GAIA_REPAIR_PATHS_SHAPED_JQ"'.repair_paths // [] | if repair_paths_shaped then unique else error("bad") end' "$FINDING_FILE" 2>/dev/null)" ||
    { _error "repair_paths in $FINDING_FILE must be an array of non-empty paths, so the fix decision was not recorded"; return 3; }
  [ -z "$amend" ] || [ "$repair_paths" != "[]" ] || { _error "amend refused: $FINDING_FILE names no repair_paths to add"; return 3; }
  { [ -n "$amend" ] || next_unit="$(_evaluator next-unit)"; } && [[ "$next_unit" =~ ^([0-9]+)\ ([0-9]+)$ ]] ||
    { _error "the evaluator could not print the next unit, so the fix decision was not recorded"; return 3; }
  next_unit_id="${BASH_REMATCH[1]}"; next_from_round="${BASH_REMATCH[2]}"
  _veto_lock "$vetoes_file.lock" || { _error "cannot lock $vetoes_file"; return 3; }
  if [ -e "$vetoes_file" ]; then
    veto_document="$(jq -c 'if type == "object" and .version == 1 and (.keys | type) == "array" then . else error("malformed") end' <"$vetoes_file" 2>/dev/null)" ||
      { rm -rf "$vetoes_file.lock"; _error "unparseable $vetoes_file"; return 3; }
  fi
  if [ -n "$amend" ] && ! jq -e -n --argjson vetoes "$veto_document" --argjson row "$1" \
    'any($vetoes.keys[]; [.member, .finding_class, .path, .line] == ($row | [.member, .finding_class, .path, .line]))' >/dev/null 2>&1; then
    rm -rf "$vetoes_file.lock"
    _error "amend refused: vetoes.json holds no veto on this key; record the fix with record-residual --decision fix and its repair_paths"; return 4
  fi
  if [ -n "$amend" ]; then
    local effective_from unattested fixer_file fixer_round attested='[]' newest_round=0 records fix_rounds round_paths
    effective_from="$(jq -r -n --argjson vetoes "$veto_document" --argjson row "$1" \
      '($row | [.member, .finding_class, .path, .line]) as $key | [$vetoes.keys[] | select([.member, .finding_class, .path, .line] == $key)] | max_by(.effective_from_round) | .effective_from_round' 2>/dev/null)"
    [[ "$effective_from" =~ ^-?[0-9]+$ ]] || { rm -rf "$vetoes_file.lock"; _error "amend refused: the veto on this key has no effective_from_round"; return 3; }
    for fixer_file in "$RUN_FOLDER"/fixer-*-audit.json; do
      [ -e "$fixer_file" ] || continue
      fixer_round="${fixer_file##*/fixer-}"; fixer_round="${fixer_round%-audit.json}"
      [[ "$fixer_round" =~ ^[0-9]+$ ]] && [ "$fixer_round" -gt "$newest_round" ] && newest_round="$fixer_round"
    done
    records="$(_gaia_veto_fix_records "$RUN_FOLDER" $((newest_round + 1)))"
    fix_rounds="$(jq -r -n --argjson records "$records" --argjson row "$1" --argjson from "$effective_from" \
      '($row | [.member, .finding_class, .path, .line]) as $key
      | [$records.fixes[] | select(.key == $key and .round >= $from) | .round as $k | select(any($records.fixed[]; .round == $k and .key == $key)) | $k] | unique[]' 2>/dev/null)" || fix_rounds=""
    for fixer_round in $fix_rounds; do
      round_paths="$(jq -c --argjson row "$1" '($row | [.member, .finding_class, .path, .line]) as $key
        | [.results[]? | select([.member, .finding_class, .path, .line] == $key and .disposition == "fixed") | .changed_paths[]? | select(type == "string")]' "$RUN_FOLDER/fixer-$fixer_round-audit.json" 2>/dev/null)" || continue
      attested="$(jq -c -n --argjson held "$attested" --argjson more "$round_paths" '$held + $more | unique')"
    done
    unattested="$(jq -r -n --argjson vetoes "$veto_document" --argjson row "$1" --argjson wanted "$repair_paths" --argjson attested "$attested" \
      '($row | [.member, .finding_class, .path, .line]) as $key
      | ([$vetoes.keys[] | select([.member, .finding_class, .path, .line] == $key)] | max_by(.effective_from_round) | .repair_paths // []) as $held
      | ($wanted - $held - $attested) | join(", ")' 2>/dev/null)" ||
      { rm -rf "$vetoes_file.lock"; _error "amend refused: cannot read the veto on this key"; return 3; }
    if [ -n "$unattested" ]; then
      rm -rf "$vetoes_file.lock"
      _error "amend refused: no fix round since round $effective_from reports this key fixed with $unattested in its changed_paths; a repair made outside a fix round counts only as a redo, so record it with record-residual --decision fix and its repair_paths"; return 4
    fi
  fi
  if ! jq -n --argjson vetoes "$veto_document" --argjson row "$1" --argjson unit "$next_unit_id" --argjson from "$next_from_round" \
    --arg now "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg direction "$direction" --argjson repair_paths "$repair_paths" --arg amend "$amend" '($row | [.member, .finding_class, .path, .line]) as $key
    | (if $direction == "" then {} else {direction: $direction} end) as $directed
    | (if ($repair_paths | length) == 0 then {} else {repair_paths: $repair_paths} end) as $repaired
    | def samekey: [.member, .finding_class, .path, .line] == $key;
    [$vetoes.keys[] | select(samekey)] as $existing
    | (if ($existing | length) == 0
       then $row | {member, finding_class, path, line, vetoed_at: $now, unit: $unit, effective_from_round: $from} + $directed + $repaired
       elif $amend != "" then $existing | max_by(.effective_from_round) | .repair_paths = ((.repair_paths // []) + $repair_paths | unique)
       else $existing | max_by(.effective_from_round) | if .effective_from_round < $from then .effective_from_round = $from | .unit = $unit else . end
         | del(.direction, .repair_paths, .repaired_round) + $directed + $repaired end) as $entry
    | $vetoes | .keys = (if ($existing | length) == 0 then .keys + [$entry]
        else reduce .keys[] as $kept ([]; if ($kept | samekey | not) then . + [$kept] elif any(.[]; samekey) then . else . + [$entry] end) end)' \
    >"$temporary_file" 2>/dev/null || ! mv "$temporary_file" "$vetoes_file"; then
    rm -f "$temporary_file"; rm -rf "$vetoes_file.lock"; _error "cannot write $vetoes_file"; return 3
  fi
  rm -rf "$vetoes_file.lock"
}

# _command_amend_repair_paths: audit-dispositions-check.sh amend-repair-paths,
# which adds FINDING_FILE's repair_paths to the veto on its key through
# _veto_recorded_fix amend, under the refusals a fix decision's repair_paths
# meets, plus a repair path equal to the key's own path and the evaluator's
# --root check. rc 3 on a refusal.
_command_amend_repair_paths() {
  local row
  row="$(jq -c 'if type == "object" and (.member | type) == "string" and (.finding_class | type) == "string"
      and (.path | type) == "string" and (.line | type) == "number" then {member, finding_class, path, line} else error("bad") end' "$FINDING_FILE" 2>/dev/null)" ||
    { _error "unreadable finding $FINDING_FILE: it needs the key's member, finding_class, path and line"; return 3; }
  _evaluator next-unit >/dev/null || { _error "the evaluator could not read the run at --root, so the amend was refused"; return 3; }
  jq -e --argjson row "$row" '(.repair_paths // []) | all(. != $row.path)' "$FINDING_FILE" >/dev/null 2>&1 ||
    { _error "amend refused: a repair path equals the key's own path; repair_paths names other files"; return 3; }
  _repair_paths_owned || return 3
  _veto_recorded_fix "$row" amend || return 3
}

# _fixed_commit <round-history>: the latest commit on HEAD touching the path in
# FINDING_FILE when that path differs between the open round's tree (the
# history's last entry) and HEAD's, else nothing. Any git failure prints
# nothing, so the fixed decision is refused rather than recorded unproven.
_fixed_commit() {
  local finding_path round_tree head_tree diff_status=0
  finding_path="$(jq -r 'if (.path | type) == "string" then .path else "" end' "$FINDING_FILE" 2>/dev/null)" || return 0
  round_tree="$(printf '%s' "$1" | jq -r 'last | .tree // ""' 2>/dev/null)" || return 0
  head_tree="$(git -C "$ROOT" rev-parse -q --verify 'HEAD^{tree}' 2>/dev/null)" || return 0
  [ -n "$finding_path" ] && [ -n "$round_tree" ] || return 0
  git -C "$ROOT" diff --quiet "$round_tree" "$head_tree" -- ":(literal)$finding_path" 2>/dev/null || diff_status=$?
  [ "$diff_status" -eq 1 ] || return 0
  git -C "$ROOT" log -1 --format=%H HEAD -- ":(literal)$finding_path" 2>/dev/null
}

# _discard_allowed <round-history>: rc 0 when a human may discard the drafted
# repair of FINDING_FILE's key: vetoes.json names the key, the latest round's
# dispositions file holds it as a fix entry carrying enforcement_draft (the
# enforcement-draft stop), and some round's lookup reports it while none
# reports it Critical or security-class. Severity comes from the lookups,
# never from the caller's file or the dispositions entry, which Claude writes.
# A key no lookup reports is refused, since its severity is unknown. rc 3 on a
# refusal, after naming it.
_discard_allowed() {
  local key latest
  key="$(jq -c 'if (.line | type) == "number" then [.member, .finding_class, .path, .line] else error("bad") end' "$FINDING_FILE" 2>/dev/null)" ||
    { _error "unreadable finding $FINDING_FILE"; return 3; }
  latest="$(printf '%s' "$1" | jq 'length')" || { _error "the evaluator could not read the round history"; return 3; }
  jq -e --argjson key "$key" 'any(.keys[]?; [.member, .finding_class, .path, .line] == $key)' "$RUN_FOLDER/vetoes.json" >/dev/null 2>&1 ||
    { _error "discard refused: vetoes.json does not name this key"; return 3; }
  jq -e --argjson key "$key" 'any(.entries[]?; [.member, .finding_class, .path, .line] == $key and .disposition == "fix" and .enforcement_draft == true)' \
    "$RUN_FOLDER/dispositions-$latest.json" >/dev/null 2>&1 ||
    { _error "discard refused: dispositions-$latest.json holds no enforcement_draft fix entry for this key"; return 3; }
  _key_never_security_class "$key" "$latest" ||
    { _error "discard refused: some round reports this key as Critical or security-class, or no round reports it; such a key takes Keep (commit the draft) or Redo (restore it, then record-residual --decision fix)"; return 3; }
}

# _key_never_security_class <key-json> <latest>: rc 0 when some round's lookup
# through <latest> reports the key and none reports it Critical or
# security-class. Severity comes from the lookups, never from the caller's
# file or a dispositions entry, which Claude writes.
_key_never_security_class() {
  local round lookups="" round_lookup
  for ((round = 1; round <= $2; round++)); do
    round_lookup="$(_round_lookup "$round")" || round_lookup="[]"
    lookups="$lookups$round_lookup"$'\n'
  done
  printf '%s' "$lookups" | jq -e -s --argjson key "$1" "$_SECURITY_CLASS_JQ"'
    [.[][]? | select([.member, .finding_class, .path, .line] == $key)] | length > 0 and all(.[]; security_class | not)' >/dev/null 2>&1
}

# _repaired_review <round-history>: prints `<round> <reviewer>` for a human's
# repaired decision on FINDING_FILE's key, a veto repaired in substance that
# no scripted route can satisfy (a repair in a file the veto does not read,
# landed outside a fix round or under another key, one with nothing left to
# change, or neighbours of the repair blocking the automatic check). The reviewer is the key's member, or for a cross-remit
# key the path's roster owner, as audit-veto-lib.sh reads it. Its latest
# dispatch must come after the veto's waiver round, on a tree that differs
# from that round's, and its lookup there must hold no finding of the key's
# member, class and path, nor, for a cross-remit key, one of the owner's on
# the path within the re-report tolerance of the vetoed line or with no line;
# veto satisfaction re-reads that over every later round, so a re-report
# reopens the key. Neighbours of the repair are not read: the human judged
# them. Refused for an unvetoed key, a pr-reviewer key (its routes are
# pr-review-record.sh's) and a key some round reports Critical or
# security-class, or no round reports. rc 3 on a refusal, after naming it.
_repaired_review() {
  local key latest from owners reviewer answer
  key="$(jq -c 'if (.line | type) == "number" then [.member, .finding_class, .path, .line] else error("bad") end' "$FINDING_FILE" 2>/dev/null)" ||
    { _error "unreadable finding $FINDING_FILE"; return 3; }
  latest="$(printf '%s' "$1" | jq 'length')" || { _error "the evaluator could not read the round history"; return 3; }
  [ "$(printf '%s' "$key" | jq -r '.[0]')" != pr-reviewer ] ||
    { _error "repaired refused: a pr-reviewer key is settled through pr-review-record.sh (fixed, dropped, or a veto on the neighbour's own key)"; return 3; }
  from="$(jq -r --argjson key "$key" '[.keys[]? | select([.member, .finding_class, .path, .line] == $key) | .effective_from_round] | max // empty' "$RUN_FOLDER/vetoes.json" 2>/dev/null)"
  [[ "$from" =~ ^[0-9]+$ ]] || { _error "repaired refused: vetoes.json holds no veto on this key"; return 3; }
  _key_never_security_class "$key" "$latest" ||
    { _error "repaired refused: some round reports this key as Critical or security-class, or no round reports it; such a key keeps a scripted route: record-residual --decision fix with a direction naming what blocks it"; return 3; }
  owners="$(_roster_owners "$ROOT" "$_GAIA_DISPOSITIONS_DIRECTORY" "$(printf '%s' "$key" | jq -c '[.[2]]')")" || owners="{}"
  reviewer="$(jq -r -n --argjson owners "${owners:-{\}}" --argjson key "$key" '($owners[$key[2]] // null) | if . == null or . == $key[0] then $key[0] else . end' 2>/dev/null)" ||
    { _error "repaired refused: the roster could not be read"; return 3; }
  answer="$(printf '%s' "$1" | jq -r --argjson from "$from" --arg reviewer "$reviewer" '
    ([$from - 1, 1] | max) as $base | .[$base - 1].tree as $base_tree
    | [.[] | select(.round > $base and any((.members // [])[]; . == $reviewer))] | last // empty
    | select(.tree != $base_tree) | .round' 2>/dev/null)"
  if ! [[ "$answer" =~ ^[0-9]+$ ]]; then
    local waiver_tree head_tree
    waiver_tree="$(printf '%s' "$1" | jq -r --argjson from "$from" '([$from - 1, 1] | max) as $base | .[$base - 1].tree // empty' 2>/dev/null)"
    head_tree="$(git -C "$ROOT" rev-parse 'HEAD^{tree}' 2>/dev/null)"
    if [ -n "$head_tree" ] && [ "$head_tree" = "$waiver_tree" ]; then
      _error "repaired refused: no commit has changed the tree since the veto's waiver round, so no review can confirm the repair; a repair that left nothing to change takes Redo, or the human removing the key from vetoes.json"
      return 3
    fi
  fi
  [[ "$answer" =~ ^[0-9]+$ ]] ||
    { _error "repaired refused: the key's reviewer ($reviewer) has not reviewed a changed tree since the veto's waiver round; dispatch a unit so it reviews the repair"; return 3; }
  _round_lookup "$answer" | jq -e --argjson key "$key" --arg reviewer "$reviewer" --argjson tolerance "$_GAIA_VETO_REREPORT_TOLERANCE_LINES" '
    any(.[]?; [.member, .finding_class, .path, .line] as $reported
      | $reported[0:3] == $key[0:3]
        or ($reviewer != $key[0] and $reported[0] == $reviewer and $reported[2] == $key[2]
          and (($reported[3] | type) != "number" or ($reported[3] - $key[3] | if . < 0 then -. else . end) <= $tolerance))) | not' >/dev/null 2>&1 ||
    { _error "repaired refused: round $answer, the latest review by $reviewer, re-reports this key; repair it with record-residual --decision fix"; return 3; }
  printf '%s %s\n' "$answer" "$reviewer"
}

# _veto_mark_repaired <row> <round>: sets repaired_round on the row's key in
# vetoes.json under the same lock as _veto_recorded_fix, keeping the entry, so
# veto satisfaction can reopen it on a re-report. rc 3 when the lock stays
# held, vetoes.json is unreadable or malformed, or the write fails.
_veto_mark_repaired() {
  local vetoes_file="$RUN_FOLDER/vetoes.json" temporary_file="$RUN_FOLDER/vetoes.json.$$"
  _veto_lock "$vetoes_file.lock" || { _error "cannot lock $vetoes_file"; return 3; }
  if ! jq --argjson row "$1" --argjson round "$2" 'if type == "object" and .version == 1 and (.keys | type) == "array" then . else error("malformed") end
    | ($row | [.member, .finding_class, .path, .line]) as $key
    | .keys |= map(if [.member, .finding_class, .path, .line] == $key then .repaired_round = $round else . end)' \
    "$vetoes_file" >"$temporary_file" 2>/dev/null || ! mv "$temporary_file" "$vetoes_file"; then
    rm -f "$temporary_file"; rm -rf "$vetoes_file.lock"; _error "cannot write $vetoes_file"; return 3
  fi
  rm -rf "$vetoes_file.lock"
}

# _veto_withdraw <row>: removes every vetoes.json entry for the row's key under
# the same lock as _veto_recorded_fix. rc 3 when the lock stays held,
# vetoes.json is unreadable or malformed, or the write fails.
_veto_withdraw() {
  local vetoes_file="$RUN_FOLDER/vetoes.json" temporary_file="$RUN_FOLDER/vetoes.json.$$"
  _veto_lock "$vetoes_file.lock" || { _error "cannot lock $vetoes_file"; return 3; }
  if ! jq --argjson row "$1" 'if type == "object" and .version == 1 and (.keys | type) == "array" then . else error("malformed") end
    | ($row | [.member, .finding_class, .path, .line]) as $key | .keys |= map(select([.member, .finding_class, .path, .line] != $key))' \
    "$vetoes_file" >"$temporary_file" 2>/dev/null || ! mv "$temporary_file" "$vetoes_file"; then
    rm -f "$temporary_file"; rm -rf "$vetoes_file.lock"; _error "cannot write $vetoes_file"; return 3
  fi
  rm -rf "$vetoes_file.lock"
}
