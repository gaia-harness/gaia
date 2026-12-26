# shellcheck shell=bash
# GAIA shared dollar-pricing lib (single-sourced).
# Sourced by usage.sh, which every readout and the record command run through,
# by usage-flush.sh, and by the audit's call pricing.
# Defines the rate_windows / priced_row jq definitions and the rate-table
# helpers. It sources no other file and has no side effect at source time.
#
# gaia_rates_load reads the distributed token-rates.json (beside this file) and
# overlays the optional <main>/.gaia/local/telemetry/token-rates.override.json
# row by row: each override .models[<id>] replaces that model's distributed
# row. It opens no network connection and writes nothing, so a price change
# reaches a project through a release or through its own override file.
#
# A rate entry with `prompt_tokens_through` prices only calls whose prompt is
# that long or shorter. A sum of calls cannot show which of them were longer,
# so gaia_rates_prompt_limits gives the usage flusher the limits, and the
# flusher stores the longer calls' share under `over_prompt_tokens`.

# No apostrophe or backtick inside the heredoc: bash 3.2 reads one there as an
# open quote and the file fails to parse.
# shellcheck disable=SC2034 # consumed by sourcing scripts
GAIA_PRICING_JQ_DEFS="$(cat <<'JQDEFS'
    def rate_windows($model; $date):
      ($rates.models[$model] // [])
      | map(select(.effective_through == null or ($date != "" and $date <= .effective_through)));

    # Adding 0 makes 1e5 and 100000 the same key.
    def prompt_limit_key: . + 0 | tostring;

    def bucket_dollars($buckets; $window):
      ( ($buckets.fresh_input // 0) * $window.input
      + ($buckets.cache_write_5m // 0) * $window.input * $rates.cache_multipliers.write_5m
      + ($buckets.cache_write_1h // 0) * $window.input * $rates.cache_multipliers.write_1h
      + ($buckets.cache_read // 0) * $window.input * ($window.cache_read_multiplier // $rates.cache_multipliers.read)
      + ($buckets.output // 0) * $window.output
      ) / 1000000;

    # The dollars of $buckets, or null when no window covers a part of them.
    # $over is over_prompt_tokens from the record: per limit, the share of the
    # buckets from calls with a longer prompt. A record without that share is
    # priced whole at the first window. A limit that is not a number, such as a
    # quoted one in an override, leaves the model unpriced.
    def tiered_dollars($buckets; $over; $windows):
      $windows[0] as $window
      | if $window == null
           or ($window.prompt_tokens_through | type | . != "null" and . != "number") then null
        else
          $window.prompt_tokens_through as $limit
          | (if $limit == null then null else $over[$limit | prompt_limit_key] end) as $longer
          | if $longer == null then bucket_dollars($buckets; $window)
            else
              tiered_dollars($longer; $over;
                [$windows[1:][] | select(.prompt_tokens_through == null or .prompt_tokens_through > $limit)]) as $longer_dollars
              | if $longer_dollars == null then null
                else bucket_dollars($buckets; $window) - bucket_dollars($longer; $window) + $longer_dollars
                end
            end
        end;

    # True when the buckets hold more prompt tokens than the first window
    # covers and no stored share says whether one call did.
    def is_prompt_split_unknown($buckets; $window):
      $window.prompt_tokens_through != null and $buckets.over_prompt_tokens == null
      and (($buckets.fresh_input // 0) + ($buckets.cache_write_5m // 0) + ($buckets.cache_write_1h // 0)
           + ($buckets.cache_read // 0)) > $window.prompt_tokens_through;

    # Prices one winning row. A null/empty ts short-circuits BEFORE window
    # selection: the whole row contributes zero and is flagged missing_anchor,
    # never falling through to the sticker window. split_unknown names the
    # models priced at the short-prompt rate although a call may have been longer.
    def priced_row($row):
      ($row.ts // "")[0:10] as $date
      | ($row.by_model // {} | to_entries | map(select(.key | test("^claude-")))) as $entries
      | if $date == "" then
          { dollars: 0, missing_anchor: true, unpriced: [], split_unknown: [] }
        else
          ( $entries | map(
              . as $model_entry
              | rate_windows($model_entry.key; $date) as $windows
              | { model: $model_entry.key,
                  dollars: tiered_dollars($model_entry.value; $model_entry.value.over_prompt_tokens; $windows),
                  split_unknown: is_prompt_split_unknown($model_entry.value; $windows[0]) }
            )
          ) as $priced
          | {
              dollars: ( $priced | map(.dollars // 0) | add // 0 ),
              missing_anchor: false,
              unpriced: ( $priced | map(select(.dollars == null) | .model) ),
              split_unknown: ( $priced | map(select(.split_unknown) | .model) )
            }
        end;
JQDEFS
)"

gaia_load_rate_table() {
  local path="${1:-}"
  local contents
  contents="$(cat "$path" 2>/dev/null)"
  if [[ -n "$contents" ]] && jq -e 'type=="object" and has("models")' >/dev/null 2>&1 <<<"$contents"; then
    printf '%s' "$contents"
    return 0
  fi
  return 1
}

# gaia_rates_override_status <main_root>: prints `none` (no override file),
# `applied` (valid JSON whose .models is an object) or `unparseable`.
gaia_rates_override_status() {
  local override_file="${1:-}/.gaia/local/telemetry/token-rates.override.json"
  if [[ -z "${1:-}" || ! -f "$override_file" ]]; then
    printf 'none'
  elif jq -e 'type=="object" and (.models|type)=="object"' "$override_file" >/dev/null 2>&1; then
    printf 'applied'
  else
    printf 'unparseable'
  fi
}

# gaia_rates_load <main_root> [<table_path>]: sets GAIA_RATES_JSON to the
# distributed table with the override overlaid, or null when the distributed
# table is unreadable, and GAIA_RATES_OVERRIDE_STATUS to none|applied|unparseable.
# Always returns 0. Call it in the caller's shell, not in $(...), which would
# discard the variables.
# shellcheck disable=SC2034 # both variables are read by the caller
gaia_rates_load() {
  local main_root="${1:-}" table_path="${2:-}" distributed merged
  GAIA_RATES_JSON=null
  GAIA_RATES_OVERRIDE_STATUS=none
  if [[ -z "$table_path" ]]; then
    table_path="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/token-rates.json"
  fi
  distributed="$(gaia_load_rate_table "$table_path")" || return 0
  GAIA_RATES_JSON="$distributed"
  GAIA_RATES_OVERRIDE_STATUS="$(gaia_rates_override_status "$main_root")"
  [[ "$GAIA_RATES_OVERRIDE_STATUS" == applied ]] || return 0
  if merged="$(jq -c --slurpfile override "$main_root/.gaia/local/telemetry/token-rates.override.json" \
    '.models = (.models + $override[0].models)' <<<"$distributed" 2>/dev/null)" && [[ -n "$merged" ]]; then
    GAIA_RATES_JSON="$merged"
  else
    GAIA_RATES_OVERRIDE_STATUS=unparseable
  fi
  return 0
}

# gaia_rates_prompt_limits <main_root>: prints {"<model>": [<limit>, ...]}, every
# `prompt_tokens_through` in the distributed table and in the override. Both
# count, so a project that later deletes its override can still price the
# records written while it was in force. Non-zero when the distributed table is
# not readable.
gaia_rates_prompt_limits() {
  local tables
  tables=("$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/token-rates.json")
  if [[ "$(gaia_rates_override_status "${1:-}")" == applied ]]; then
    tables+=("$1/.gaia/local/telemetry/token-rates.override.json")
  fi
  jq -sc '[.[] | .models | to_entries[] | .key as $model
      | .value | arrays | .[] | objects | .prompt_tokens_through | numbers | {model: $model, limit: (. + 0)}]
    | group_by(.model) | map({key: .[0].model, value: (map(.limit) | unique)}) | from_entries' "${tables[@]}"
}
