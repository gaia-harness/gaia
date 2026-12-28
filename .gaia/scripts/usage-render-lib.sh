# shellcheck shell=bash
# GAIA usage-ledger readouts: the jq views over usage_model and the bash
# printers for the per-PR block, the initiative readout, the reconcile, and
# the shared Cost line with the interval view it prices.
#
# The merge hook prints the per-PR block verbatim, so its Cost line and marker
# literals are a contract with that hook and with the usage-ledger wiki page,
# not free text.
#
# Sourced by usage.sh after usage-lib.sh, usage-resolve-lib.sh and
# usage-active-lib.sh: GAIA_USAGE_VIEW_JQ is composed from GAIA_USAGE_ACTIVE_JQ
# at source time, so a caller that sources the active lib later gets views that
# do not compile. Defines GAIA_USAGE_VIEW_JQ and functions only; no side
# effects at source time.

# Display only: stored values and arithmetic stay raw.
commify() {
  local digits="$1" grouped=""
  case "$digits" in '' | *[!0-9]*) printf '%s' "$digits"; return 0 ;; esac
  while [ "${#digits}" -gt 3 ]; do
    grouped=",${digits:${#digits}-3}${grouped}"
    digits="${digits:0:${#digits}-3}"
  done
  printf '%s%s' "$digits" "$grouped"
}

# gaia_usage_human_duration <seconds>: <N>h<M>m<S>s with the leading zero units
# dropped (45s, 6m39s, 1h0m5s). The one duration formatter every cost line
# prints through.
gaia_usage_human_duration() {
  local seconds="$1" hours minutes
  case "$seconds" in '' | *[!0-9]*) seconds=0 ;; esac
  seconds=$((10#$seconds))
  hours=$((seconds / 3600)) minutes=$((seconds % 3600 / 60)) seconds=$((seconds % 60))
  if [ "$hours" -gt 0 ]; then printf '%dh%dm%ds' "$hours" "$minutes" "$seconds"
  elif [ "$minutes" -gt 0 ]; then printf '%dm%ds' "$minutes" "$seconds"
  else printf '%ds' "$seconds"; fi
}

# _usage_cost_active_suffix <active_seconds> <lower_bound true|false>: ` (<dur> active)`,
# or ` (<dur>+ active)` for a minimum, and nothing unless the first argument is
# a whole number of seconds. A caller with no figure (null, empty, or the terms
# string some callers still pass fourth) gets the plain line.
_usage_cost_active_suffix() {
  [[ ${1-} =~ ^[0-9]+$ ]] || return 0
  printf ' (%s%s active)' "$(gaia_usage_human_duration "$1")" "$([ "${2-}" = true ] && printf '+')"
}

# gaia_usage_cost_line <tokens> <dollars|null> <elapsed_seconds> [<active_seconds> [<lower_bound>]]:
# the shared Cost line, without a newline. Tokens print in millions with one decimal.
gaia_usage_cost_line() {
  local tokens="$1" dollars="$2" elapsed="$3" total money
  case "$tokens" in '' | *[!0-9]*) tokens=0 ;; esac
  total="$(LC_ALL=C awk -v tokens="$tokens" 'BEGIN { printf "%.1fM", tokens / 1000000 }')"
  if [ -z "$dollars" ] || [ "$dollars" = null ]; then money='cost unavailable'
  else money="$(LC_ALL=C printf '$%.2f' "$dollars" 2>/dev/null)" || money='cost unavailable'; fi
  printf 'Cost: %s tokens, %s, %s%s' "$total" "$money" "$(gaia_usage_human_duration "$elapsed")" "$(_usage_cost_active_suffix "${4-}" "${5-}")"
}

# The one wording of each condition that qualifies a figure, printed under the
# Cost line or the cost box (and in the per-PR block) as a plain sentence. Each
# takes no arguments except the flush note, which names the command that reads
# the final numbers.
usage_note_flush_incomplete() { printf 'Some usage was still being saved, so these figures may be low. For the final numbers run: %s' "$1"; }
usage_note_lower_bound() { printf 'Includes a model GAIA has no price for, so the cost is a minimum.'; }
usage_note_session_only() { printf 'Only this session is counted; if the run also used earlier sessions, their usage is not included.'; }
usage_note_active_minimum() { printf 'Some of this spend predates active-time tracking, so the active time is a minimum.'; }
# The per-PR block says the same through a `  ! ` marker instead of a Note.
usage_marker_active_minimum() { printf 'lower bound: some spend predates active-time tracking'; }
usage_marker_lower_bound() { printf 'lower bound: branch spend may predate coverage start'; }

# gaia_usage_interval_view <session_id> <t0> <t1>: one compact JSON line
# {tokens, dollars, elapsed_seconds, unpriced, active_pieces, active_covered,
# active_uncovered} for the segments of that session the attribution rule
# assigns to the interval [t0, t1) (UTC ISO stamps). active_pieces are the
# segments' busy windows as [start, end] fractional epochs clipped to the
# interval, for a caller that unions several sessions; the two flags say
# whether the segments include one with facts and one without. The
# interval is the paired start and close at exactly those instants when the
# ledger holds one, so a branch segment counts only under a command interval,
# as it does in every readout; otherwise a stand-in interval with no ref.
# Reads TELEMETRY_DIRECTORY and USAGE_RATES, so it runs in usage.sh's shell
# after the common flags are parsed and usage_rates_load has run.
# shellcheck disable=SC2016  # jq source, no shell expansion
gaia_usage_interval_view() {
  local session_id="$1" interval_start="$2" interval_end="$3" usage_file="${TELEMETRY_DIRECTORY:-}/usage.jsonl" pricing="${GAIA_PRICING_JQ_DEFS-}"
  [ -f "$usage_file" ] || usage_file=/dev/null
  [ -n "$pricing" ] || pricing='def priced_row($row): {dollars: 0, unpriced: []};'
  # The fixed-string prefilter keeps a long ledger to the rows naming the
  # session; jq then keeps only rows whose session_id is exactly it.
  LC_ALL=C grep -F -- "$session_id" "$usage_file" 2>/dev/null |
    jq -nRc --arg session_id "$session_id" --arg interval_start "$interval_start" --arg interval_end "$interval_end" \
      --argjson rates "${USAGE_RATES:-null}" --arg usage_store "" --arg links_store "" --argjson keys '{}' \
      "$GAIA_USAGE_JQ_DEFS$pricing$GAIA_USAGE_RESOLVE_JQ$GAIA_USAGE_MODEL_JQ$GAIA_USAGE_ACTIVE_JQ"'
      [inputs | (try fromjson catch null) | select(type == "object" and .schema_version == 1 and .session_id == $session_id)] as $rows
      | ($interval_start | usage_epoch) as $start | ($interval_end | usage_epoch) as $interval_stop
      | [$rows[] | select(.kind == "binding")] as $bindings
      | usage_intervals($bindings) as $intervals
      | (([$intervals[] | select(.t0 == $start and .t1 == $interval_stop)] | last)
          // {session_id: $session_id, t0: $start, t1: $interval_stop, key: "interval-view"}) as $interval
      | (if any($intervals[]; . == $interval) then $intervals else $intervals + [$interval] end) as $all_intervals
      | usage_resolve_t([$rows[] | select(.kind == "segment")]; $bindings; $all_intervals) as $resolved
      | (if $start == null or $interval_stop == null then []
         else [$resolved[]
           | select(.rkey == $interval.key and ._t != null and $start <= ._t and ._t < $interval_stop) | usage_priced] end) as $segments
      | usage_sum($segments) as $sum
      # The index sees every segment of the session, so each territory is cut
      # against its real neighbors, not only those inside the interval.
      | usage_active_index($rows; $resolved) as $active_index
      | usage_active_figure($active_index; $segments; $start; $interval_stop) as $active
      | {tokens: $sum.total, dollars: $sum.usd,
         elapsed_seconds: (if $start == null or $interval_stop == null then 0 else ([$interval_stop - $start, 0] | max | floor) end),
         unpriced: (($sum.unpriced | length) > 0),
         active_pieces: (if $start == null or $interval_stop == null then []
           else [usage_active_pieces($active_index; $segments)[] | [([.[0], $start] | max), ([.[1], $interval_stop] | min)] | select(.[1] > .[0])] end),
         active_covered: ($active.active_seconds != null),
         active_uncovered: ($active.active_lower_bound or ($active.active_seconds == null and ($segments | length) > 0))}'
}

# _usage_safe <text>: a value read from a transcript, the ledger, or gh, with
# every character outside a plain-name set replaced, so a hook readout carries
# no shell syntax, control sequence, or line break from an untrusted source.
_usage_safe() { printf '%s' "${1//[^A-Za-z0-9._:%@+\/ ,-]/?}"; }

_usage_money() {
  if [ -z "$1" ] || [ "$1" = null ]; then printf 'unavailable (rate table unreadable)'; return 0; fi
  LC_ALL=C printf '$%.2f' "$1" 2>/dev/null || printf 'unavailable'
}

# usage_pr_scope: the sessions the per-PR view must resolve to know every
# segment that can land in $reference_set (a usage_set of the branch key and each root's
# closure). A segment's resolution reads only its own session's bindings and
# non-inherit segments, so a candidate session is passed whole and in file
# order: usage_intervals pairs each close with the latest start of its session
# and workflow and the usd sums add in order, so filtering a candidate's rows to
# those keyed in $reference_set, or keeping only the matching segments, would change a figure.
# A session is a candidate through a research, declare or close binding whose
# ref is in $reference_set, or a segment whose raw key is in $reference_set. The id is
# grouped as `tojson` so a non-string id compares as usage_by_session_id treats it.
# fact_rows are the candidates' cursor rows that carry facts and their activity
# rows, which the active-time index reads beside the segments and bindings.
# shellcheck disable=SC2034,SC2016  # consumed by usage.sh; jq source, no shell expansion
GAIA_USAGE_PRUNE_JQ='
def usage_pr_scope($usage_records; $reference_set):
  (reduce ((($usage_records[] | select(.kind == "binding" and (.type == "research" or .type == "declare" or .type == "close")
                and (.ref | type) == "string" and $reference_set[.ref] == true)),
            ($usage_records[] | select(.kind == "segment" and (.key | type) == "string" and $reference_set[.key] == true)))
           | .session_id | tojson) as $session ({}; .[$session] = true)) as $session_set
  | {segs: [$usage_records[] | select(.kind == "segment" and $session_set[.session_id | tojson] == true)],
     bindings: [$usage_records[] | select(.kind == "binding" and $session_set[.session_id | tojson] == true)],
     fact_rows: [$usage_records[] | select(((.kind == "cursor" and (.act | type) == "object") or .kind == "activity")
                and $session_set[.session_id | tojson] == true)]};
'

# shellcheck disable=SC2034,SC2016  # consumed by usage.sh; jq source, no shell expansion
GAIA_USAGE_VIEW_BODY_JQ='
def usage_unattributed: (.rkey | type) != "string" or (.rkey | startswith("session:"));
# $closure_set is usage_set of a closure: a lookup per segment, not a scan of the closure.
def usage_set($references): reduce $references[] as $reference ({}; .[$reference] = true);
def usage_in($closure_set): (.rkey | type) == "string" and $closure_set[.rkey] == true;
# Elapsed seconds from the earliest first_ts to the latest last_ts of the group.
def usage_elapsed($group):
  ([$group[] | ._t | select(. != null)] | min) as $first
  | ([$group[] | (.last_ts // .first_ts) | usage_epoch | select(. != null)] | max) as $last
  | if $first == null or $last == null then 0 else ([$last - $first, 0] | max | floor) end;
# {active_seconds, active_lower_bound} of the group, clipped to the span usage_elapsed measures.
def usage_elapsed_active($active_index; $group):
  usage_active_figure($active_index; $group;
    ([$group[] | ._t | select(. != null)] | min);
    ([$group[] | (.last_ts // .first_ts) | usage_epoch | select(. != null)] | max));
# The active-time index over the sessions $group touches: their raw rows and
# every resolved segment of theirs. A segment the index never saw gets no
# pieces, and a territory cut only against the group would claim windows that
# belong to its neighbors, so each session goes in whole, never the ledger.
def usage_readout_active_index($usage_records; $resolved; $group):
  usage_set([$group[] | .session_id | tojson]) as $sessions
  | usage_active_index([$usage_records[] | select($sessions[.session_id | tojson] == true)];
      [$resolved[] | select($sessions[.session_id | tojson] == true)]);

# The views read rows and keys only through their parameters; the wrappers
# below bind the globals $usage_store, $links_store, and $keys for the legacy
# readout, which usage.sh falls back to when the memo readout fails and which
# still calls the views by these names. A $keys parameter also defines a filter named keys that
# shadows the builtin inside the def, so these bodies spell it to_entries.
#
# $excluded is an object keyed by the session ids whose rows the view drops.
def usage_view_pr_of($all_records; $links; $pr; $key; $keys; $excluded):
  [$all_records[] | select($excluded[(.session_id // "") | tostring] != true)] as $usage_records
  | usage_edges($links; $keys) as $edges
  | ([$usage_records[] | select(.kind == "segment") | {epoch: (.first_ts | usage_epoch), iso: .first_ts} | select(.epoch != null)]
      | min_by(.epoch)) as $coverage_start
  | (if $coverage_start == null then null else $coverage_start.iso[0:10] end) as $coverage
  | ($key // (if $pr == null then null
       else usage_pr_branch($links; $edges; $pr)
         // ([$links[] | select(.kind == "merge" and .pr == $pr) | .key | strings] | last) end)) as $pr_key
  | if $pr_key == null then {pr: $pr, key: null, session_ids: [], coverage: $coverage}
    else usage_window($links; $pr_key; $pr) as $window
      | [usage_roots($edges; $pr_key)[] | select(. != $pr_key) | {root: ., closure_set: usage_set(usage_closure($edges; .))}] as $root_closures
      | usage_pr_scope($usage_records; usage_set([$pr_key] + [$root_closures[].closure_set | to_entries[] | .key])) as $scope
      | usage_resolve_t($scope.segs; $scope.bindings; usage_intervals($scope.bindings)) as $segments
      | [$segments[] | select(.rkey == $pr_key)] as $mine
      | [$mine[] | ._t as $epoch
          | select($epoch != null and ($window.from == null or $window.from < $epoch) and ($window.to == null or $epoch <= $window.to))] as $in_window
      | ([$mine[] | ._t | select(. != null)] | min) as $earliest
      | ($in_window | map(usage_priced)) as $priced
      # A mutant scope may return only segs and bindings; its index then reads the facts the segments carry.
      | usage_active_index($scope.segs + $scope.bindings + ($scope.fact_rows // []); $segments) as $active_index
      | {pr: $pr, key: $pr_key, window: $window, sum: usage_sum($priced), elapsed_seconds: usage_elapsed($priced),
         session_ids: ([$priced[].session_id | strings] | unique),
         first_spend_at: ($priced | map(select(._t != null)) | min_by(._t) | .first_ts)}
        + usage_elapsed_active($active_index; $priced)
        + {coverage: $coverage,
         lower_bound: ($earliest != null and $coverage_start != null and ($earliest - $coverage_start.epoch) < 86400),
         roots: [$root_closures[] | . as $root_closure
           | {root: $root_closure.root, sum: usage_sum([$segments[] | select(usage_in($root_closure.closure_set)) | usage_priced])}]}
    end;

def usage_view_pr($pr; $key; $excluded):
  usage_view_pr_of(usage_rows($usage_store); usage_rows($links_store); $pr; $key; $keys; $excluded);

# One root of an initiative: its priced segments, their sum, and its nodes. A
# node is listed when it owns resolved spend, or when an explicit edge from
# inside the closure reaches it; only the second kind is marked.
def usage_initiative_root($readout_model; $root):
  usage_closure($readout_model.edges; $root) as $closure | usage_set($closure) as $closure_set
  | [$readout_model.segs[] | select(usage_in($closure_set)) | usage_priced] as $root_segments
  | (reduce $root_segments[] as $segment ({}; .[$segment.rkey] += [$segment])) as $segments_by_reference
  | usage_set([$readout_model.edges[] | select(.explicit and $closure_set[.parent] == true) | .child]) as $explicit_children
  | {root: $root, sum: usage_sum($root_segments),
     nodes: ([$closure[] | . as $node
       | ($segments_by_reference[$node] // []) as $owned_segments
       | ($node != $root and $explicit_children[$node] == true) as $is_explicit
       | select(($owned_segments | length) > 0 or $is_explicit)
       | {ref: $node, sum: usage_sum($owned_segments), explicit: $is_explicit}] | sort_by(.ref)),
     segments: $root_segments};

def usage_view_initiative_of($usage_records; $links; $reference; $keys):
  usage_model_base_of($usage_records; $links; $keys) as $readout_model
  | {coverage: $readout_model.coverage,
     roots: [usage_roots($readout_model.edges; $reference)[] | usage_initiative_root($readout_model; .) | del(.segments)]};

def usage_view_initiative($reference):
  usage_view_initiative_of(usage_rows($usage_store); usage_rows($links_store); $reference; $keys);

# The full-cycle line: $reference is the root itself (its closure, never its
# ancestors). Elapsed runs from the earliest first_ts to the latest last_ts
# under the root.
def usage_view_initiative_line_of($usage_records; $links; $reference; $keys):
  usage_model_base_of($usage_records; $links; $keys) as $readout_model
  | usage_initiative_root($readout_model; $reference) as $root
  | ([$root.segments[] | ._t | select(. != null)] | min) as $first
  | ([$root.segments[] | (.last_ts // .first_ts) | usage_epoch | select(. != null)] | max) as $last
  | usage_readout_active_index($usage_records; $readout_model.segs; $root.segments) as $active_index
  | {tokens: $root.sum.total, dollars: $root.sum.usd, unpriced: $root.sum.unpriced,
     elapsed_seconds: (if $first == null or $last == null then 0 else ([$last - $first, 0] | max | floor) end)}
    + usage_active_figure($active_index; $root.segments; $first; $last)
    + {terms: [$root.nodes[] | {ref, usd: .sum.usd}]};

def usage_view_initiative_line($reference):
  usage_view_initiative_line_of(usage_rows($usage_store); usage_rows($links_store); $reference; $keys);

# The cost box: a row per workflow run closed under the root (the interval a
# close pairs with a start, named by the workflow of its close), a row for the
# implementation spend on the branch and PR nodes under the root, a row for anything
# else the closure owns, and the whole closure as the total. A segment
# lands in the latest interval of its session that holds it, as in
# usage_resolve_t, so the rows partition the total.
def usage_view_box_of($usage_records; $links; $reference; $keys):
  usage_model_base_of($usage_records; $links; $keys) as $readout_model
  | usage_initiative_root($readout_model; $reference) as $root
  | [$usage_records[] | select(.kind == "binding")] as $bindings
  | [$bindings[] | select(.type == "close" and .ref == $reference) | . + {_t: (.ts | usage_epoch)}] as $closes
  | [usage_intervals($bindings)[] | select(.key == $reference) | . as $interval
      | . + {workflow: ([$closes[] | select(.session_id == $interval.session_id and ._t == $interval.t1) | .workflow] | first)}] as $mine
  | [$root.segments[] | . as $segment
      | (if $segment.rkey == $reference and $segment._t != null
         then ([$mine[] | select(.session_id == $segment.session_id and .t0 <= $segment._t and $segment._t < .t1)] | sort_by(.t0) | last)
         else null end) as $interval
      | $segment + {_workflow: ($interval.workflow // null)}] as $segments
  | usage_readout_active_index($usage_records; $readout_model.segs; $root.segments) as $active_index
  # A workflow row clips its active figure to its runs, the rest to their own
  # spend, and the total to the whole root, so a window two rows share counts
  # once in the total.
  | def row($row_label; $group; $elapsed_seconds; $active):
      usage_sum($group) as $sum
      | {label: $row_label, tokens: $sum.total, dollars: $sum.usd, unpriced: (($sum.unpriced | length) > 0), elapsed_seconds: $elapsed_seconds}
        + $active;
    ([$segments[] | select(._workflow != null)] | group_by(._workflow)
      | map(. as $group | $group[0]._workflow as $workflow
          | [$mine[] | select(.workflow == $workflow)] as $workflow_intervals
          | ($workflow_intervals | map(.t0) | min) as $workflow_from
          | ($workflow_intervals | map(.t1) | max) as $workflow_to
          | {t0: ([$workflow_intervals[].t0] | min),
             row: row($workflow; $group;
                      ([($workflow_intervals | map(.t1) | max) - ($workflow_intervals | map(.t0) | min), 0] | max | floor);
                      usage_active_figure($active_index; $group; $workflow_from; $workflow_to))})
      | sort_by(.t0) | map(.row)) as $workflow_rows
  | [$segments[] | select(._workflow == null)] as $rest
  | [$rest[] | select((.rkey | type) == "string" and (.rkey | test("^(branch|pr):")))] as $execute
  | [$rest[] | select(((.rkey | type) == "string" and (.rkey | test("^(branch|pr):"))) | not)] as $other
  | {rows: ($workflow_rows
      + (if ($execute | length) > 0 then [row("Execute"; $execute; usage_elapsed($execute); usage_elapsed_active($active_index; $execute))] else [] end)
      + (if ($other | length) > 0 then [row("Other work"; $other; usage_elapsed($other); usage_elapsed_active($active_index; $other))] else [] end)),
     total: ({tokens: $root.sum.total, dollars: $root.sum.usd, unpriced: (($root.sum.unpriced | length) > 0)}
       + {elapsed_seconds: usage_elapsed($root.segments)} + usage_elapsed_active($active_index; $root.segments))};

def usage_view_box($reference):
  usage_view_box_of(usage_rows($usage_store); usage_rows($links_store); $reference; $keys);

# "No initiative link" counts attributed spend whose key is a branch, command,
# or PR with no live parent: the lineage kinds are initiatives themselves.
def usage_view_reconcile_of($usage_records; $links; $keys):
  usage_model_of($usage_records; $links; $keys) as $readout_model
  | usage_set([$readout_model.edges[].child | strings]) as $children
  | [$readout_model.segs[] | select(usage_unattributed)] as $unattributed_segments
  | [$readout_model.segs[] | select(usage_unattributed | not)] as $attributed_segments
  | {coverage: $readout_model.coverage, attributed: usage_sum($attributed_segments), unattributed: usage_sum($unattributed_segments), all: usage_sum($readout_model.segs),
     nolink: usage_sum([$attributed_segments[] | select(.rkey | test("^(branch|command|pr):")) | .rkey as $raw_key
       | select($children[$raw_key] != true)])};

def usage_view_reconcile:
  usage_view_reconcile_of(usage_rows($usage_store); usage_rows($links_store); $keys);
'

# shellcheck disable=SC2034  # consumed by usage.sh
GAIA_USAGE_VIEW_JQ="$GAIA_USAGE_ACTIVE_JQ$GAIA_USAGE_PRUNE_JQ$GAIA_USAGE_VIEW_BODY_JQ"

# usage_rates_load <table-override> <main_root> [models_json]: sets USAGE_RATES
# to the distributed rate table with the local override overlaid, or null when
# none loads. A non-empty <table-override> replaces the distributed table (the
# --rate-table seam). It never touches the network, so a model absent from both
# tables prices as unpriced. The models argument is accepted and unused.
# shellcheck disable=SC2034  # USAGE_RATES is read by the caller
usage_rates_load() {
  USAGE_RATES=null
  declare -F gaia_rates_load >/dev/null 2>&1 || return 0
  gaia_rates_load "$2" "$1"
  USAGE_RATES="$GAIA_RATES_JSON"
}

# usage_models_of <keys-json>: the models list a gaia_usage_keys_json object
# carries, printed compact (nothing when it could not be listed); a non-zero rc
# (the jq error, status 5) when the object has none, so the caller lists them
# itself.
usage_models_of() {
  jq -r 'if has("models") then (.models | if . == null then empty else tojson end) else error("no models") end' \
    <<<"$1" 2>/dev/null
}

# _usage_unread_on_branch <key> <window-json> <path> <offset>: rc 0 when the file
# holds assistant lines past <offset> on branch <key> and inside the window. It
# adds to the caller's mapped_branches and key_branches, so a branch name is
# mapped once per readout.
_usage_unread_on_branch() {
  local key="$1" window="$2" path="$3" offset="$4" raw_branch may_match=0
  local -a new_branches=()
  # The names come from grep because parsing every transcript of a backlog
  # overruns the merge hook's time cap. Only a file naming the branch is parsed.
  while IFS= read -r raw_branch; do
    raw_branch="${raw_branch#*:\"}"
    raw_branch="${raw_branch%\"}"
    case "$mapped_branches" in
      *$'\n'"$raw_branch"$'\n'*) ;;
      *)
        mapped_branches="$mapped_branches$raw_branch"$'\n'
        new_branches[${#new_branches[@]}]="$raw_branch"
        ;;
    esac
    case "$key_branches" in *$'\n'"$raw_branch"$'\n'*) may_match=1 ;; esac
  done < <(tail -c +"$((offset + 1))" "$path" 2>/dev/null | LC_ALL=C grep -oE '"gitBranch":"[^"]*"' | LC_ALL=C sort -u)
  if [ "${#new_branches[@]}" -gt 0 ]; then
    while IFS= read -r raw_branch; do
      key_branches="$key_branches$raw_branch"$'\n'
      may_match=1
    done < <(gaia_usage_branch_map "${new_branches[@]}" 2>/dev/null |
      jq -r --arg key "$key" 'to_entries[] | select(.value.key == $key) | .key' 2>/dev/null)
  fi
  [ "$may_match" = 1 ] || return 1
  tail -c +"$((offset + 1))" "$path" 2>/dev/null |
    jq -enR --argjson window "$window" --arg key_branches "$key_branches" '($key_branches | split("\n") | map(select(. != ""))) as $names
      | any(inputs | fromjson? | objects | select(.type == "assistant")
        | (try (.timestamp | sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601) catch null) as $epoch
        | select($epoch != null and ($window.from == null or $window.from < $epoch) and ($window.to == null or $epoch <= $window.to))
        | .gitBranch | strings; IN($names[]))' >/dev/null 2>&1
}

# usage_unflushed <projects_root> <main_root> <telemetry_dir> <view-json>:
# "<files>\t<bytes>" not yet recorded, or nothing. A view that names its
# sessions (session_ids) limits the count to their transcripts, plus those of a
# session recorded elsewhere whose unread lines are on the view's branch. A
# session listed in EXCLUDED_IDS_FILE is never one of those. A truncated file
# counts whole, since the flusher re-reads it from the start.
usage_unflushed() {
  local view_json="$4" cache="$3/usage-cursors.json" sessions size offset path session file_bytes file_count=0 byte_total=0
  local key="" window="" recorded="" mapped_branches=$'\n' key_branches=$'\n'
  sessions="$(jq -r 'if .session_ids then .session_ids[] else "*" end' <<<"$view_json")"
  if [ "$sessions" != '*' ]; then
    key="$(jq -r '.key // empty' <<<"$view_json")"
    window="$(jq -c '.window' <<<"$view_json")"
    recorded="$(jq -r --rawfile excluded_ids "${EXCLUDED_IDS_FILE:-/dev/null}" \
      '([.pairs | keys[] | split("|")[0]] | unique) - ($excluded_ids | split("\n")) | .[]' "$cache" 2>/dev/null)"
  fi
  while IFS=$'\t' read -r size offset path; do
    [ -n "$path" ] || continue
    session="${path%%/subagents/*}"
    session="${session##*/}"
    session="${session%.jsonl}"
    case $'\n'"$sessions"$'\n' in
      *$'\n*\n'* | *$'\n'"$session"$'\n'*) ;;
      *)
        # A session with nothing recorded yet is not tied to a pull request.
        [ -n "$key" ] || continue
        case $'\n'"$recorded"$'\n' in *$'\n'"$session"$'\n'*) ;; *) continue ;; esac
        _usage_unread_on_branch "$key" "$window" "$path" "$((size < offset ? 0 : offset))" || continue
        ;;
    esac
    file_bytes=$((size - offset))
    [ "$file_bytes" -ge 0 ] || file_bytes="$size"
    file_count=$((file_count + 1))
    byte_total=$((byte_total + file_bytes))
  done < <(gaia_usage_due_files "$1" "$2" "$3")
  [ "$file_count" -eq 0 ] || printf '%d\t%d\n' "$file_count" "$byte_total"
}

# The memo path loads rates in a subshell, so the status is read again here
# from the caller's MAIN_ROOT; the flag keeps a multi-root readout to one line.
_usage_override_marker() {
  if [ -z "${_USAGE_OVERRIDE_MARKED:-}" ] && declare -F gaia_rates_override_status >/dev/null 2>&1 &&
    [ "$(gaia_rates_override_status "${MAIN_ROOT:-}")" = unparseable ]; then
    _USAGE_OVERRIDE_MARKED=1
    printf '  ! rate override ignored (unparseable): .gaia/local/telemetry/token-rates.override.json\n'
  fi
  return 0
}

# _usage_markers <view-json> <hooks_ok> <unflushed "n<TAB>bytes" or ""> [extra marker...]
_usage_markers() {
  local view_json="$1" hooks="$2" unflushed="$3" marker unpriced_models tab=$'\t'
  shift 3
  _usage_override_marker
  [ "$hooks" = 1 ] || printf '  ! capture hooks not registered\n'
  if [ -n "$unflushed" ]; then printf '  ! unflushed: %s file(s), %s bytes not yet recorded\n' "${unflushed%%"$tab"*}" "${unflushed#*"$tab"}"; fi
  for marker in "$@"; do printf '  ! %s\n' "$marker"; done
  unpriced_models="$(jq -r '[.sum // empty, .all // empty, (.roots // [])[].sum] | map(.unpriced[]) | unique | join(", ")' <<<"$view_json")"
  if [ -n "$unpriced_models" ]; then printf '  ! lower bound: unpriced model(s) %s\n' "$(_usage_safe "$unpriced_models")"; fi
}

# usage_render_pr <view-json> <hooks_ok> <unflushed> <partial 0|1> <unconfirmed 0|1> <raw branch or ""> [json 0|1]
# The figures print as the plain Cost line. json prints the view itself, every
# figure unrounded, and the markers that say why one is low or missing on stderr.
# Tab is IFS whitespace, so `read` collapses an empty field; every field the
# view can leave empty gets a placeholder, and the key's `-` is mapped back here.
usage_render_pr() {
  local view_json="$1" hooks="$2" unflushed="$3" partial="$4" unconfirmed="$5" raw_branch="$6" as_json="${7:-0}" rerun_flags
  local pr key coverage_start lower_bound active_lower_bound title
  local -a extra=()
  IFS=$'\t' read -r pr key coverage_start lower_bound active_lower_bound < <(jq -r '[(.pr // "?"), (.key // "-"),
      (.coverage // "none"), (.lower_bound // false), (.active_lower_bound // false)] | @tsv' <<<"$view_json")
  if [ "$as_json" = 1 ]; then
    [ "$lower_bound" = true ] && extra[${#extra[@]}]="$(usage_marker_lower_bound)"
    [ "$active_lower_bound" = true ] && extra[${#extra[@]}]="$(usage_marker_active_minimum)"
    _usage_markers "$(jq -c '{sum}' <<<"$view_json")" "$hooks" "$unflushed" ${extra[@]+"${extra[@]}"} >&2
    jq -c 'del(.session_ids)' <<<"$view_json"
    return 0
  fi
  [ "$key" = - ] && key=""
  if [ "$partial" = 1 ]; then
    extra[${#extra[@]}]="$(usage_note_flush_incomplete "$(if [[ $pr =~ ^[1-9][0-9]*$ ]]; then printf 'bash .gaia/scripts/usage.sh pr %s' "$pr"; else printf 'the same usage.sh pr command'; fi)")"
  fi
  if [ "$unconfirmed" = 1 ]; then
    # The hint is a runnable command read by Claude and the branch name is
    # chosen by whoever opened the PR: only a grammar-checked key or a
    # shell-inert raw name is printed, else a placeholder.
    if [[ $key =~ ^branch:(%[0-9a-f]{16}|[A-Za-z0-9._/-]{1,128})$ ]]; then rerun_flags="--key $key"
    elif [[ $raw_branch =~ ^[A-Za-z0-9._/+-]+$ && $raw_branch != -* ]]; then rerun_flags="--branch $raw_branch"
    else rerun_flags="--branch <branch>"; fi
    extra[${#extra[@]}]="merge not confirmed; boundary not recorded (record it: bash .gaia/scripts/usage.sh link --merge ${pr/\?/<N>} $rerun_flags)"
  fi
  if [ -z "$key" ]; then
    printf '[PR cost] pr:%s (branch unresolved)\n' "$(_usage_safe "$pr")"
    printf '  coverage start: %s\n' "$(_usage_safe "$coverage_start")"
    _usage_markers "$view_json" "$hooks" "$unflushed" ${extra[@]+"${extra[@]}"}
    return 0
  fi
  [ "$lower_bound" = true ] && extra[${#extra[@]}]="$(usage_marker_lower_bound)"
  if [[ $pr =~ ^[1-9][0-9]*$ ]]; then title="PR #$pr Cost"; else title="$(_usage_safe "$key") Cost"; fi
  if [ "$hooks" = 1 ]; then
    # Every shown figure is the whole window or a part of it, so the window's
    # own flag says whether any of them is a minimum.
    [ "$active_lower_bound" = true ] && extra[${#extra[@]}]="$(usage_marker_active_minimum)"
    _usage_box_print "$(jq -c 'def row($row_label; $figures):
        {label: $row_label, tokens: $figures.sum.total, dollars: $figures.sum.usd, unpriced: (($figures.sum.unpriced | length) > 0),
         elapsed_seconds: $figures.elapsed_seconds, active_seconds: $figures.active_seconds, active_lower_bound: $figures.active_lower_bound};
      {rows: [row("Total"; .)], total: {elapsed_seconds, active_seconds, active_lower_bound}}' <<<"$view_json")" "$title" "" marker
  else
    printf '%s\n' "$title"
  fi
  # Only the PR's own spend names unpriced models; the roots are not shown.
  _usage_markers "$(jq -c '{sum}' <<<"$view_json")" "$hooks" "$unflushed" ${extra[@]+"${extra[@]}"}
}

usage_render_initiative() {
  local view_json="$1" hooks="$2" unflushed="$3" coverage_start root i root_count node_reference total_tokens usd explicit_marker
  coverage_start="$(jq -r '.coverage // "none"' <<<"$view_json")"
  root_count="$(jq -r '.roots | length' <<<"$view_json")"
  i=0
  while [ "$i" -lt "$root_count" ]; do
    root="$(jq -r --argjson i "$i" '.roots[$i].root' <<<"$view_json")"
    printf '[initiative %s]  coverage start: %s\n' "$(_usage_safe "$root")" "$(_usage_safe "$coverage_start")"
    if [ "$hooks" = 1 ]; then
      while IFS=$'\t' read -r node_reference total_tokens usd explicit_marker; do
        [ "$explicit_marker" = true ] && explicit_marker='  (explicit link)' || explicit_marker=''
        printf '  %s  tokens %s  est. %s%s\n' "$(_usage_safe "$node_reference")" "$(commify "$total_tokens")" "$(_usage_money "$usd")" "$explicit_marker"
      done < <(jq -r --argjson i "$i" '.roots[$i].nodes[] | [.ref, .sum.total, (.sum.usd // "null"), .explicit] | @tsv' <<<"$view_json")
      IFS=$'\t' read -r total_tokens usd < <(jq -r --argjson i "$i" '.roots[$i].sum | [.total, (.usd // "null")] | @tsv' <<<"$view_json")
      printf '  total (distinct segments): tokens %s  est. %s\n' "$(commify "$total_tokens")" "$(_usage_money "$usd")"
    fi
    printf '  note: initiative totals overlap; never sum them across roots\n'
    _usage_markers "$(jq -c --argjson i "$i" '{sum: .roots[$i].sum}' <<<"$view_json")" "$hooks" "$unflushed"
    i=$((i + 1))
  done
}

# usage_render_initiative_line <view-json> <hooks_ok> <unflushed> <json 0|1>
usage_render_initiative_line() {
  local view_json="$1" as_json="$4" tokens dollars elapsed unpriced_count active active_lower_bound
  if [ "$as_json" = 1 ]; then
    jq -c '{tokens, dollars, elapsed_seconds, active_seconds, active_lower_bound}' <<<"$view_json"
    return 0
  fi
  IFS=$'\t' read -r tokens dollars elapsed unpriced_count active active_lower_bound < <(jq -r '[.tokens, (.dollars // "null"), .elapsed_seconds, (.unpriced | length),
      (.active_seconds // "-"), (.active_lower_bound // false)] | @tsv' <<<"$view_json")
  _usage_override_marker
  gaia_usage_cost_line "$tokens" "$dollars" "$elapsed" "$active" "$active_lower_bound"
  printf '\n'
  if [ "$unpriced_count" != 0 ]; then printf 'Note: %s\n' "$(usage_note_lower_bound)"; fi
  if _usage_active_minimum_shown "$active" "$active_lower_bound"; then printf 'Note: %s\n' "$(usage_note_active_minimum)"; fi
  return 0
}

# _usage_active_minimum_shown <active_seconds> <lower_bound>: rc 0 when the
# figure prints and carries `+`, the case the minimum Note or marker explains.
_usage_active_minimum_shown() { [[ ${1-} =~ ^[0-9]+$ ]] && [ "${2-}" = true ]; }

# _usage_box_money <cents|null> <unpriced true|false>: the price as the box shows it.
_usage_box_money() {
  if [ "$1" = null ]; then printf 'cost unavailable'; return 0; fi
  [ "$2" != true ] || printf 'at least '
  printf '$%d.%02d' "$(($1 / 100))" "$(($1 % 100))"
}

# usage_render_box <view-json> <hooks_ok> <unflushed> <ref> <json 0|1> <flush_incomplete 0|1>:
# the initiative cost box.
usage_render_box() {
  local view_json="$1" reference="$4" as_json="$5" flush_incomplete="$6" flush_command=""
  if [ "$as_json" = 1 ]; then
    jq -c '{rows: [.rows[] | {label: .label, tokens, dollars, elapsed_seconds, active_seconds, active_lower_bound}],
      total: (.total | {tokens, dollars, elapsed_seconds, active_seconds, active_lower_bound})}' <<<"$view_json"
    return 0
  fi
  [ "$flush_incomplete" = 0 ] || flush_command="bash .gaia/scripts/usage.sh initiative $(_usage_safe "$reference") --box"
  _usage_box_print "$view_json" "$(_usage_safe "${reference#*:}") Cost" "$flush_command" note
}

# _usage_box_print <box-json {rows, total}> <title> <flush note command or ""> [note|marker]:
# the box, or the plain Cost line for one row. The caller makes the title safe.
# A row or total whose active_seconds is a number shows it beside the wall
# clock. When one shown figure is a minimum, `note` (the default) prints the
# active Note; `marker` prints nothing about it, for a caller that says it as a
# marker of its own.
# Tokens, price, elapsed time and active time are each right-aligned to the
# widest value in that column, the Total's included.
# Every figure is rounded once, to the 0.1M and the cent it shows, and the Total
# row adds those rounded rows, so the column on screen always sums. The box is
# plain ASCII, so its width counted in bytes is its width on screen, and the
# script pads it: the right border is one column whatever the figures' widths.
_usage_box_print() {
  local view_json="$1" title="$2" flush_command="$3" announce="${4:-note}"
  local label tokens dollars elapsed unpriced tenths cents row_count=0 label_width=0 content_width=0 total_tenths=0 total_cents=0 total_unpriced=false cents_unavailable=false
  local row_total total_elapsed total_cents_or_null inner line border active active_lower_bound total_active total_active_lower_bound
  local minimum_shown=false index column_index
  local -a labels=() row_tokens=() row_prices=() row_elapsed=() row_actives=() column_widths=(0 0 0 0) row_figures=()
  row_total="$(jq -r '.rows | length' <<<"$view_json")"
  if [ "$row_total" = 1 ]; then
    # One line item is one plain Cost line, the shape `record` prints.
    IFS=$'\t' read -r tokens dollars elapsed unpriced active active_lower_bound < <(jq -r '.rows[0] | [.tokens, (.dollars // "null"), .elapsed_seconds, .unpriced,
        (.active_seconds // "-"), (.active_lower_bound // false)] | @tsv' <<<"$view_json")
    _usage_override_marker
    gaia_usage_cost_line "$tokens" "$dollars" "$elapsed" "$active" "$active_lower_bound"
    printf '\n'
    if [ -n "$flush_command" ]; then printf 'Note: %s\n' "$(usage_note_flush_incomplete "$flush_command")"; fi
    if [ "$unpriced" = true ]; then printf 'Note: %s\n' "$(usage_note_lower_bound)"; fi
    if [ "$announce" = note ] && _usage_active_minimum_shown "$active" "$active_lower_bound"; then printf 'Note: %s\n' "$(usage_note_active_minimum)"; fi
    return 0
  fi
  printf '%s\n\n' "$title"
  while IFS=$'\t' read -r label tokens dollars elapsed unpriced active active_lower_bound; do
    tenths="$(LC_ALL=C awk -v tokens="$tokens" 'BEGIN { printf "%d", tokens / 100000 + 0.5 }')"
    if [ "$dollars" = null ]; then cents=null; cents_unavailable=true
    else
      cents="$(LC_ALL=C awk -v dollars="$dollars" 'BEGIN { printf "%d", dollars * 100 + 0.5 }')"
      total_cents=$((total_cents + cents))
    fi
    total_tenths=$((total_tenths + tenths))
    [ "$unpriced" != true ] || total_unpriced=true
    label="$(_usage_safe "$label")"
    [ "${#label}" -le "$label_width" ] || label_width=${#label}
    if _usage_active_minimum_shown "$active" "$active_lower_bound"; then minimum_shown=true; fi
    labels[row_count]="$label"
    row_tokens[row_count]="$((tenths / 10)).$((tenths % 10))"
    row_prices[row_count]="$(_usage_box_money "$cents" "$unpriced")"
    row_elapsed[row_count]="$(gaia_usage_human_duration "$elapsed")"
    row_actives[row_count]="$(_usage_cost_active_suffix "$active" "$active_lower_bound")"
    row_count=$((row_count + 1))
  done < <(jq -r '.rows[] | [.label, .tokens, (.dollars // "null"), .elapsed_seconds, .unpriced,
      (.active_seconds // "-"), (.active_lower_bound // false)] | @tsv' <<<"$view_json")
  if [ "$row_count" = 0 ]; then
    printf 'No usage has been recorded for this yet.\n'
    return 0
  fi
  IFS=$'\t' read -r total_elapsed total_active total_active_lower_bound < <(jq -r '.total | [.elapsed_seconds,
      (.active_seconds // "-"), (.active_lower_bound // false)] | @tsv' <<<"$view_json")
  if [ "$cents_unavailable" = true ]; then total_cents_or_null=null; else total_cents_or_null=$total_cents; fi
  # The Total is the last entry, under the rows' own columns.
  [ "$label_width" -ge 5 ] || label_width=5
  labels[row_count]=Total
  row_tokens[row_count]="$((total_tenths / 10)).$((total_tenths % 10))"
  row_prices[row_count]="$(_usage_box_money "$total_cents_or_null" "$total_unpriced")"
  row_elapsed[row_count]="$(gaia_usage_human_duration "$total_elapsed")"
  row_actives[row_count]="$(_usage_cost_active_suffix "$total_active" "$total_active_lower_bound")"
  if _usage_active_minimum_shown "$total_active" "$total_active_lower_bound"; then minimum_shown=true; fi
  index=0
  while [ "$index" -le "$row_count" ]; do
    column_index=0
    for line in "${row_tokens[index]}" "${row_prices[index]}" "${row_elapsed[index]}" "${row_actives[index]}"; do
      [ "${#line}" -le "${column_widths[column_index]}" ] || column_widths[column_index]=${#line}
      column_index=$((column_index + 1))
    done
    index=$((index + 1))
  done
  index=0
  while [ "$index" -le "$row_count" ]; do
    row_figures[index]="$(printf '%*sM tokens, %*s, %*s%*s' "${column_widths[0]}" "${row_tokens[index]}" "${column_widths[1]}" "${row_prices[index]}" \
      "${column_widths[2]}" "${row_elapsed[index]}" "${column_widths[3]}" "${row_actives[index]}")"
    [ $((label_width + 2 + ${#row_figures[index]})) -le "$content_width" ] || content_width=$((label_width + 2 + ${#row_figures[index]}))
    index=$((index + 1))
  done
  inner=$((content_width + 2))
  border="+$(printf '%*s' "$inner" '' | tr ' ' '-')+"
  printf '%s\n' "$border"
  index=0
  while [ "$index" -le "$row_count" ]; do
    [ "$index" -ne "$row_count" ] || printf '%s\n' "$border"
    line="$(printf '%*s: %s' "$label_width" "${labels[index]}" "${row_figures[index]}")"
    printf '| %-*s |\n' "$content_width" "$line"
    index=$((index + 1))
  done
  printf '%s\n' "$border"
  _usage_override_marker
  [ "$announce" = note ] || minimum_shown=false
  if [ -n "$flush_command" ] || [ "$total_unpriced" = true ] || [ "$minimum_shown" = true ]; then printf '\n'; fi
  if [ -n "$flush_command" ]; then printf 'Note: %s\n' "$(usage_note_flush_incomplete "$flush_command")"; fi
  if [ "$total_unpriced" = true ]; then printf 'Note: %s\n' "$(usage_note_lower_bound)"; fi
  if [ "$minimum_shown" = true ]; then printf 'Note: %s\n' "$(usage_note_active_minimum)"; fi
  return 0
}

usage_render_reconcile() {
  local view_json="$1" hooks="$2" unflushed="$3" attributed_tokens attributed_usd unattributed_tokens unattributed_usd all_tokens all_usd no_link_tokens
  printf '[usage reconcile]  coverage start: %s\n' "$(_usage_safe "$(jq -r '.coverage // "none"' <<<"$view_json")")"
  if [ "$hooks" = 1 ]; then
    IFS=$'\t' read -r attributed_tokens attributed_usd unattributed_tokens unattributed_usd all_tokens all_usd no_link_tokens < <(jq -r '[.attributed.total, (.attributed.usd // "null"),
        .unattributed.total, (.unattributed.usd // "null"), .all.total, (.all.usd // "null"), .nolink.total] | @tsv' <<<"$view_json")
    printf '  attributed:   tokens %s  est. %s\n' "$(commify "$attributed_tokens")" "$(_usage_money "$attributed_usd")"
    printf '  unattributed: tokens %s  est. %s\n' "$(commify "$unattributed_tokens")" "$(_usage_money "$unattributed_usd")"
    printf '  all segments: tokens %s  est. %s\n' "$(commify "$all_tokens")" "$(_usage_money "$all_usd")"
    printf '  attributed with no initiative link: tokens %s\n' "$(commify "$no_link_tokens")"
  fi
  _usage_markers "$view_json" "$hooks" "$unflushed"
}
