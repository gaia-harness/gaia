#!/usr/bin/env bats
#
# A model whose price rises with the prompt: usage-flush.sh stores the share of
# the calls whose own prompt was longer, and usage.sh prices it at the higher
# rate. Drives both scripts over the shipped rate table, and through them
# usage-parse-lib.sh (the split), token-pricing-lib.sh (the price) and
# token-rates.json (the rates).
#
# Rates per million tokens: claude-haiku-5-5 0.10 / 0.50 through 100,000 prompt
# tokens and 0.50 / 2.50 above, claude-opus-5-5 4 / 20. Every expected dollar
# figure is worked out by hand from those and the calls beside it. A test that
# writes a local override replaces these rates for the model it names.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   .gaia/scripts/bats5.sh .gaia/scripts/tests/usage-prompt-limit.bats

bats_require_minimum_version 1.5.0

setup() {
  SCRIPTS="$(cd "$BATS_TEST_DIRNAME/.." && pwd)"
  # shellcheck source=.gaia/scripts/tests/helpers/usage-transcript.sh
  . "$BATS_TEST_DIRNAME/helpers/usage-transcript.sh"
  TEMPORARY_DIRECTORY="$(cd "$BATS_TEST_TMPDIR" && pwd -P)"
  ROOT="$TEMPORARY_DIRECTORY/repo"
  TELEMETRY_DIRECTORY="$ROOT/.gaia/local/telemetry"
  PROJECTS_DIRECTORY="$TEMPORARY_DIRECTORY/projects"
  mkdir -p "$ROOT" "$TELEMETRY_DIRECTORY"
  git -C "$ROOT" init -q -b main
  git -C "$ROOT" -c user.email=t@example.com -c user.name=T -c commit.gpgsign=false \
    commit -q --allow-empty -m init
  TRANSCRIPTS="$PROJECTS_DIRECTORY/$(printf '%s' "$ROOT" | LC_ALL=C sed 's/[^A-Za-z0-9]/-/g')"
  mkdir -p "$TRANSCRIPTS"
  export UT_CWD="$ROOT"
  unset GAIA_USAGE_TEST_BARRIER GAIA_USAGE_DEBUG_HOLD GAIA_TALLY_PROJECTS_ROOT CLAUDE_CODE_SESSION_ID
  CALL_COUNT=0
}

# start_case <name>: the calls that follow belong to branch fix/<name>.
start_case() {
  UT_SESSION="s-$1" UT_BRANCH="fix/$1"
  TRANSCRIPT="$TRANSCRIPTS/s-$1.jsonl"
}

# call <model> <fresh input> <output> [cache write 5m, write 1h, read]
call() {
  CALL_COUNT=$((CALL_COUNT + 1))
  ut_assistant "$TRANSCRIPT" "$(printf '2026-12-20T10:%02d:00Z' "$CALL_COUNT")" "m$CALL_COUNT" \
    --model "$1" --tokens "$2" "$3" --cache "${4:-0}" "${5:-0}" "${6:-0}"
}

flush_case() {
  bash "$SCRIPTS/usage-flush.sh" --session "$UT_SESSION" --finished-main \
    --projects-root "$PROJECTS_DIRECTORY" --main-root "$ROOT"
}

# assert_dollars <expected>: what usage.sh prices the case's branch at.
assert_dollars() {
  local figures
  figures="$(bash "$SCRIPTS/usage.sh" initiative "branch:$UT_BRANCH" --line --json \
    --main-root "$ROOT" --projects-root "$PROJECTS_DIRECTORY")"
  jq -e --argjson expected "$1" '(.dollars - $expected) | fabs < 0.0000001' <<<"$figures" >/dev/null ||
    { echo "case $UT_BRANCH: want $1, got $figures" >&2; return 1; }
}

@test "only a call whose own prompt is over 100,000 tokens takes the higher Haiku 5.5 rate: at the limit, over it, two that pass it together, a short and a long one, cache tokens counted, beside another model" {
  start_case at-limit
  call claude-haiku-5-5 100000 1000
  flush_case
  assert_dollars 0.0105 || return 1

  start_case over-limit
  call claude-haiku-5-5 100001 1000
  flush_case
  assert_dollars 0.0525005 || return 1

  start_case over-only-together
  call claude-haiku-5-5 60000 1000
  call claude-haiku-5-5 60000 1000
  flush_case
  assert_dollars 0.013 || return 1

  start_case short-and-long
  call claude-haiku-5-5 50000 1000
  call claude-haiku-5-5 200000 1000
  flush_case
  assert_dollars 0.108 || return 1

  start_case over-with-cache
  call claude-haiku-5-5 1 1000 40000 30000 40000
  flush_case
  assert_dollars 0.0595005 || return 1

  start_case mixed-models
  call claude-haiku-5-5 200000 1000
  call claude-opus-5-5 200000 1000
  flush_case
  assert_dollars 0.9225 || return 1
}

@test "a record written without the split keeps the short-prompt price" {
  start_case older-record
  printf '%s\n' '{"schema_version":1,"kind":"segment","key":"branch:fix/older-record","session_id":"s-older-record","inherit":false,"first_ts":"2026-12-20T10:00:00Z","last_ts":"2026-12-20T10:05:00Z","messages":2,"by_model":{"claude-haiku-5-5":{"fresh_input":300000,"cache_write_5m":0,"cache_write_1h":0,"cache_read":0,"output":1000}}}' \
    >"$TELEMETRY_DIRECTORY/usage.jsonl"
  assert_dollars 0.0305
}

@test "the split is stored inside the totals an older reader sums, and only for a model with a limit" {
  start_case shape
  call claude-haiku-5-5 50000 1
  call claude-haiku-5-5 200000 2
  call claude-opus-5-5 200000 3
  flush_case
  run jq -c 'select(.kind == "segment") | .by_model' "$TELEMETRY_DIRECTORY/usage.jsonl"
  [ "$output" = '{"claude-haiku-5-5":{"fresh_input":250000,"cache_write_5m":0,"cache_write_1h":0,"cache_read":0,"output":3,"over_prompt_tokens":{"100000":{"fresh_input":200000,"cache_write_5m":0,"cache_write_1h":0,"cache_read":0,"output":2}}},"claude-opus-5-5":{"fresh_input":200000,"cache_write_5m":0,"cache_write_1h":0,"cache_read":0,"output":3}}' ] ||
    { echo "$output" >&2; return 1; }
}

@test "a quoted limit in the local override leaves that model unpriced and still prices the others" {
  printf '%s' '{"models":{"claude-haiku-5-5":[{"input":0.1,"output":0.5,"prompt_tokens_through":"100000"},{"input":0.5,"output":2.5}]}}' \
    >"$TELEMETRY_DIRECTORY/token-rates.override.json"
  start_case quoted-limit
  call claude-haiku-5-5 1000 0
  call claude-opus-5-5 200000 1000
  flush_case
  assert_dollars 0.82
}

@test "a limit in the local override splits and prices that model too" {
  printf '%s' '{"models":{"claude-opus-5-5":[{"input":1,"output":1,"prompt_tokens_through":1000},{"input":10,"output":10}]}}' \
    >"$TELEMETRY_DIRECTORY/token-rates.override.json"
  start_case override
  call claude-opus-5-5 1000 0
  call claude-opus-5-5 2000 0
  flush_case
  assert_dollars 0.021
}

@test "a call over two limits of one model is read in a single pass, at the price of the override" {
  printf '%s' '{"models":{"claude-haiku-5-5":[{"input":1,"output":1,"prompt_tokens_through":200000},{"input":10,"output":10}]}}' \
    >"$TELEMETRY_DIRECTORY/token-rates.override.json"
  export GAIA_USAGE_MEMO_TRACE_FILE="$TEMPORARY_DIRECTORY/memo-trace"
  start_case two-limits
  call claude-haiku-5-5 1000 0
  call claude-haiku-5-5 250000 0
  flush_case
  run jq -c 'select(.kind == "segment") | .by_model["claude-haiku-5-5"].over_prompt_tokens | keys' "$TELEMETRY_DIRECTORY/usage.jsonl"
  [ "$output" = '["100000","200000"]' ] || { echo "$output" >&2; return 1; }
  assert_dollars 2.501 || return 1
  # The readout took the memo path, and its coverage check found nothing to
  # correct in the scan.
  grep -q '^path=' "$GAIA_USAGE_MEMO_TRACE_FILE" || { cat "$GAIA_USAGE_MEMO_TRACE_FILE" >&2; return 1; }
  ! grep '^rerun=' "$GAIA_USAGE_MEMO_TRACE_FILE" >&2 || return 1
}
