#!/usr/bin/env bats
#
# The cost box (`usage.sh initiative <ref> --box`) and the plain-language notes
# that replace the old "(partial: ...)" suffixes. Every figure is a literal added
# up by hand from the fixture rows: opus at $2 per million input and $10 per
# million output, with only fresh input and output set.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   .gaia/scripts/bats5.sh .gaia/scripts/tests/usage-box.bats
#
# Expected lines carry literal dollar signs, so they are single-quoted on purpose.
# shellcheck disable=SC2016

bats_require_minimum_version 1.5.0

setup() {
  SCRIPTS="$(cd "$BATS_TEST_DIRNAME/.." && pwd)"
  RATES="$BATS_TEST_DIRNAME/fixtures/usage/resolve/rates-a.json"
  TEMPORARY_DIRECTORY="$(cd "$BATS_TEST_TMPDIR" && pwd -P)"
  MAIN="$TEMPORARY_DIRECTORY/main"
  TELEMETRY_DIRECTORY="$MAIN/.gaia/local/telemetry"
  mkdir -p "$MAIN/.claude" "$TELEMETRY_DIRECTORY" "$TEMPORARY_DIRECTORY/projects"
  git -C "$MAIN" init -q -b main
  git -C "$MAIN" -c user.email=t@example.com -c user.name=T -c commit.gpgsign=false commit -q --allow-empty -m init
  unset CLAUDE_CODE_SESSION_ID GAIA_TALLY_PROJECTS_ROOT GAIA_USAGE_BOX_FLUSH_CAP_SECONDS GAIA_USAGE_MERGE_CAP_SECONDS
}

run_usage() { bash "$SCRIPTS/usage.sh" "$@" --main-root "$MAIN" --rate-table "$RATES" --projects-root "$TEMPORARY_DIRECTORY/projects"; }

# segment <key> <sid> <first_ts> <last_ts> <fresh_input> <output> [model]
segment() {
  printf '{"schema_version":1,"kind":"segment","key":"%s","session_id":"%s","inherit":false,"first_ts":"%s","last_ts":"%s","messages":1,"agent_type":"main","by_model":{"%s":{"fresh_input":%s,"cache_write_5m":0,"cache_write_1h":0,"cache_read":0,"output":%s}}}\n' \
    "$1" "$2" "$3" "$4" "${7:-claude-opus-5-5}" "$5" "$6" >>"$TELEMETRY_DIRECTORY/usage.jsonl"
}
start() {
  printf '{"schema_version":1,"kind":"binding","type":"start","session_id":"%s","ts":"%s","workflow":"%s","source":"transcript"}\n' "$1" "$2" "$3" >>"$TELEMETRY_DIRECTORY/usage.jsonl"
}
close() {
  printf '{"schema_version":1,"kind":"binding","type":"close","session_id":"%s","ts":"%s","ref":"%s","workflow":"%s","source":"record-command"}\n' "$1" "$2" "$3" "$4" >>"$TELEMETRY_DIRECTORY/usage.jsonl"
}
edge() {
  printf '{"schema_version":1,"kind":"edge","child":"%s","parent":"%s","source":"link-command","ts":"2026-10-02T08:00:00Z","session_id":null,"sidechain":false}\n' "$1" "$2" >>"$TELEMETRY_DIRECTORY/links.jsonl"
}

# A root with a gaia-wiki and a gaia-debt run closed under it. Both labels
# are nine characters, so they set the label width over Total and Execute.
#   gaia-wiki  101,000 tokens, $0.21, 09:00 to 09:30 is 30m0s
#   gaia-debt  202,000 tokens, $0.42, 10:00 to 10:40 is 40m0s
# Total 303,000 tokens, $0.63; 09:10 to 10:20 is 1h10m0s.
two_run_rows() {
  start s2 2026-10-02T09:00:00Z gaia-wiki
  segment session:s2 s2 2026-10-02T09:10:00Z 2026-10-02T09:20:00Z 100000 1000
  close s2 2026-10-02T09:30:00Z init:build-x gaia-wiki
  start s3 2026-10-02T10:00:00Z gaia-debt
  segment session:s3 s3 2026-10-02T10:10:00Z 2026-10-02T10:20:00Z 200000 2000
  close s3 2026-10-02T10:40:00Z init:build-x gaia-debt
}

# A run with wide figures: 123,456,000 output tokens is $1234.56, and the
# close is 12h3m9s after the start.
wide_rows() {
  start w1 2026-10-03T08:00:00Z gaia-wiki
  segment session:w1 w1 2026-10-03T08:10:00Z 2026-10-03T08:20:00Z 0 123456000
  close w1 2026-10-03T20:03:09Z init:wide-y gaia-wiki
  start w2 2026-10-04T08:00:00Z gaia-debt
  segment session:w2 w2 2026-10-04T08:10:00Z 2026-10-04T08:20:00Z 0 5000
  close w2 2026-10-04T08:30:09Z init:wide-y gaia-debt
}

# border_columns <box text>: the column of each line's right border, one per
# line of the box. A line that is not a box row prints nothing.
border_columns() {
  awk '/^[|+]/ { print length($0) }' <<<"$1"
}
# straight_border <box text>: succeeds when every box row ends in one column.
straight_border() {
  local columns
  columns="$(border_columns "$1" | sort -u)"
  [ -n "$columns" ] && [ "$(wc -l <<<"$columns" | tr -d ' ')" -eq 1 ]
}
# row_figures <box text> <label>: "<tenths> <cents>" the row shows, tokens in 0.1M and price in cents.
row_figures() {
  awk -v label="$2" '$0 ~ "^\\| *" label ": " { split($0, parts, ": "); text = parts[2]
      sub(/M tokens.*/, "", text); tokens = text; gsub(/\./, "", tokens)
      price = parts[2]; sub(/^[^$]*\$/, "", price); sub(/,.*/, "", price); gsub(/\./, "", price)
      print tokens + 0, price + 0 }' <<<"$1"
}

@test "the box names the root without its key prefix and labels each run row with its workflow" {
  two_run_rows
  run run_usage initiative init:build-x --box
  [ "$status" -eq 0 ]
  [ "${lines[0]}" = 'build-x Cost' ]
  [ "$(sed -n 2p <<<"$output")" = '' ]
  grep -qF 'init:' <<<"$output" && return 1
  grep -qE '^\| gaia-wiki: 0\.1M tokens, +\$0\.21, +30m0s +\|$' <<<"$output" || { printf '%s\n' "$output" >&2; return 1; }
  grep -qE '^\| gaia-debt: 0\.2M tokens, +\$0\.42, +40m0s +\|$' <<<"$output"
  grep -qE '^\|     Total: 0\.3M tokens, +\$0\.63, +1h10m0s +\|$' <<<"$output"
  grep -q 'Planner yields' <<<"$output" && return 1
  grep -q 'partial' <<<"$output" && return 1
  true
}

@test "the box layout is plain ASCII, straight-bordered and label-aligned" {
  local short wide full
  two_run_rows
  wide_rows
  short="$(run_usage initiative init:build-x --box)"
  wide="$(run_usage initiative init:wide-y --box)"
  # case: right border is one column for short and for wide figures
  straight_border "$short" || { echo "case border short" >&2; printf '%s\n' "$short" >&2; return 1; }
  straight_border "$wide" || { echo "case border wide" >&2; printf '%s\n' "$wide" >&2; return 1; }
  grep -qE '^\| gaia-wiki: 123\.5M tokens, +\$1234\.56, +12h3m9s +\|$' <<<"$wide" || { echo "case wide figures" >&2; printf '%s\n' "$wide" >&2; return 1; }
  [ "$(border_columns "$short" | sort -u)" != "$(border_columns "$wide" | sort -u)" ] || { echo "case border columns: the short and wide boxes must differ" >&2; return 1; }
  # case: without an Execute row the labels align at the width of the longest workflow label
  [ "$(colon_columns "$short")" = 12 ] || { echo "case no-execute colon" >&2; printf '%s\n' "$short" >&2; return 1; }
  grep -qE '^\| gaia-wiki: ' <<<"$short" || { echo "case no-execute gaia-wiki label" >&2; return 1; }
  grep -qE '^\| gaia-debt: ' <<<"$short" || { echo "case no-execute gaia-debt label" >&2; return 1; }
  grep -qE '^\|     Total: ' <<<"$short" || { echo "case no-execute Total label" >&2; return 1; }
  one_space_margins "$short" || { echo "case no-execute margins" >&2; return 1; }
  # case: an Execute row aligns with the workflow labels
  segment branch:feat/build-x s4 2026-10-02T11:00:00Z 2026-10-02T11:45:00Z 1000000 10000
  edge branch:feat/build-x init:build-x
  edge pr:88 branch:feat/build-x
  full="$(run_usage initiative init:build-x --box)"
  [ "$(colon_columns "$full")" = 12 ] || { echo "case execute colon" >&2; printf '%s\n' "$full" >&2; return 1; }
  grep -qE '^\| gaia-wiki: ' <<<"$full" || { echo "case execute gaia-wiki label" >&2; return 1; }
  grep -qE '^\| gaia-debt: ' <<<"$full" || { echo "case execute gaia-debt label" >&2; return 1; }
  grep -qE '^\|   Execute: ' <<<"$full" || { echo "case execute Execute label" >&2; return 1; }
  grep -qE '^\|     Total: ' <<<"$full" || { echo "case execute Total label" >&2; return 1; }
  one_space_margins "$full" || { echo "case execute margins" >&2; return 1; }
  # case: plain ASCII, so the width in bytes is the width on screen
  LC_ALL=C grep -q '[^ -~]' <<<"$full" && { echo "case non-ASCII" >&2; return 1; }
  straight_border "$full" || { echo "case border execute" >&2; return 1; }
  true
}

@test "each figure is right-aligned to the widest value in its column, the Total included" {
  local box
  wide_rows
  box="$(run_usage initiative init:wide-y --box)"
  [ "$box" = 'wide-y Cost

+----------------------------------------------+
| gaia-wiki: 123.5M tokens, $1234.56,  12h3m9s |
| gaia-debt:   0.0M tokens,    $0.05,    30m9s |
+----------------------------------------------+
|     Total: 123.5M tokens, $1234.61, 24h10m0s |
+----------------------------------------------+' ] || { printf '%s\n' "$box" >&2; return 1; }
}

@test "the rows add up to the Total row" {
  local box wiki debt execute total
  two_run_rows
  box="$(run_usage initiative init:build-x --box)"
  wiki="$(row_figures "$box" gaia-wiki)"
  debt="$(row_figures "$box" gaia-debt)"
  total="$(row_figures "$box" Total)"
  [ "$wiki" = '1 21' ] || { echo "case two runs: gaia-wiki $wiki" >&2; return 1; }
  [ "$debt" = '2 42' ] || { echo "case two runs: gaia-debt $debt" >&2; return 1; }
  [ "$total" = "$(( ${wiki% *} + ${debt% *} )) $(( ${wiki#* } + ${debt#* } ))" ] || { echo "case two runs: Total $total" >&2; return 1; }
  wide_rows
  box="$(run_usage initiative init:wide-y --box)"
  wiki="$(row_figures "$box" gaia-wiki)"
  debt="$(row_figures "$box" gaia-debt)"
  total="$(row_figures "$box" Total)"
  [ "$total" = "$(( ${wiki% *} + ${debt% *} )) $(( ${wiki#* } + ${debt#* } ))" ] || { echo "case wide: Total $total" >&2; return 1; }
  segment branch:feat/build-x s4 2026-10-02T11:00:00Z 2026-10-02T11:45:00Z 1000000 10000
  edge branch:feat/build-x init:build-x
  edge pr:88 branch:feat/build-x
  box="$(run_usage initiative init:build-x --box)"
  straight_border "$box" || { echo "case execute: border" >&2; return 1; }
  grep -qE '^\|   Execute: 1\.0M tokens, +\$2\.10, +45m0s +\|$' <<<"$box" || { echo "case execute: row" >&2; printf '%s\n' "$box" >&2; return 1; }
  grep -qF 'pr:' <<<"$box" && { echo "case execute: pr key leaked" >&2; return 1; }
  wiki="$(row_figures "$box" gaia-wiki)" debt="$(row_figures "$box" gaia-debt)" execute="$(row_figures "$box" Execute)" total="$(row_figures "$box" Total)"
  [ "$total" = "$(( ${wiki% *} + ${debt% *} + ${execute% *} )) $(( ${wiki#* } + ${debt#* } + ${execute#* } ))" ] || { echo "case execute: sum" >&2; return 1; }
  [ "$total" = '13 273' ] || { echo "case execute: Total $total" >&2; return 1; }
  grep -qE '^\| +Total: 1\.3M tokens, +\$2\.73, +2h35m0s +\|$' <<<"$box"
}

@test "an unpriced model reads as a minimum with a plain Note" {
  local box
  two_run_rows
  segment session:s3 s3 2026-10-02T10:12:00Z 2026-10-02T10:13:00Z 10 0 claude-zeta-1
  box="$(run_usage initiative init:build-x --box)"
  grep -qE '^\| gaia-debt: 0\.2M tokens, +at least \$0\.42, +40m0s +\|$' <<<"$box" || { echo "case box: gaia-debt row" >&2; printf '%s\n' "$box" >&2; return 1; }
  grep -qE '^\| gaia-wiki: 0\.1M tokens, +\$0\.21, +30m0s +\|$' <<<"$box" || { echo "case box: gaia-wiki row" >&2; return 1; }
  grep -qE '^\|     Total: 0\.3M tokens, +at least \$0\.63, +' <<<"$box" || { echo "case box: Total row" >&2; return 1; }
  grep -qxF 'Note: Includes a model GAIA has no price for, so the cost is a minimum.' <<<"$box" || { echo "case box: Note" >&2; return 1; }
  straight_border "$(grep -E '^[|+]' <<<"$box")" || { echo "case box: border" >&2; return 1; }
  run run_usage initiative init:build-x --line
  [ "$status" -eq 0 ] || { echo "case line: status" >&2; return 1; }
  [ "${#lines[@]}" -eq 2 ] || { echo "case line: two lines" >&2; return 1; }
  [[ "${lines[0]}" == Cost:* ]] || { echo "case line: Cost line" >&2; return 1; }
  [[ "${lines[0]}" == *'(partial'* ]] && { echo "case line: partial suffix" >&2; return 1; }
  [ "${lines[1]}" = 'Note: Includes a model GAIA has no price for, so the cost is a minimum.' ]
}

@test "with no readable rate table every price reads cost unavailable and no figure is invented" {
  local box
  two_run_rows
  box="$(bash "$SCRIPTS/usage.sh" initiative init:build-x --box --main-root "$MAIN" --rate-table "$TEMPORARY_DIRECTORY/missing.json" --projects-root "$TEMPORARY_DIRECTORY/projects")"
  if grep -qF 'cost unavailable' <<<"$box"; then
    grep -qF '$' <<<"$box" && return 1
  else
    # A distributed table still prices: the box then shows real prices, never a guess.
    grep -qE '\$[0-9]+\.[0-9]{2}' <<<"$box"
  fi
  true
}

@test "one line item prints a plain Cost line and two print a box" {
  local output_text box
  start p1 2026-10-05T09:00:00Z gaia-debt
  segment session:p1 p1 2026-10-05T09:10:00Z 2026-10-05T09:20:00Z 100000 1000
  close p1 2026-10-05T09:30:00Z command:gaia-debt-20261005T093000Z-d4e5 gaia-debt
  output_text="$(run_usage initiative command:gaia-debt-20261005T093000Z-d4e5 --box)"
  [ "$output_text" = 'Cost: 0.1M tokens, $0.21, 30m0s' ] || { echo "case one item: line" >&2; return 1; }
  grep -q '[|+]' <<<"$output_text" && { echo "case one item: border characters" >&2; return 1; }
  [ "$(wc -l <<<"$output_text" | tr -d ' ')" -eq 1 ] || { echo "case one item: line count" >&2; return 1; }
  two_run_rows
  box="$(run_usage initiative init:build-x --box)"
  [ "$(grep -c '^+-*+$' <<<"$box")" -eq 3 ] || { echo "case two items: borders" >&2; return 1; }
  grep -q '^Cost:' <<<"$box" && { echo "case two items: plain Cost line" >&2; return 1; }
  true
}

@test "a command run after execution prints a box with its workflow, Execute and Total" {
  local box
  start p1 2026-10-05T09:00:00Z gaia-debt
  segment session:p1 p1 2026-10-05T09:10:00Z 2026-10-05T09:20:00Z 100000 1000
  close p1 2026-10-05T09:30:00Z command:gaia-debt-20261005T093000Z-d4e5 gaia-debt
  segment branch:feat/x s9 2026-10-05T11:00:00Z 2026-10-05T11:10:00Z 1000000 0
  edge branch:feat/x command:gaia-debt-20261005T093000Z-d4e5
  box="$(run_usage initiative command:gaia-debt-20261005T093000Z-d4e5 --box)"
  [ "$(head -n 1 <<<"$box")" = 'gaia-debt-20261005T093000Z-d4e5 Cost' ]
  grep -qE '^\| gaia-debt: 0\.1M tokens, +\$0\.21, +30m0s +\|$' <<<"$box" || { printf '%s\n' "$box" >&2; return 1; }
  grep -qE '^\|   Execute: 1\.0M tokens, +\$2\.00, +10m0s +\|$' <<<"$box"
  grep -qE '^\|     Total: 1\.1M tokens, +\$2\.21, +' <<<"$box"
  straight_border "$box"
}

# colon_columns <box text>: the column of the colon on every labelled row, one value per distinct column.
colon_columns() { awk '/^\| +[A-Za-z-]+: / { print index($0, ":") }' <<<"$1" | sort -u; }
# one_space_margins <box text>: every row opens with the border and a space, and the longest row has
# exactly one space before the closing border, so no padding beyond the margin is added.
one_space_margins() {
  local rows
  rows="$(grep -E '^\|' <<<"$1")"
  [ "$(grep -cvE '^\| ' <<<"$rows")" = 0 ] || return 1
  [ "$(grep -cE '[^ ] \|$' <<<"$rows")" -ge 1 ]
}

@test "a run with no recorded usage says so in one line instead of drawing an empty box" {
  run run_usage initiative init:build-x --box
  [ "$status" -eq 0 ]
  [ "$output" = $'build-x Cost\n\nNo usage has been recorded for this yet.' ]
}

@test "--box --json exposes the raw rows and total; --box with --line is refused" {
  local figures
  two_run_rows
  figures="$(run_usage initiative init:build-x --box --json)"
  [ "$(jq -r '[.rows[].label] | join(",")' <<<"$figures")" = 'gaia-wiki,gaia-debt' ]
  [ "$(jq -r '[.rows[].tokens] | add' <<<"$figures")" = "$(jq -r '.total.tokens' <<<"$figures")" ]
  [ "$(jq -r '.total.tokens' <<<"$figures")" = 303000 ]
  run --separate-stderr run_usage initiative init:build-x --box --line
  [ -z "$output" ]
  [ "$stderr" = 'usage initiative: --box and --line are exclusive' ]
}

# bats test_tags=whole-tree
@test "the box waits for a running flusher, joins only a full-finish flusher, and notes a timeout" {
  local scratch="$TEMPORARY_DIRECTORY/scripts" file box
  mkdir -p "$scratch/notebook"
  for file in "$SCRIPTS"/usage*.sh "$SCRIPTS"/token-*.sh "$SCRIPTS"/token-rates.json "$SCRIPTS"/branch-name-lib.sh \
    "$SCRIPTS"/main-root-lib.sh "$SCRIPTS"/session-id-lib.sh "$SCRIPTS"/effort-lib.sh; do
    [ -f "$file" ] && cp "$file" "$scratch/"
  done
  cp "$SCRIPTS/with-ledger-lock.sh" "$scratch/"
  cp "$SCRIPTS/exclusive-lock-lib.sh" "$scratch/"
  cp "$SCRIPTS"/notebook/*.sh "$scratch/notebook/"
  printf '#!/usr/bin/env bash\nsleep 3\n' >"$scratch/usage-flush.sh"
  two_run_rows
  box="$(CLAUDE_CODE_SESSION_ID=box-sess GAIA_USAGE_BOX_FLUSH_CAP_SECONDS=1 bash "$scratch/usage.sh" initiative init:build-x --box \
    --main-root "$MAIN" --rate-table "$RATES" --projects-root "$TEMPORARY_DIRECTORY/projects")"
  grep -qxF 'Note: Some usage was still being saved, so these figures may be low. For the final numbers run: bash .gaia/scripts/usage.sh initiative init:build-x --box' <<<"$box" ||
    { echo "case outlasts the cap: note" >&2; printf '%s\n' "$box" >&2; return 1; }
  grep -qE '^\| +Total: ' <<<"$box" || { echo "case outlasts the cap: Total" >&2; return 1; }
  # Without a session there is nothing to wait for, so no note.
  box="$(bash "$scratch/usage.sh" initiative init:build-x --box --main-root "$MAIN" --rate-table "$RATES" --projects-root "$TEMPORARY_DIRECTORY/projects")"
  grep -qF 'Some usage was still being saved' <<<"$box" && { echo "case no session: note" >&2; return 1; }
  # A Stop-hook flusher holds back sidecars, so it is not joined: the box starts its own.
  : >"$TELEMETRY_DIRECTORY/usage.jsonl"
  box_join_scenario box-stop-sess --transcript x --finished-main
  [ -f "$scratch/own-started" ] || { echo "case Stop-hook flusher: own flusher not started" >&2; return 1; }
  # A flusher with --finished-main --all-sidecars-finished is joined: the box starts none.
  : >"$TELEMETRY_DIRECTORY/usage.jsonl"
  rm -f "$scratch/own-started"
  box_join_scenario box-join-sess --finished-main --all-sidecars-finished --main-root x
  [ -f "$scratch/own-started" ] && { echo "case full-finish flusher: own flusher started" >&2; return 1; }
  grep -qF 'Some usage was still being saved' <<<"$box" || { echo "case full-finish flusher: note" >&2; return 1; }
  true
}

# box_join_scenario <session id> <flag>...: runs the box while a sleeping
# process whose command line is a flusher for <session id> with <flag>... is
# live. The box's own flusher is a stub that leaves $scratch/own-started.
box_join_scenario() {
  local session_id="$1" file other_pid
  shift
  scratch="$TEMPORARY_DIRECTORY/scripts"
  mkdir -p "$scratch/notebook" "$TEMPORARY_DIRECTORY/other"
  # gaia-lint-ignore whole-tree-mark-guard: the only tests that reach this helper
  # carry the per-test whole-tree mark, because they copy the scripts directory.
  for file in "$SCRIPTS"/usage*.sh "$SCRIPTS"/token-*.sh "$SCRIPTS"/token-rates.json "$SCRIPTS"/branch-name-lib.sh \
    "$SCRIPTS"/main-root-lib.sh "$SCRIPTS"/session-id-lib.sh "$SCRIPTS"/effort-lib.sh; do
    [ -f "$file" ] && cp "$file" "$scratch/"
  done
  cp "$SCRIPTS/with-ledger-lock.sh" "$scratch/"
  cp "$SCRIPTS/exclusive-lock-lib.sh" "$scratch/"
  cp "$SCRIPTS"/notebook/*.sh "$scratch/notebook/"
  printf '#!/usr/bin/env bash\n: >"%s/own-started"\n' "$scratch" >"$scratch/usage-flush.sh"
  printf '#!/usr/bin/env bash\nsleep 30\n' >"$TEMPORARY_DIRECTORY/other/usage-flush.sh"
  two_run_rows
  bash "$TEMPORARY_DIRECTORY/other/usage-flush.sh" --session "$session_id" "$@" </dev/null >/dev/null 2>&1 3>&- &
  other_pid=$!
  box="$(CLAUDE_CODE_SESSION_ID="$session_id" GAIA_USAGE_BOX_FLUSH_CAP_SECONDS=1 bash "$scratch/usage.sh" initiative init:build-x --box \
    --main-root "$MAIN" --rate-table "$RATES" --projects-root "$TEMPORARY_DIRECTORY/projects")"
  kill "$other_pid" 2>/dev/null || true
}
