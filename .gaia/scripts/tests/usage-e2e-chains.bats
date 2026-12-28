#!/usr/bin/env bats
#
# End-to-end chains for the usage ledger: coverage and markers on every
# readout, and flush-then-resolve chains driven from transcript lines through
# the real flusher, one flush per turn. Hook and concurrency cases live in
# usage-e2e.bats; both source fixtures/usage/e2e/helpers.sh.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   .gaia/scripts/bats5.sh .gaia/scripts/tests/usage-e2e-chains.bats
#
# Golden literals are added up by hand from the write_assistant_message arguments: a message with
# factor k and output o is worth 1111k + o tokens (see helpers.sh).

bats_require_minimum_version 1.5.0

setup() {
  # shellcheck source=fixtures/usage/e2e/helpers.sh
  . "$BATS_TEST_DIRNAME/fixtures/usage/e2e/helpers.sh"
  build_repo
}

# close_row <sid> <ts> <ref> <workflow>: one close binding row, appended to
# usage.jsonl as `usage.sh record` writes it.
close_row() {
  mkdir -p "$TELEMETRY_DIRECTORY"
  jq -nc --arg session_id "$1" --arg timestamp "$2" --arg reference "$3" --arg workflow "$4" \
    '{schema_version:1,kind:"binding",type:"close",session_id:$session_id,ts:$timestamp,ref:$reference,workflow:$workflow,source:"record-command"}' \
    >>"$TELEMETRY_DIRECTORY/usage.jsonl"
}

# ---------- coverage and markers on every readout ----------

@test "the initiative and reconcile readouts print the earliest first_ts date as coverage start, pr --json carries it, and capture hooks not registered replaces every figure when the registrations are gone" {
  local usage_arguments
  seed_debt
  seed_early
  flush_session s-m
  flush_session s-w
  flush_session s-early
  run_usage link --merge 88 --branch debt/123-slug --merged-at 2026-10-02T00:00:00Z
  for usage_arguments in "initiative issue:123" "reconcile"; do
    # shellcheck disable=SC2086  # the argument list is split on purpose
    run run_usage $usage_arguments
    grep -qF 'coverage start: 2026-09-28' <<<"$output" || { printf '%s: %s\n' "$usage_arguments" "$output" >&2; return 1; }
    lacks "capture hooks not registered"
  done
  run --separate-stderr run_usage pr 88 --json
  [ "$(jq -r .coverage <<<"$output")" = 2026-09-28 ]
  run run_usage pr 88
  grep -q '^Cost: ' <<<"$output" || { printf 'pr 88: %s\n' "$output" >&2; return 1; }
  lacks "capture hooks not registered"
  printf '{}\n' >"$REPO/.claude/settings.json"
  for usage_arguments in "pr 88" "initiative issue:123" "reconcile"; do
    # shellcheck disable=SC2086  # the argument list is split on purpose
    run run_usage $usage_arguments
    if [ "$usage_arguments" != "pr 88" ]; then
      grep -qF 'coverage start: 2026-09-28' <<<"$output" || { printf '%s: %s\n' "$usage_arguments" "$output" >&2; return 1; }
    fi
    has_line "  ! capture hooks not registered"
    lacks "tokens"
  done
}

# ---------- flush-then-resolve chains ----------

@test "UAT-005: a discussion-only main session, flushed per turn, is all unattributed and the totals add up" {
  local transcript_path
  transcript_path="$(transcript_path_for_session s05)"
  write_assistant_message "$transcript_path" s05 "$REPO" main d1 2026-10-01T09:00:01.000Z 1 1
  flush_session s05
  write_assistant_message "$transcript_path" s05 "$REPO" main d2 2026-10-01T09:00:02.000Z 2 2
  flush_session s05
  write_assistant_message "$transcript_path" s05 "$REPO" main d3 2026-10-01T09:00:03.000Z 3 3
  flush_session s05
  run run_usage reconcile
  grep -Eq '^  all segments: tokens 6,672  est\. ' <<<"$output"
  grep -Eq '^  unattributed: tokens 6,672  est\. ' <<<"$output"
  grep -Eq '^  attributed:   tokens 0  est\. ' <<<"$output"
}

@test "UAT-018 (reduced): declare, research writes, and a closed command interval each resolve their own span, and spend after the interval returns to the latest research" {
  local transcript_path research_root="$REPO/.notebook/research"
  transcript_path="$(transcript_path_for_session s18)"
  run run_usage declare research:x --session s18 --at 2026-10-01T11:00:00Z
  [ "$status" -eq 0 ]
  write_assistant_message "$transcript_path" s18 "$REPO" main r1 2026-10-01T11:00:00.000Z 1 1 "$(write_tool "$research_root/topic-y/README.md")"
  flush_session s18
  write_assistant_message "$transcript_path" s18 "$REPO" main r2 2026-10-01T11:00:30.000Z 2 2
  flush_session s18
  write_assistant_message "$transcript_path" s18 "$REPO" main r3 2026-10-01T11:01:00.000Z 3 3 "$(write_tool "$research_root/topic-z/README.md")"
  flush_session s18
  write_assistant_message "$transcript_path" s18 "$REPO" main r4 2026-10-01T11:01:30.000Z 4 4
  flush_session s18
  write_assistant_message "$transcript_path" s18 "$REPO" main r5 2026-10-01T11:02:00.000Z 5 5 "$(skill_tool gaia-debt)"
  flush_session s18
  write_assistant_message "$transcript_path" s18 "$REPO" main r6 2026-10-01T11:02:30.000Z 6 6
  flush_session s18
  close_row s18 2026-10-01T11:03:00Z command:gaia-debt-20261001T110300Z-a1b2 gaia-debt
  write_assistant_message "$transcript_path" s18 "$REPO" main r7 2026-10-01T11:04:00.000Z 7 7
  flush_session s18
  run run_usage initiative research:x
  grep -Eq '^  research:x  tokens 3,336  est\. ' <<<"$output"
  run run_usage initiative research:topic-z
  grep -Eq '^  research:topic-z  tokens 15,568  est\. ' <<<"$output"
  run run_usage initiative command:gaia-debt-20261001T110300Z-a1b2
  grep -Eq '^  command:gaia-debt-20261001T110300Z-a1b2  tokens 12,232  est\. ' <<<"$output"
}

# ---------- unflushed marker against real flusher output ----------

@test "a sweep over a live file holds its last message: reconcile names the held bytes, and the marker is gone after the next flush" {
  local transcript_path held
  transcript_path="$(transcript_path_for_session s-live)"
  write_assistant_message "$transcript_path" s-live "$REPO" fix/live l1 2026-10-01T09:00:01.000Z 1 1
  write_assistant_message "$transcript_path" s-live "$REPO" fix/live l2 2026-10-01T09:00:02.000Z 2 2
  held="$(tail -n 1 "$transcript_path" | wc -c | tr -d ' ')"
  run bash "$REPO/.gaia/scripts/usage-flush.sh" --sweep --projects-root "$PROJECTS_DIRECTORY" --main-root "$REPO"
  [ "$status" -eq 0 ]
  run run_usage reconcile
  has_line "  ! unflushed: 1 file(s), $held bytes not yet recorded"
  flush_session s-live
  run run_usage reconcile
  lacks "unflushed:"
  grep -Eq '^  all segments: tokens 3,336  est\. ' <<<"$output"
}

# ---------- interleaved runs paired on close rows ----------

@test "interleaved runs: two gaia-wiki runs and a gaia-debt run in one session each pair with their own start, and a close from another session claims nothing" {
  local transcript_path other_transcript_path
  transcript_path="$(transcript_path_for_session s-mix)"
  other_transcript_path="$(transcript_path_for_session s-other)"
  write_assistant_message "$transcript_path" s-mix "$REPO" main m1 2026-10-01T10:00:01.000Z 1 1 "$(skill_tool gaia-wiki)"
  flush_session s-mix
  write_assistant_message "$transcript_path" s-mix "$REPO" main m2 2026-10-01T10:00:05.000Z 2 2
  flush_session s-mix
  close_row s-mix 2026-10-01T10:00:10Z command:gaia-wiki-201 gaia-wiki
  write_assistant_message "$transcript_path" s-mix "$REPO" main m3 2026-10-01T10:00:20.000Z 3 3 "$(skill_tool gaia-debt)"
  flush_session s-mix
  write_assistant_message "$transcript_path" s-mix "$REPO" main m4 2026-10-01T10:00:25.000Z 4 4 "$(skill_tool gaia-wiki)"
  flush_session s-mix
  write_assistant_message "$transcript_path" s-mix "$REPO" main m5 2026-10-01T10:00:30.000Z 5 5
  flush_session s-mix
  write_assistant_message "$other_transcript_path" s-other "$REPO" main o1 2026-10-01T10:00:30.000Z 8 8
  flush_session s-other
  # A close for the second gaia-wiki run from a session that never started a run.
  close_row s-other 2026-10-01T10:00:35Z command:gaia-wiki-202 gaia-wiki
  close_row s-mix 2026-10-01T10:00:40Z command:gaia-wiki-202 gaia-wiki
  write_assistant_message "$transcript_path" s-mix "$REPO" main m6 2026-10-01T10:00:45.000Z 7 7
  flush_session s-mix
  close_row s-mix 2026-10-01T10:00:50Z command:gaia-debt-030 gaia-debt
  # m1+m2 = 1112+2224; m4+m5 = 4448+5560 (the gaia-debt run is open beneath them
  # and the later gaia-wiki start wins); m3+m6 = 3336+7784; the other session's 8896
  # has no start, so its close pairs with nothing.
  run run_usage initiative command:gaia-wiki-201
  grep -Eq '^  command:gaia-wiki-201  tokens 3,336  est\. ' <<<"$output"
  run run_usage initiative command:gaia-wiki-202
  grep -Eq '^  command:gaia-wiki-202  tokens 10,008  est\. ' <<<"$output"
  run run_usage initiative command:gaia-debt-030
  grep -Eq '^  command:gaia-debt-030  tokens 11,120  est\. ' <<<"$output"
  run run_usage reconcile
  grep -Eq '^  attributed:   tokens 24,464  est\. ' <<<"$output"
  grep -Eq '^  unattributed: tokens 8,896  est\. ' <<<"$output"
}

# ---------- the unflushed marker names only spend that is missing ----------

@test "a recorded transcript that moves to a worktree folder and back is never named as unflushed" {
  local transcript_path worktree_path
  transcript_path="$(transcript_path_for_session s-move)"
  worktree_path="$(transcript_path_for_session s-move "$(make_worktree fix+move fix/move)")"
  write_assistant_message "$transcript_path" s-move "$REPO" fix/move v1 2026-10-01T09:00:01.000Z 1 1
  flush_session s-move
  mv "$transcript_path" "$worktree_path"
  run run_usage reconcile
  lacks "unflushed:"
  # The next flush drops the old path from the cursor cache.
  write_assistant_message "$worktree_path" s-move "$REPO" fix/move v2 2026-10-01T09:00:02.000Z 2 2
  flush_session s-move
  mv "$worktree_path" "$transcript_path"
  run run_usage reconcile
  lacks "unflushed:"
  grep -Eq '^  all segments: tokens 3,336  est\. ' <<<"$output"
  # A cache that still holds an older offset for the path it moved back to.
  local cache="$TELEMETRY_DIRECTORY/usage-cursors.json" ledger_before
  jq -c --arg path "$transcript_path" '.files[$path] = {session_id: "s-move", role: "main", offset: 1, size: 1}' "$cache" >"$cache.old"
  mv "$cache.old" "$cache"
  run run_usage reconcile
  lacks "unflushed:"
  ledger_before="$(cat "$TELEMETRY_DIRECTORY/usage.jsonl")"
  flush_session s-move
  [ "$(cat "$TELEMETRY_DIRECTORY/usage.jsonl")" = "$ledger_before" ]
  [ "$(jq -r --arg path "$transcript_path" '.files[$path].offset' "$cache")" -eq "$(wc -c <"$transcript_path")" ]
}

@test "a cursor cache that already lost a recorded transcript gets its entry back on the next flush, which records nothing" {
  local transcript_path cache="$TELEMETRY_DIRECTORY/usage-cursors.json" ledger_before
  transcript_path="$(transcript_path_for_session s-lost)"
  write_assistant_message "$transcript_path" s-lost "$REPO" fix/lost t1 2026-10-01T09:00:01.000Z 1 1
  flush_session s-lost
  # The cache as an earlier version left it: no entry, and no offset on the pair.
  jq -c 'del(.files[], .pairs[].offset)' "$cache" >"$cache.old"
  mv "$cache.old" "$cache"
  ledger_before="$(cat "$TELEMETRY_DIRECTORY/usage.jsonl")"
  flush_session s-lost
  run run_usage reconcile
  lacks "unflushed:"
  [ "$(cat "$TELEMETRY_DIRECTORY/usage.jsonl")" = "$ledger_before" ]
}

@test "the per-PR readout names unrecorded spend of its own sessions, new sidecars included, and of no other session" {
  local own_path other_path sidecar_path held
  own_path="$(transcript_path_for_session s-own)"
  other_path="$(transcript_path_for_session s-other)"
  write_assistant_message "$own_path" s-own "$REPO" fix/own w1 2026-10-01T09:00:01.000Z 1 1
  flush_session s-own
  write_assistant_message "$other_path" s-other "$REPO" fix/other o1 2026-10-01T09:00:02.000Z 2 2
  run run_usage pr --branch fix/own
  grep -q '^Cost: ' <<<"$output" || { printf '%s\n' "$output" >&2; return 1; }
  lacks "unflushed:"
  sidecar_path="${own_path%.jsonl}/subagents/agent-a1.jsonl"
  mkdir -p "${sidecar_path%/*}"
  write_assistant_message "$sidecar_path" s-own "$REPO" fix/own a1 2026-10-01T09:00:03.000Z 3 3
  held="$(wc -c <"$sidecar_path" | tr -d ' ')"
  run run_usage pr --branch fix/own
  has_line "  ! unflushed: 1 file(s), $held bytes not yet recorded"
  # A session recorded only on the default branch, now spending on this one.
  local late_path recorded
  late_path="$(transcript_path_for_session s-late)"
  write_assistant_message "$late_path" s-late "$REPO" main l1 2026-10-01T09:00:04.000Z 4 4
  flush_session s-late
  recorded="$(wc -c <"$late_path" | tr -d ' ')"
  write_assistant_message "$late_path" s-late "$REPO" fix/own l2 2026-10-01T09:00:05.000Z 5 5
  held=$((held + $(wc -c <"$late_path") - recorded))
  run run_usage pr --branch fix/own
  has_line "  ! unflushed: 2 file(s), $held bytes not yet recorded"
  # An excluded session does not count towards the figure, so it is not named.
  printf 's-late\n' >"$BATS_TEST_TMPDIR/excluded"
  run run_usage pr --branch fix/own --exclude-sessions "$BATS_TEST_TMPDIR/excluded"
  has_line "  ! unflushed: 1 file(s), $(wc -c <"$sidecar_path" | tr -d ' ') bytes not yet recorded"
}
