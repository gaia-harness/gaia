# shellcheck shell=bash
#
# Rubric signals and gate decisions for the audit loop, sourced by
# audit-loop-eval.sh and, for _GAIA_LOOP_HARD_CAP, by the session-start hook
# that reports the round cap. The formulas, their order and every default are
# stated once, in audit-loop-eval.sh's header (SIGNALS, DECISION); this file
# is their implementation and restates none of them.
#
# Needs audit-loop-state-lib.sh and context-checkpoint-lib.sh already sourced,
# and audit-loop-allowance-lib.sh's gaia_loop_allowed defined before this
# file's functions run. Runs nothing at source time. Bash 3.2 compatible.
#
# The decision functions read no file: the bound hook reads the context
# reading and computes the effective line config, then passes both in, so the
# decisions are pure functions of their arguments and testable without a
# repository.

_GAIA_LOOP_HARD_CAP=10

# The review-base reasons that mean a member reviewed incrementally, shared by
# the snapshot program and the stop's cheap pre-check so the set exists once.
# An absent reason is never incremental.
_GAIA_LOOP_INCREMENTAL_BASE_REASONS=(member-clearance member-refusal team-signal)
_gaia_loop_reasons_jq="$(printf '"%s", ' "${_GAIA_LOOP_INCREMENTAL_BASE_REASONS[@]}")"
_GAIA_LOOP_STOP_DEFS_JQ="def incremental_base: IN(${_gaia_loop_reasons_jq%, });"
unset _gaia_loop_reasons_jq

# The signal block of the snapshot program. It runs inside
# audit-loop-round-lib.sh's verdict program, after $counted, $authored_count, $previous_authored_count, $second_previous_authored_count, $verdict and
# $round and $round_cap (the effective round cap C) are bound, and reads $previous_snapshot and $second_previous_snapshot (the stored snapshots of rounds r-1 and
# r-2), $history_snapshots ([{round, members, counted_keys}] for rounds 1..r-1, counted_keys identity-key arrays, null when legacy),
# $fixed_keys, $reversal_keys (_gaia_loop_fixed_keys and _gaia_loop_reversal_keys), $stop_inputs (null, or _gaia_loop_stop_inputs' object), $members, $is_maintainer_repo, $waivedkeys
# and $findings. A legacy stored snapshot is one without
# counted_keys: it predates the signals, so its keys, raw_count and
# waived_count are unknown, never zero.
# shellcheck disable=SC2016
_GAIA_LOOP_SIGNALS_JQ='
| def has_counted_keys: type == "object" and (.counted_keys | type) == "array";
def identity_key: [.member, .finding_class, .path, .line];
# The reintroduction identity of a key: its (member, finding_class, path) triple,
# since a fix commit shifts lines, except under holistic/unclassified, which
# names no rule, so the triple says only "this member, this file": there it is
# the whole key, and an unrelated finding elsewhere in the file is no return.
def reintroduction_identity: if .[1] == "holistic/unclassified" then . else .[0:3] end;
def identity_lines($identity; $keys): [$keys[] | select(reintroduction_identity == $identity) | .[3]] | unique;
def counted_in($identity): .identities != null and any(.identities[]; . == $identity);
def member_ran($identity): any(.members[]; . == $identity[0]);
def honored_in($honored_keys): identity_key as $entry_key | any($honored_keys[]; . == $entry_key);
($counted | map({member, finding_class, path, line, severity, security})) as $counted_summaries
| ($findings.entries | length) as $raw
| ([$findings.entries[] | identity_key as $entry_key | select(any($waivedkeys[]; . == $entry_key))] | length) as $waived
| ($round >= 2 and ($previous_snapshot | has_counted_keys | not)) as $previous_is_legacy
| ($round >= 3 and ($second_previous_snapshot | has_counted_keys | not)) as $second_previous_is_legacy
| ($counted_summaries | map(identity_key)) as $round_counted_keys
| (if $previous_snapshot | has_counted_keys then $previous_snapshot.counted_keys | map(identity_key) else [] end) as $previous_round_counted_keys
| (if $second_previous_snapshot | has_counted_keys then $second_previous_snapshot.counted_keys | map(identity_key) else [] end) as $second_previous_round_counted_keys
| ($authored_count != null and $authored_count >= 1 and all($counted_summaries[]; .severity == "minor")) as $round_minor_only
| ($previous_authored_count != null and $previous_authored_count >= 1 and ($previous_snapshot | has_counted_keys) and all($previous_snapshot.counted_keys[]; .severity == "minor")) as $previous_round_minor_only
| ([$history_snapshots[] | select(.round == $round - 1) | .members // []] | add // []) as $previous_round_members
# A key round r disposes reversal-decided keeps an earlier repair against a
# finding asking to undo it: no reintroduction clause reads it.
| ($round_counted_keys | map(select(. as $entry_key | $reversal_keys | any(. == $entry_key) | not))) as $reintroduction_keys
| (any($second_previous_round_counted_keys[]; . as $entry_key | (any($previous_round_counted_keys[]; . == $entry_key) | not)
     and any($previous_round_members[]; . == $entry_key[0]) and any($reintroduction_keys[]; . == $entry_key))) as $returned
| ($reintroduction_keys | map(reintroduction_identity) | unique) as $round_identities
| ($history_snapshots | map({round, members: (.members // []), identities: (if (.counted_keys | type) == "array" then .counted_keys | map(reintroduction_identity) else null end)})) as $history
# A gap is a later round that ran the member of the identity and did not count
# it: a round the member skipped, a reopened round included, is no gap.
| (any($round_identities[]; . as $identity
     | any($history[]; counted_in($identity) and (.round as $earlier
         | any($history[]; .round > $earlier and member_ran($identity) and .identities != null and (counted_in($identity) | not)))))) as $returned_after_gap
| (any($round_identities[]; . as $identity
     | identity_lines($identity; $reintroduction_keys) as $round_lines | identity_lines($identity; $previous_round_counted_keys) as $previous_round_lines | identity_lines($identity; $second_previous_round_counted_keys) as $second_previous_round_lines
     # Each round gains a line the round before lacked: an overlapping move
     # counts, a set that only shrinks (findings fixed) does not.
     | ($previous_round_lines | length) > 0 and ($second_previous_round_lines | length) > 0
       and (($round_lines - $previous_round_lines) | length) > 0 and (($previous_round_lines - $second_previous_round_lines) | length) > 0)) as $moved
| ($fixed_keys | map(reintroduction_identity)) as $fixed_identities
| (any($round_identities[]; . as $identity | any($fixed_identities[]; . == $identity))) as $refixed
| {cap: ($round >= $round_cap),
   quiet: ($verdict == "quiet"),
   enriching: ($verdict == "enriching"),
   stalled: ($verdict == "stalled"),
   nitpicky: (($previous_is_legacy | not) and $round >= 6 and $round_minor_only and $previous_round_minor_only),
   reintroduced: (($previous_is_legacy | not) and ($second_previous_is_legacy | not) and $round >= 3 and $authored_count != null and $previous_authored_count != null and $second_previous_authored_count != null
                  and ($returned or $returned_after_gap or $moved or $refixed)),
   "small-tail": (($previous_is_legacy | not) and $round >= 6 and $authored_count != null and $authored_count >= 1 and $authored_count <= 2
                  and all($counted_summaries[]; .severity != "critical") and $previous_authored_count != null and $authored_count >= $previous_authored_count),
   "waiver-drift": (($previous_is_legacy | not) and $is_maintainer_repo and $round >= 2 and $raw > 0 and $waived * 2 >= $raw
                    and ($previous_snapshot.raw_count | type) == "number" and $previous_snapshot.raw_count > 0
                    and ($previous_snapshot.waived_count | type) == "number" and $previous_snapshot.waived_count * 2 >= $previous_snapshot.raw_count)} as $signals
| ([("cap", "quiet", "enriching", "stalled", "nitpicky", "reintroduced", "small-tail", "waiver-drift")
    | select($signals[.] == true)]) as $reasons
| (($reasons | length) > 0 and $verdict != "unknown" and ($previous_is_legacy | not) and ($second_previous_is_legacy | not)
   and all($counted_summaries[]; .severity != "critical" and .security != true)) as $eligible
| ($stop_inputs | if type == "object" then . else null end) as $stop_inputs
| ($stop_inputs.honored_keys // []) as $honored_keys
| ($findings.review_bases // {}) as $review_bases
| ($counted | map(select((honored_in($honored_keys) | not) and .cross_remit != true) | identity_key)) as $stop_keys
# One clause per line: the suite proves each can fail by deleting its line.
| (true
   and $stop_inputs != null
   and $round >= 3
   and $round <= 9
   and ($stop_keys | length) > 0
   and all($findings.entries[]; honored_in($honored_keys) or (.severity == "minor" and .security == false))
   and all($history[]; .identities != null)
   and ($signals.reintroduced | not)
   and $verdict != "unknown"
   and $authored_count != null
   and $previous_authored_count != null
   and $second_previous_authored_count != null
   and all($members[]; . as $member | $review_bases[$member] | incremental_base)
   and ($stop_inputs.marker_gaps | length) == 0
   and ($stop_inputs.unsatisfied_vetoes | length) == 0
  ) as $default_stop
'

# _gaia_loop_snapshot_eligible <snapshot-json>: `true` only when the snapshot says so.
_gaia_loop_snapshot_eligible() {
  local eligibility
  eligibility="$(printf '%s' "${1:-null}" | jq -r 'if type == "object" and .accept_eligible == true then "true" else "false" end' 2>/dev/null)" || eligibility=false
  [ "$eligibility" = true ] && printf 'true\n' || printf 'false\n'
}

# _gaia_loop_stop_override_set <snapshot-json>: `true` only when the bound
# hook added stop_override true; a decision never reads default_stop.
_gaia_loop_stop_override_set() {
  local override
  override="$(printf '%s' "${1:-null}" | jq -r 'if type == "object" and .stop_override == true then "true" else "false" end' 2>/dev/null)" || override=false
  [ "$override" = true ] && printf 'true\n' || printf 'false\n'
}

# _gaia_loop_grant_window_through <state-json> <used>: the open grant window's
# through_round, or nothing. rc 5 when the state cannot be read.
_gaia_loop_grant_window_through() {
  printf '%s' "$1" | jq -r --argjson used "$2" '
    ((.history.units // []) | last) as $latest_unit
    | if $latest_unit != null and $latest_unit.admitted_on == "grant"
         and $latest_unit.after_checkpoint == (.history.checkpoints | length)
         and $latest_unit.through_round >= $used + 1
      then $latest_unit.through_round else empty end' 2>/dev/null || return 5
}

# _gaia_loop_denying_signal <state-json> <snapshot-json> <used> [force-window]: the
# first denying signal on the snapshot that no checkpoint at round >= used has
# answered and no open grant window lifts, or nothing. A snapshot without
# `signals` (legacy) denies on its verdict alone. A fourth argument of `true`
# judges as if a grant window were open, leaving only the signals none lifts.
# rc 5 when the state cannot be read.
_gaia_loop_denying_signal() {
  local window_through in_grant_window=false
  window_through="$(_gaia_loop_grant_window_through "$1" "$3")" || return 5
  if [ -n "$window_through" ] || [ "${4:-}" = true ]; then in_grant_window=true; fi
  printf '%s' "$1" | jq -r --argjson snapshot "${2:-null}" --argjson used "$3" --argjson in_grant_window "$in_grant_window" '
    ($snapshot | if type == "object" then . else {} end) as $snapshot
    | (if ($snapshot.signals | type) == "object" then $snapshot.signals
       else {enriching: ($snapshot.verdict == "enriching"), stalled: ($snapshot.verdict == "stalled")} end) as $signals
    | (if $snapshot.stop_override == true or $in_grant_window then ["reintroduced", "waiver-drift"]
       else ["enriching", "stalled", "nitpicky", "reintroduced", "small-tail", "waiver-drift"] end) as $names
    | [$names[] | select($signals[.] == true)] as $denying
    | [.history.checkpoints[] | select(.at_round >= $used) | .index] as $indexes
    | if ($denying | length) > 0 and (any(.allowance.answers[]; .checkpoint as $checkpoint | any($indexes[]; . == $checkpoint)) | not)
      then $denying[0] else empty end' 2>/dev/null || return 5
}

# gaia_loop_unlifted_denying_signal <state-json> <snapshot-json> <used>: the first
# denying signal no grant window lifts and no checkpoint at round >= used has
# answered, or nothing; rc 5 when the state cannot be read. A unit admitted on a grant
# would be denied on it, so no automatic answer or budget spend may admit one.
gaia_loop_unlifted_denying_signal() {
  _gaia_loop_denying_signal "$1" "$2" "$3" true
}

# _gaia_loop_minimum <a> <b>...: the smallest integer argument.
_gaia_loop_minimum() {
  local minimum="$1"
  shift
  while [ $# -gt 0 ]; do
    [ "$1" -lt "$minimum" ] && minimum="$1"
    shift
  done
  printf '%s\n' "$minimum"
}

# _gaia_loop_used <state-json>: rounds used, rc 5 when unreadable.
_gaia_loop_used() {
  local used
  used="$(printf '%s' "$1" | jq -r '.history.rounds | length' 2>/dev/null)" || return 5
  gaia_loop_is_uint "$used" || return 5
  printf '%s\n' "$used"
}

# _gaia_loop_cap_argument <cap>: rc 0 for an integer from 1 to the hard cap.
_gaia_loop_cap_argument() {
  gaia_loop_is_uint "$1" && [ "$1" -ge 1 ] && [ "$1" -le "$_GAIA_LOOP_HARD_CAP" ]
}

# _gaia_loop_decide_unit_with_unit_rounds <state> <snapshot> <reading> <ask_tokens> <ask_window_pct> <unit_rounds> [<cap> [<reopen_due> [<compaction_tokens>]]]
_gaia_loop_decide_unit_with_unit_rounds() {
  local state="$1" snapshot="${2:-null}" reading="$3" tokens="$4" percent="$5" unit_rounds="$6" cap="$_GAIA_LOOP_HARD_CAP" reopen_due="${8:-false}" compaction="${9:-}" readmit_spent
  [ $# -lt 7 ] || cap="$7"
  _gaia_loop_cap_argument "$cap" || return 2
  case "$reopen_due" in true | false) ;; *) return 2 ;; esac
  local integer_pattern='^[0-9]{1,12}$' fresh='^fresh (0|[1-9][0-9]{0,11}) (0|[1-9][0-9]{0,11})$'
  local used eligible denying_signal start_round answer spent line allowed reading_tokens reading_window stop_override window_through past_cap_window
  [[ $tokens =~ $integer_pattern && $percent =~ $integer_pattern && $unit_rounds =~ $integer_pattern ]] && [ "$unit_rounds" -ge 1 ] || return 2
  used="$(_gaia_loop_used "$state")" || return 5
  eligible="$(_gaia_loop_snapshot_eligible "$snapshot")"
  start_round=$((used + 1))
  # Grant admission comes before the line check: it is how a human lets a unit
  # run while the reading is over the line. Only the LATEST checkpoint counts,
  # and only once: after_checkpoint is the checkpoint count when the last unit
  # was admitted, so a unit admitted on this answer has consumed it (an accept
  # stays live below until its closing round is recorded).
  answer="$(printf '%s' "$state" | jq -r '
    (.history.checkpoints | last) as $latest_checkpoint
    | ((.history.units // []) | last) as $latest_unit
    | if $latest_checkpoint == null then empty
      else ([.allowance.answers[] | select(.checkpoint == $latest_checkpoint.index)] | last) as $latest_answer
      | if $latest_answer != null and ($latest_unit == null or $latest_unit.after_checkpoint < $latest_checkpoint.index) then $latest_answer.kind else empty end
      end' 2>/dev/null)" || return 5
  # An accept unit that only joined the open round recorded no round, so the
  # accept is not spent: the next unit is the closing round, on the same
  # predicate the bound hook records the round's closing flag from. A reopen
  # due by then spends it instead: a closing round runs no fixer and records no
  # reopened round, so re-admitting it would leave the veto or gate failure no
  # round for as long as no member records one.
  readmit_spent=false
  if [ -z "$answer" ] && [ "$(gaia_loop_next_closing "$state")" = true ]; then
    if [ "$reopen_due" = true ]; then readmit_spent=true; else answer=accept; fi
  fi
  if [ "$used" -ge "$cap" ]; then
    # Past the cap neither the context line nor the fallback fold admits a
    # unit: each window needs a human answer to the checkpoint the cap pins. A
    # grant buys a window of K rounds rather than one round, so a loop that is
    # still converging costs the human one answer per window, not one per round.
    case "$answer" in
      grant) printf 'allow grant %s %s\n' "$start_round" $((start_round + unit_rounds - 1)) ;;
      accept) printf 'allow accept %s %s\n' "$start_round" "$start_round" ;;
      *)
        # A unit that stopped early leaves the rest of the window its answer
        # bought to the next dispatch, or the human would pay one answer per
        # round after all. Only a window a human opened past the cap qualifies,
        # decided by provenance, never by the live cap: the unit
        # answered a cap checkpoint, a human grant for that checkpoint is
        # recorded, and the unit is neither a budget spend (one unit) nor
        # automatic. Reintroduced and waiver-drift still pin inside it, as
        # in a window below the cap.
        window_through="$(_gaia_loop_grant_window_through "$state" "$used")" || return 5
        past_cap_window=false
        if [ -n "$window_through" ]; then
          past_cap_window="$(printf '%s' "$state" | jq -r '
            (.history.units | last) as $latest_unit
            | ([.history.checkpoints[] | select(.index == $latest_unit.after_checkpoint)] | first) as $answered
            | ($answered != null and $answered.trigger == "cap"
               and $latest_unit.budget != true and $latest_unit.automatic != true
               and any(.allowance.answers[]; .checkpoint == $answered.index and .kind == "grant"))' 2>/dev/null)" || return 5
        fi
        if [ "$past_cap_window" != true ]; then
          printf 'deny cap %s true\n' "$eligible"
          return 0
        fi
        denying_signal="$(_gaia_loop_denying_signal "$state" "$snapshot" "$used")" || return 5
        if [ -n "$denying_signal" ]; then
          printf 'deny rubric:%s %s true\n' "$denying_signal" "$eligible"
        else
          printf 'allow grant %s %s\n' "$start_round" "$(_gaia_loop_minimum "$window_through" $((start_round + unit_rounds - 1)))"
        fi
        ;;
    esac
    return 0
  fi
  denying_signal="$(_gaia_loop_denying_signal "$state" "$snapshot" "$used")" || return 5
  if [ -n "$denying_signal" ]; then
    printf 'deny rubric:%s %s false\n' "$denying_signal" "$eligible"
    return 0
  fi
  case "$answer" in
    grant)
      printf 'allow grant %s %s\n' "$start_round" "$(_gaia_loop_minimum $((start_round + unit_rounds - 1)) "$cap")"
      return 0
      ;;
    accept)
      printf 'allow accept %s %s\n' "$start_round" "$start_round"
      return 0
      ;;
  esac
  # A unit that stopped early inside its grant's window leaves the rest of the
  # window to the next dispatch, admitted on the same grant.
  window_through="$(_gaia_loop_grant_window_through "$state" "$used")" || return 5
  if [ -n "$window_through" ]; then
    printf 'allow grant %s %s\n' "$start_round" "$(_gaia_loop_minimum "$window_through" $((start_round + unit_rounds - 1)) "$cap")"
    return 0
  fi
  # The inverse of gaia_loop_next_closing: the accepted closing round is
  # already recorded.
  spent="$(printf '%s' "$state" | jq -r '
    (.allowance.answers | last) as $last_answer
    | if $last_answer == null or $last_answer.kind != "accept" then false
      else ([.history.checkpoints[] | select(.index == $last_answer.checkpoint)] | .[0].at_round) as $at_round
      | ($at_round != null and (.history.rounds | length) > $at_round)
      end' 2>/dev/null)" || return 5
  if [ "$spent" = true ] || [ "$readmit_spent" = true ]; then
    printf 'deny fallback %s false\n' "$eligible"
    return 0
  fi
  # ask_tokens 0 turns the context line off, so a fresh reading takes the
  # same fallback fold as no reading.
  if [ "$tokens" -gt 0 ] && [[ $reading =~ $fresh ]]; then
    reading_tokens="${BASH_REMATCH[1]}"
    reading_window="${BASH_REMATCH[2]}"
    line="$(gaia_context_line "$reading_window" "$tokens" "$percent" "$compaction")" || return 2
    if [ "$reading_tokens" -ge "$line" ]; then
      printf 'deny context %s false\n' "$eligible"
    else
      printf 'allow context %s %s\n' "$start_round" "$(_gaia_loop_minimum $((start_round + unit_rounds - 1)) "$cap")"
    fi
    return 0
  fi
  allowed="$(gaia_loop_allowed "$state")" || return 5
  gaia_loop_is_uint "$allowed" || return 5
  stop_override="$(_gaia_loop_stop_override_set "$snapshot")"
  if [ "$stop_override" = true ]; then
    printf 'allow fallback %s %s\n' "$start_round" "$(_gaia_loop_minimum $((start_round + unit_rounds - 1)) "$cap")"
  elif [ "$used" -ge "$allowed" ]; then
    printf 'deny fallback %s false\n' "$eligible"
  else
    printf 'allow fallback %s %s\n' "$start_round" "$(_gaia_loop_minimum $((start_round + unit_rounds - 1)) "$cap" "$allowed")"
  fi
}

# gaia_loop_decide_unit <state-json> <snapshot-json> <reading-line> <ask_tokens> <ask_window_pct> [<cap> [<reopen_due:true|false> [<compaction_tokens>]]]:
# `allow <admitted_on> <start_round> <through_round>` or
# `deny <trigger> <accept_eligible> <cap>`. reopen_due is what
# gaia_loop_reopen_due printed for this dispatch, false when omitted.
# compaction_tokens is the session's stored compaction point
# (gaia_context_session_compaction), the window's auto point when omitted.
# rc 2 bad arguments, 5 unreadable state.
gaia_loop_decide_unit() {
  _gaia_loop_decide_unit_with_unit_rounds "$1" "$2" "$3" "$4" "$5" "$GAIA_CONTEXT_UNIT_ROUNDS" ${6+"$6"} ${7+"$7"} ${8+"$8"}
}

# gaia_loop_decide_member <state-json> <snapshot-json> <in-unit:true|false> <reading-line> <ask_tokens> <ask_window_pct> [<cap> [<compaction_tokens>]]:
# in a unit, `allow` or `deny <trigger> <accept_eligible> <cap>`; inline, what
# gaia_loop_decide_unit prints with k = 1.
gaia_loop_decide_member() {
  local state="$1" snapshot="${2:-null}" used eligible through start denying_signal cap="$_GAIA_LOOP_HARD_CAP"
  [ $# -lt 7 ] || cap="$7"
  _gaia_loop_cap_argument "$cap" || return 2
  case "$3" in
    false) _gaia_loop_decide_unit_with_unit_rounds "$state" "$snapshot" "$4" "$5" "$6" 1 "$cap" false "${8:-}"; return $? ;;
    true) ;;
    *) return 2 ;;
  esac
  used="$(_gaia_loop_used "$state")" || return 5
  eligible="$(_gaia_loop_snapshot_eligible "$snapshot")"
  through="$(printf '%s' "$state" | jq -r '((.history.units // []) | last | .through_round?) // empty' 2>/dev/null)" || return 5
  start="$(printf '%s' "$state" | jq -r '((.history.units // []) | last | .start_round?) // empty' 2>/dev/null)" || return 5
  # Past the cap a member runs only inside a unit an answer admitted there,
  # one that started past the cap; a unit that started at or below the cap ends
  # at it, so a cap lowered while it runs stops it, whatever its through_round.
  if [ "$used" -ge "$cap" ] && { ! gaia_loop_is_uint "$through" || ! gaia_loop_is_uint "$start" || [ "$start" -le "$cap" ]; }; then
    printf 'deny cap %s true\n' "$eligible"
    return 0
  fi
  if ! gaia_loop_is_uint "$through" || [ "$through" -lt $((used + 1)) ]; then
    printf 'deny window %s false\n' "$eligible"
    return 0
  fi
  denying_signal="$(_gaia_loop_denying_signal "$state" "$snapshot" "$used")" || return 5
  if [ -n "$denying_signal" ]; then
    printf 'deny rubric:%s %s false\n' "$denying_signal" "$eligible"
    return 0
  fi
  printf 'allow\n'
}

# gaia_loop_disputed_entries <run-directory> <round>: the <disputes> argument
# of gaia_loop_pinned_question, compact JSON. It reads the fix entries the
# round's fixer returned disputed with a reason starting `needs a requirement:`
# or `conflicts with requirement:` (fixer-<r>-audit.json, shape in
# audit-fix-verify.sh's header), drops one with no path or a line that is not
# a non-negative integer (the builder would refuse it), drops one whose
# identity key matches no disposition fix entry of the round's
# dispositions-<r>.json (the fixer's text is untrusted and only a fix entry can
# be refused), caps each path at 160 characters like the reason, takes each one's severity from that entry (null when it
# carries none), and marks it repeated when round r-1's fixer disputed the same key that way.
# Given round r's snapshot as a third argument, it also drops each entry the
# next round settles requirement-decided: requirement_settles
# (audit-triage-lib.sh, sourced by the caller; unloaded, nothing settles) holds for the entry's summary in
# the snapshot's counted_keys, the hook's own sidecar read with severity and
# security, against gaia_requirement_verified_disputes. A key counted_keys
# lacks (one the branch did not author) is kept, and so is a key an earlier
# round also had verified-disputed (it was disposed fix again, so no round settled it). The dispositions check's
# unsettled-disputes passes no snapshot and gets every dispute.
# The bound hook stores this list on the checkpoint; audit-accept-finding <n>
# takes entry n's key and refuses it when its severity is critical. A round with no fixer file prints [].
# rc 2 on a bad argument, 5 on an unparseable file, 6 without jq.
gaia_loop_disputed_entries() {
  local run_directory="${1-}" round="${2-}" snapshot="${3:-null}" fixer_file dispositions_file previous_file current previous='[]' dispositions='[]' verified='[]' earlier_verified='[]' earlier_round
  command -v jq >/dev/null 2>&1 || return 6
  [ -n "$run_directory" ] || return 2
  gaia_loop_is_uint "$round" || return 2
  fixer_file="$run_directory/fixer-$round-audit.json"
  dispositions_file="$run_directory/dispositions-$round.json"
  previous_file="$run_directory/fixer-$((round - 1))-audit.json"
  if [ ! -e "$fixer_file" ]; then
    printf '[]\n'
    return 0
  fi
  # shellcheck disable=SC2016
  local select_disputed='[(.results // [])[]? | select(type == "object" and .disposition == "disputed"
      and (.reason | type == "string" and test("^(needs a requirement|conflicts with requirement):")))
    | {member, finding_class, path, line, reason}]'
  current=$(jq -c "$select_disputed" "$fixer_file" 2>/dev/null) || return 5
  if [ "$round" -gt 1 ] && [ -e "$previous_file" ]; then
    previous=$(jq -c "$select_disputed" "$previous_file" 2>/dev/null) || return 5
  fi
  if [ -e "$dispositions_file" ]; then
    dispositions=$(jq -c '[(.entries // [])[]? | select(type == "object")]' "$dispositions_file" 2>/dev/null) || return 5
  fi
  # Only a requirement dispute can settle, so the verifier files are read only
  # when a snapshot is given and the fixer returned one.
  # shellcheck disable=SC2016
  local settles_jq='def requirement_settles($verified): false;'
  case "$snapshot $current" in
    null\ *) ;;
    *'"reason":"conflicts with requirement:'*)
      if [ -n "${_GAIA_REQUIREMENT_SETTLES_JQ-}" ]; then
        settles_jq="$_SECURITY_CLASS_JQ$_GAIA_REQUIREMENT_SETTLES_JQ"
        verified="$(gaia_requirement_verified_disputes "$run_directory" "$round")" || verified='[]'
        earlier_round=1
        while [ "$earlier_round" -lt "$round" ]; do
          earlier_verified="$(jq -n -c --argjson earlier "$earlier_verified" --argjson found "$(gaia_requirement_verified_disputes "$run_directory" "$earlier_round")" '$earlier + $found' 2>/dev/null)" || earlier_verified='[]'
          earlier_round=$((earlier_round + 1))
        done
      fi ;;
  esac
  jq -n -c --argjson current "$current" --argjson previous "$previous" --argjson dispositions "$dispositions" \
    --argjson snapshot "$snapshot" --argjson verified "$verified" --argjson earlier_verified "$earlier_verified" "$settles_jq"'
    def key: [.member, .finding_class, .path, .line];
    (if ($snapshot | type) == "object" and ($snapshot.counted_keys | type) == "array" then $snapshot.counted_keys else [] end) as $summaries
    | [$current[] | select((.path | type == "string" and length > 0) and (.line | type == "number" and . >= 0 and floor == .))
      | key as $k
      | select(any($dispositions[]; .disposition == "fix" and key == $k))
      | select($verified == [] or any($earlier_verified[]; key == $k) or (([$summaries[] | select(key == $k)] | first) | requirement_settles($verified) | not))
      | {member, finding_class, path: (.path | if length > 160 then .[0:157] + "..." else . end), line,
         severity: ([$dispositions[] | select(key == $k) | .severity | select(IN("critical", "major", "minor"))] | first),
         reason,
         repeated: any($previous[]; key == $k)}]'
}

# gaia_loop_checkpoint_disputes <run-directory> <round> <round-snapshot>:
# gaia_loop_disputed_entries for the checkpoint hook, so a dispute the next
# round settles is no human decision there; [] on any failure: a failure drops
# the refused-fix list, and with it audit-accept-finding, rather than the checkpoint.
gaia_loop_checkpoint_disputes() {
  gaia_loop_disputed_entries "$@" || printf '[]\n'
}

# gaia_loop_round_history <state-json>: audit-loop-eval.sh round-history's
# output (shape in that file's header).
gaia_loop_round_history() {
  printf '%s' "$1" | jq -c '. as $state
    | [$state.allowance.answers[] | select(.kind == "accept") | .checkpoint as $index
       | $state.history.checkpoints[] | select(.index == $index) | .at_round] as $accepted_at
    | [($state.allowance.accepted_keys // [])[] | .checkpoint as $index
       | {key, at_round: ([$state.history.checkpoints[] | select(.index == $index) | .at_round] | first)}] as $accepted_keys
    | [$state.history.rounds | to_entries[] | (.key + 1) as $round | .value
       | {round: $round, tree, members: (.members // []), keys: (.snapshot.keys? // null),
          counted_keys: (if (.snapshot.counted_keys? | type) == "array" then .snapshot.counted_keys | map([.member, .finding_class, .path, .line]) else null end),
          closing: (.closing == true), reopened: (.reopened == true),
          human_accept: (.closing == true or any($accepted_at[]; . == $round - 1 or . == $round)),
          human_accepted_keys: [$accepted_keys[] | select(.at_round <= $round) | .key]}]'
}
