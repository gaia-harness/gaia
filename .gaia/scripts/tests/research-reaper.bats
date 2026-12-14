#!/usr/bin/env bats
#
# `list` of the research reaper (.gaia/scripts/notebook/research-reaper.sh):
# every keep rule, each proven live by a twin that differs only in the rule no
# longer applying; the GitHub-cannot-answer cases; the landed verdict and the
# recommendation; and the Usage Ledger link. `apply` lives
# in research-reaper-apply.bats.
#
# Fixtures are throwaway repositories with a fake HOME and a `gh` stand-in on
# PATH (helpers/research-reaper-fixture.sh); nothing reaches GitHub or the real
# notebook.
#
# Run under bash 5: bash .gaia/scripts/bats5.sh <this file> < /dev/null

bats_require_minimum_version 1.5.0

setup() {
  load helpers/research-reaper-fixture.sh
  reaper_setup
}

# The table fixture is built once and `list` runs over it twice (list is
# read-only, which is what makes sharing safe). The two outputs, the on-disk
# state around them and the gh call log after the first run are saved under
# BATS_FILE_TMPDIR; the table tests assert on those saved artifacts.
setup_file() {
  load helpers/research-reaper-fixture.sh
  SHARED="$BATS_FILE_TMPDIR/table"
  export SHARED
  mkdir -p "$SHARED"
  (
    # The helper roots its scratch at BATS_TEST_TMPDIR, which setup_file lacks.
    export BATS_TEST_TMPDIR="$SHARED/scratch"
    mkdir -p "$BATS_TEST_TMPDIR"
    reaper_setup
    build_table_fixture
    tree_digest >"$SHARED/tree-before"
    catalog_snapshot >"$SHARED/catalog-before"
    local status=0
    bash "$REAPER" list >"$SHARED/output-first" 2>"$SHARED/stderr-first" || status=$?
    printf '%s\n' "$status" >"$SHARED/status-first"
    cp "$GH_STUB_DIR/calls.log" "$SHARED/calls-after-first"
    bash "$REAPER" list >"$SHARED/output-second" 2>"$SHARED/stderr-second" || true
    tree_digest >"$SHARED/tree-after"
    catalog_snapshot >"$SHARED/catalog-after"
  ) || return 1
}

# name|rule: one kept folder (keep-<name>) per row, with a twin (twin-<name>)
# identical except that the rule no longer applies.
KEEP_RULE_TABLE='active|status-active
pending|status-pending
untagged|status-untagged
norow|no-row
young-status|too-young
young-readme|too-young
young-state|too-young
memory-old-prefix|cited-in-memory
memory-new-prefix|cited-in-memory
open-issue|named-by-open-issue-or-pr
open-pull-request|named-by-open-issue-or-pr
snoozed|snoozed'

# seed_table_case <name>: seeds keep-<name> and twin-<name>.
seed_table_case() {
  local name="$1" keep="keep-$1" twin="twin-$1" future past
  future="$(days_from_now_iso 10)"
  past="$(days_from_now_iso -10)"
  case "$name" in
    active) add_research "$keep" active; add_research "$twin" closed ;;
    pending) add_research "$keep" pending; add_research "$twin" closed ;;
    untagged) add_research "$keep" untagged; add_research "$twin" closed ;;
    norow) add_folder "$keep"; add_research "$twin" closed ;;
    young-status)
      add_research "$keep" closed '{}' "$(now_iso)"
      add_research "$twin" closed
      ;;
    young-readme)
      add_research "$keep" closed
      touch "$RESEARCH/$keep/README.md"
      add_research "$twin" closed
      ;;
    young-state)
      add_research "$keep" closed
      printf 'state\n' >"$RESEARCH/$keep/STATE.md"
      add_research "$twin" closed
      printf 'state\n' >"$RESEARCH/$twin/STATE.md"
      age_folder "$twin"
      ;;
    memory-old-prefix)
      add_research "$keep" closed; add_research "$twin" closed
      memory_cites old-prefix.md "read ${OLD_PREFIX}${keep}/README.md first"
      memory_cites old-prefix-near-miss.md "read ${OLD_PREFIX}${twin}-extended/README.md first"
      ;;
    memory-new-prefix)
      add_research "$keep" closed; add_research "$twin" closed
      memory_cites new-prefix.md "notes live in ${NEW_PREFIX}${keep}/README.md"
      memory_cites new-prefix-near-miss.md "notes live in ${NEW_PREFIX}${twin}-extended/README.md"
      ;;
    open-issue)
      add_research "$keep" closed; add_research "$twin" closed
      gh_stub_issue 301 "Follow up on $keep" "details"
      gh_stub_issue 302 "Unrelated" "mentions ${twin}-extended only"
      ;;
    open-pull-request)
      add_research "$keep" closed; add_research "$twin" closed
      gh_stub_issue 303 "A change" "see $keep for the findings" pr
      gh_stub_issue 304 "Another change" "mentions ${twin}-extended only" pr
      ;;
    snoozed)
      add_research "$keep" closed "{\"snoozed_until\":\"$future\"}"
      add_research "$twin" closed "{\"snoozed_until\":\"$past\"}"
      ;;
    *) return 1 ;;
  esac
}

# The table fixture, plus a loose file.
build_table_fixture() {
  local name rule seeded=0
  reaper_fixture
  while IFS='|' read -r name rule; do
    [ -n "$name" ] || continue
    seed_table_case "$name" || return 1
    seeded=$((seeded + 1))
  done <<EOF
$KEEP_RULE_TABLE
EOF
  [ "$seeded" -eq "$(printf '%s\n' "$KEEP_RULE_TABLE" | grep -c .)" ] || return 1
  printf 'loose\n' >"$RESEARCH/loose-notes.txt"
}

@test "list: every folder failing a keep rule is kept with that rule and never eligible" {
  [ "$(cat "$SHARED/status-first")" -eq 0 ]
  local output
  output="$(cat "$SHARED/output-first")"
  local name rule checked=0 expected_rule
  while IFS='|' read -r name rule; do
    [ -n "$name" ] || continue
    expected_rule="$(printf '%s' "$output" | jq -r --arg slug "keep-$name" '[.kept[] | select(.slug == $slug) | .rule] | first // "absent"')"
    if [ "$expected_rule" != "$rule" ]; then
      echo "keep-$name: expected kept rule $rule, got $expected_rule" >&2
      return 1
    fi
    if printf '%s' "$output" | jq -e --arg slug "keep-$name" 'any(.eligible[]; .slug == $slug)' >/dev/null; then
      echo "keep-$name is eligible but a rule applies" >&2
      return 1
    fi
    checked=$((checked + 1))
  done <<EOF
$KEEP_RULE_TABLE
EOF
  [ "$checked" -eq "$(printf '%s\n' "$KEEP_RULE_TABLE" | grep -c .)" ]
  [ "$(printf '%s' "$output" | jq '.kept | length')" -eq "$checked" ]
}

@test "list: a twin that differs only in the rule no longer applying is eligible, so each rule is live" {
  [ "$(cat "$SHARED/status-first")" -eq 0 ]
  local output
  output="$(cat "$SHARED/output-first")"
  local name rule checked=0
  while IFS='|' read -r name rule; do
    [ -n "$name" ] || continue
    if ! printf '%s' "$output" | jq -e --arg slug "twin-$name" 'any(.eligible[]; .slug == $slug)' >/dev/null; then
      echo "twin-$name should be eligible (rule $rule not applying)" >&2
      return 1
    fi
    checked=$((checked + 1))
  done <<EOF
$KEEP_RULE_TABLE
EOF
  # Eligible = every twin, nothing else.
  [ "$(printf '%s' "$output" | jq '.eligible | length')" -eq "$checked" ]
}

@test "list: untagged, row-less and loose files are reported and the citation query is answered" {
  [ "$(cat "$SHARED/status-first")" -eq 0 ]
  local output
  output="$(cat "$SHARED/output-first")"
  [ "$(printf '%s' "$output" | jq -c '.reported.untagged | sort')" = '["keep-untagged"]' ]
  [ "$(printf '%s' "$output" | jq -c '.reported.rowless')" = '["keep-norow"]' ]
  [ "$(printf '%s' "$output" | jq -c '.reported.loose_files')" = '["loose-notes.txt"]' ]
  [ "$(printf '%s' "$output" | jq -r '.citation_query.answered')" = "true" ]
}

@test "list: the retention window follows GAIA_RESEARCH_RETENTION_DAYS and a non-numeric value falls back to the default" {
  reaper_fixture
  add_research aged-two-hundred closed '{}' "$(days_from_now_iso -200)"
  add_research aged-ten closed '{}' "$(days_from_now_iso -10)"
  GAIA_RESEARCH_RETENTION_DAYS=5 run_reaper list
  [ "$(printf '%s' "$output" | jq -c '[.eligible[].slug] | sort')" = '["aged-ten","aged-two-hundred"]' ]
  GAIA_RESEARCH_RETENTION_DAYS=300 run_reaper list
  [ "$(printf '%s' "$output" | jq -c '[.eligible[].slug]')" = '[]' ]
  GAIA_RESEARCH_RETENTION_DAYS=soon run_reaper list
  [ "$(printf '%s' "$output" | jq -c '[.eligible[].slug]')" = '["aged-two-hundred"]' ]
}

# --- GitHub cannot answer -------------------------------------------------

# expect_unanswered <label>: list exits 0, offers nothing, and says the
# citation query went unanswered; the reason is left in $reason.
expect_unanswered() {
  run_reaper list
  [ "$status" -eq 0 ] || { echo "$1: status $status"; return 1; }
  [ "$(printf '%s' "$output" | jq '.eligible | length')" -eq 0 ] || { echo "$1: something is eligible"; return 1; }
  [ "$(printf '%s' "$output" | jq -r '.citation_query.answered')" = "false" ] || { echo "$1: the query reads as answered"; return 1; }
  reason="$(printf '%s' "$output" | jq -r '.citation_query.reason // empty')"
  [ -n "$reason" ] || { echo "$1: no reason given"; return 1; }
}

@test "list: GitHub unable to answer leaves nothing eligible and says why" {
  local reason

  reaper_fixture --no-remote
  add_research otherwise-eligible closed
  expect_unanswered "no GitHub remote" || return 1
  grep -qi 'remote' <<<"$reason" || { echo "no GitHub remote: reason '$reason'"; return 1; }
  [ "$(gh_stub_call_count)" -eq 0 ] || { echo "no GitHub remote: gh was called"; return 1; }

  reaper_fixture
  add_research otherwise-eligible closed

  gh_stub_mode fail
  expect_unanswered "gh failing" || return 1
  [ "$(printf '%s' "$output" | jq -r '[.kept[] | select(.slug == "otherwise-eligible") | .rule] | first')" = "citation-query-unanswered" ] || { echo "gh failing: kept rule"; return 1; }
  [ "$(printf '%s' "$output" | jq -r '.recommended')" = "none" ] || { echo "gh failing: recommended"; return 1; }

  gh_stub_mode nonjson
  expect_unanswered "gh printing something that is not JSON" || return 1

  gh_stub_mode ok
  printf '{"message":"Not Found"}\n' >"$GH_STUB_DIR/issues.json"
  expect_unanswered "gh answering with an object instead of a list" || return 1

  gh_stub_mode unauth
  expect_unanswered "unauthenticated gh" || return 1
  grep -qi 'authenticat' <<<"$reason" || { echo "unauthenticated gh: reason '$reason'"; return 1; }

  gh_stub_mode slow
  GAIA_RESEARCH_GH_TIMEOUT_SECONDS=1 expect_unanswered "gh outlasting the time bound" || return 1
  grep -qi 'timed out' <<<"$reason" || { echo "gh outlasting the time bound: reason '$reason'"; return 1; }
}

@test "list: text from an issue is data, never a command or a reason" {
  reaper_fixture
  add_research otherwise-eligible closed
  gh_stub_issue 9 "\$(touch $SCRATCH/never-created-by-reaper)" "otherwise-eligible\"; touch $SCRATCH/never-created-by-reaper #"
  run_reaper list
  [ ! -e "$SCRATCH/never-created-by-reaper" ]
  [ "$(printf '%s' "$output" | jq -r '[.kept[] | select(.slug == "otherwise-eligible") | .rule] | first')" = "named-by-open-issue-or-pr" ]
}

# --- landed verdict and recommendation -------------------------------------

# expect_verdicts <label> <slug> <verdict>: the last list output gives the slug that verdict.
expect_verdicts() {
  local actual
  actual="$(printf '%s' "$output" | jq -r --arg slug "$2" '.eligible[] | select(.slug == $slug) | .verdict')"
  [ "$actual" = "$3" ] || { echo "$1: '$2' got '$actual', expected '$3'"; return 1; }
}

@test "list: landed verdict and recommendation per evidence shape" {
  reaper_fixture
  add_research via-merged-pr closed
  add_research no-links closed
  add_research via-closed-pr closed
  add_research merged-and-open closed
  add_research pr-missing closed
  add_research via-edge closed
  add_research via-open-edge closed
  gh_stub_pull_request 41 MERGED feat/merged-one
  gh_stub_pull_request 42 CLOSED feat/closed-one
  gh_stub_pull_request 51 MERGED feat/first
  gh_stub_pull_request 52 OPEN feat/second
  gh_stub_pull_request 81 MERGED feat/x
  gh_stub_pull_request 82 OPEN feat/y
  add_branch_edge feat/merged-one via-merged-pr
  add_branch_edge feat/closed-one via-closed-pr
  add_branch_edge feat/first merged-and-open
  add_branch_edge feat/second merged-and-open
  add_branch_edge feat/unlisted pr-missing

  run_reaper list
  [ "$status" -eq 0 ] || { echo "verdicts: status $status"; return 1; }
  expect_verdicts "an edge to a merged pull request" via-merged-pr landed || return 1
  expect_verdicts "no links" no-links "no evidence" || return 1
  expect_verdicts "an edge to a closed pull request" via-closed-pr "not landed" || return 1
  expect_verdicts "one merged and one open pull request" merged-and-open "not landed" || return 1
  expect_verdicts "a pull request the listing does not contain" pr-missing "not landed" || return 1
  expect_verdicts "no edge" via-edge "no evidence" || return 1
  [ "$(printf '%s' "$output" | jq -r '.recommended')" = "snooze" ] || { echo "any doubt did not recommend snooze"; return 1; }

  add_branch_edge feat/x via-edge
  add_branch_edge feat/y via-open-edge
  [ -s "$REPO/.gaia/local/telemetry/links.jsonl" ] || { echo "no edge was recorded"; return 1; }
  run_reaper list
  expect_verdicts "an edge to a merged pull request" via-edge landed || return 1
  expect_verdicts "an edge to an open pull request" via-open-edge "not landed" || return 1

  bash "$REPO/.gaia/scripts/usage.sh" unlink branch:feat/x research:via-edge --main-root "$REPO"
  run_reaper list
  expect_verdicts "an unlinked edge" via-edge "no evidence" || return 1

  reaper_fixture
  add_research via-merged-pr closed
  add_research another-merged closed
  gh_stub_pull_request 41 MERGED feat/merged-one
  gh_stub_pull_request 43 MERGED feat/merged-two
  add_branch_edge feat/merged-one via-merged-pr
  add_branch_edge feat/merged-two another-merged
  run_reaper list
  [ "$(printf '%s' "$output" | jq -r '.recommended')" = "reap" ] || { echo "all landed did not recommend reap"; return 1; }
  [ "$(printf '%s' "$output" | jq -c '[.eligible[].verdict] | unique')" = '["landed"]' ] || { echo "all landed: verdicts '$output'"; return 1; }
}

# --- read-only, usage and readiness ----------------------------------------

@test "list: twice in a row prints byte-identical output and changes nothing on disk" {
  [ "$(cat "$SHARED/status-first")" -eq 0 ]
  cmp "$SHARED/output-first" "$SHARED/output-second"
  cmp "$SHARED/tree-before" "$SHARED/tree-after"
  cmp "$SHARED/catalog-before" "$SHARED/catalog-after"
}

@test "list: with no verb is the same as list" {
  reaper_fixture
  add_research once closed
  run_reaper list
  local explicit="$output"
  run_reaper
  [ "$output" = "$explicit" ]
}

@test "list: a corrupt catalog exits non-zero and prints no eligible list" {
  reaper_fixture
  add_research once closed
  printf '{not json' >"$CATALOG"
  run_reaper list
  [ "$status" -ne 0 ]
  grep -q 'eligible' <<<"$output" && return 1
  true
}
