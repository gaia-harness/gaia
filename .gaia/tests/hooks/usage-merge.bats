#!/usr/bin/env bats
#
# Bats suite for .gaia/scripts/usage-merge.sh, the per-PR cost block printed at
# every `gh pr merge` (run through the real pr-merge-cost.sh hook, which is
# what calls it). Covers SPEC-087 UAT-007, UAT-016, UAT-021 and the merge
# hook's resolution, confirmation, and no-new-host contracts.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   .gaia/scripts/bats5.sh .gaia/tests/hooks/usage-merge.bats
#
# Every test builds a tmp git repo holding copies of the hook and the usage
# scripts at their repo-relative paths, a `gh` stub on PATH that answers
# `pr view` from a per-test JSON file and logs its argv, and a rate table
# copied in as the distributed source (input $2/M, output $10/M, 5m cache write
# 1.25x input, cache read 0.1x input). Spend literals below were added up by
# hand from the seeded segment rows; nothing here calls the flusher's or the
# resolver's own arithmetic to produce an expected value.
#
# MEASUREMENTS (maintainer machine, Apple Silicon macOS, bash 5.3):
#   Synchronous flush, `usage-flush.sh --session <sid> --finished-main
#   --telemetry-dir <empty scratch>`, over the 30 most recent real sessions
#   (main file plus sidecars, cold: no cursors): p50 0.40 s, p90 2.20 s, max
#   5.37 s against the 5 s cap. The two heaviest sessions (1.9 to 2.1 MB main,
#   33 to 37 sidecars) sit at the cap; a session whose cursors are already
#   warm re-flushes in 0.09 to 0.35 s, which is the usual case once the Stop
#   capture hook has run.
#   Rendered block: 488 characters (about 122 tokens) for a spec branch with one
#   initiative root, one per merged PR, plus about 100 characters per marker.
#   Readout budget: `usage.sh pr <N>`, median of 5 (3 for the slowest points
#   before), over synthesized stores at the flusher's measured rate of about
#   8,000 usage.jsonl rows a month (4,191 segments, 625 bindings, 3,155
#   cursors) and 60 merged PRs a month in links.jsonl, in two shapes.
#   Pessimistic: keys drawn from a fixed pool of 660 branches or a random
#   session, 3,000 random sessions. Realistic: about 150 new branch keys and
#   700 new sessions a month, with start bindings closed by cost rows and some
#   inherit segments. Before the batching fix (a subshell per branch name in
#   the key pass, and a scan of every interval, binding, and segment per
#   segment in the resolver):
#     pessimistic 1 month 3.9 s, 6 months 16.9 s, 12 months 51.8 s;
#     realistic 1 month 2.8 s, 6 months 50.7 s, 12 months 182.6 s.
#   After (byte-identical blocks at every point):
#     pessimistic 1 month 0.55 s, 6 months 1.59 s, 12 months 2.88 s;
#     realistic 1 month 0.49 s, 6 months 1.97 s, 12 months 3.91 s.
#   Growth is linear. The floor at 12 months is one parse of the ledger plus
#   the per-segment epoch pass, since the branch derivations come from the
#   memo beside the stores, so the render is also
#   bounded in the hook by GAIA_USAGE_RENDER_CAP_SECONDS (default 10).
#   Memoized readout (Apple M2 Pro, macOS 27.0, bash 5.3.15 and /bin/bash
#   3.2.57, jq 1.7.1, 2026-10-01; synthetic stores from a seeded generator,
#   seed 89, five timed runs each against e4b57e23). These stores are heavier than the 3.91 s point above:
#   about 44 MB of usage.jsonl at 12 months against 25 MB. Medians, pre-change
#   then changed:
#     warm memo built on the stores minus their last day, then the last day
#     appended, 12 months: typical PR 5.884 s then 2.217 s (ratio 0.377),
#     widest-closure PR 6.038 s then 2.461 s (0.408);
#     cold (no memo, so the first readout), typical PR: 1 month 0.634 s then
#     0.681 s, 6 months 2.932 s then 2.399 s, 12 months 5.868 s then 4.512 s,
#     24 months 11.691 s then 8.737 s, 12 months under /bin/bash 3.2 7.186 s
#     then 5.368 s;
#     `reconcile` at 12 months, warm memo: 23.700 s then 4.779 s.
#   Byte identity (stdout, stderr, exit status; every pr output carried token
#   and dollar figures) held pre-change against changed, cold and warm, at 6
#   and 12 months over 27 probes covering every UAT-002 category (`pr <N>`,
#   `pr --key`, `pr <N> --branch --unconfirmed --partial`, `pr-branch`; 106
#   comparisons, 2 forms skipped for a null key or raw), `initiative` for the
#   research, issue, and spec roots, and `reconcile`. A `link` that closes a
#   cycle refused identically under both trees and left links.jsonl untouched.
#   Under /bin/bash 3.2 at 6 months the same probes were identical, and
#   alternating readouts between /bin/bash 3.2 and bash 5.3 over one memo
#   traced path=warm on every read after the first.

bats_require_minimum_version 1.5.0

setup() {
  . "$BATS_TEST_DIRNAME/helpers/usage-merge-env.sh"
  # shellcheck disable=SC2034  # read by build_repo in the helper
  SOURCE_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  TEMPORARY_DIRECTORY="$(cd "$BATS_TEST_TMPDIR" && pwd -P)"
  unset CLAUDE_CODE_SESSION_ID GAIA_TALLY_PROJECTS_ROOT GAIA_USAGE_HOOKS_DISABLE
  unset GAIA_LEDGER_LOCK_FORCE_FALLBACK GAIA_LEDGER_LOCK_TIMEOUT_SECONDS GAIA_USAGE_MERGE_CAP_SECONDS GAIA_USAGE_RENDER_CAP_SECONDS
  export GAIA_LEDGER_LOCK_POLL_SECONDS=0.1
  export GIT_AUTHOR_NAME="GAIA Test" GIT_AUTHOR_EMAIL="gaia-test@example.com"
  export GIT_COMMITTER_NAME="GAIA Test" GIT_COMMITTER_EMAIL="gaia-test@example.com"
  GH_STUB_DIRECTORY="$TEMPORARY_DIRECTORY/ghstub"
  mkdir -p "$GH_STUB_DIRECTORY" "$TEMPORARY_DIRECTORY/bin"
  export GH_STUB_DIRECTORY
  make_stubs
  export PATH="$TEMPORARY_DIRECTORY/bin:$PATH"
  build_repo
}

seed_uat007() {
  {
    segment_row branch:feat/topic-a-work s71 2026-09-20T09:00:00Z 100000 10000 | jq -c '.by_model[].cache_write_5m = 100000 | .by_model[].cache_read = 1000000'
    segment_row branch:debt/200-x s73 2026-09-22T09:00:00Z 300000 30000
    segment_row branch:fix/foo s74 2026-09-23T09:00:00Z 400000 40000
  } >"$TELEMETRY_DIRECTORY/usage.jsonl"
  printf '%s\n' '{"schema_version":1,"kind":"edge","child":"branch:feat/topic-a-work","parent":"research:topic-a","source":"link-command","ts":"2026-10-01T00:00:00Z","session_id":null,"sidechain":false}' >"$TELEMETRY_DIRECTORY/links.jsonl"
}

assert_gh_only_pr_view() {
  [ -f "$GH_STUB_DIRECTORY/argv.log" ]
  local bad
  bad="$(grep -vc '^pr view' "$GH_STUB_DIRECTORY/argv.log" || true)"
  [ "$bad" = 0 ]
  [ ! -e "$GH_STUB_DIRECTORY/net.log" ]
}

# ---------- 1. the per-PR block through the hook ----------

# cost_line <figures>: the block's plain Cost line starts with <figures> (the
# tokens and dollars; the elapsed time follows).
cost_line() { grep -q "^Cost: $1, [0-9hms]*\$" <<<"$output" || { printf 'no "Cost: %s" line in:\n%s\n' "$1" "$output" >&2; return 1; }; }

@test "gh pr merge 101/102/103 print each branch's golden tokens and dollars as one Cost line, no initiative line, and one merge row each" {
  seed_uat007
  gh_view 101 101 feat/topic-a-work MERGED 2026-09-25T00:00:00Z
  gh_view 102 102 debt/200-x MERGED 2026-09-25T01:00:00Z
  gh_view 103 103 fix/foo MERGED 2026-09-25T02:00:00Z

  run_merge "gh pr merge 101 --squash"
  [ "$status" -eq 0 ]
  cost_line '1\.2M tokens, \$0\.75'
  lacks "[initiative "
  lacks "merge not confirmed"

  run_merge "gh pr merge 102"
  [ "$status" -eq 0 ]
  cost_line '0\.3M tokens, \$0\.90'
  lacks "[initiative "

  run_merge "gh pr merge 103"
  [ "$status" -eq 0 ]
  cost_line '0\.4M tokens, \$1\.20'
  lacks "[initiative "

  [ "$(jq -s '[.[] | select(.kind == "merge")] | length' "$TELEMETRY_DIRECTORY/links.jsonl")" -eq 3 ]
  jq -e -s '[.[] | select(.kind == "merge")] | .[0].pr == 101 and .[0].key == "branch:feat/topic-a-work"
    and .[0].merged_at == "2026-09-25T00:00:00Z" and .[0].source == "gh-pr-merge"
    and .[1].key == "branch:debt/200-x" and .[2].key == "branch:fix/foo"' "$TELEMETRY_DIRECTORY/links.jsonl"
  assert_gh_only_pr_view
}

# ---------- 2. branch resolution order ----------

@test "gh failing: the pr:<N> edge from creation supplies the branch key; no edge reads unresolved; usage-merge.sh never opens the ledger file itself" {
  seed_uat007
  printf '%s\n' '{"schema_version":1,"kind":"edge","child":"pr:104","parent":"branch:fix/foo","source":"gh-pr-create","ts":"2026-09-24T00:00:00Z","session_id":null,"sidechain":false}' >>"$TELEMETRY_DIRECTORY/links.jsonl"
  [ "$(grep -c 'links.jsonl' "$REPO/.gaia/scripts/usage-merge.sh" || true)" = 0 ]

  run_merge "gh pr merge 104"
  [ "$status" -eq 0 ]
  cost_line '0\.4M tokens, \$1\.20'
  grep -qF 'merge not confirmed; boundary not recorded (record it: bash .gaia/scripts/usage.sh link --merge 104 --key branch:fix/foo)' <<<"$output"
  [ "$(merge_rows 104)" -eq 0 ]

  run_merge "gh pr merge 105"
  [ "$status" -eq 0 ]
  has_line "[PR cost] pr:105 (branch unresolved)"
  lacks "tokens"
}

@test "with gh failing and no operand, the current branch or the unresolved line names the block (worktree-fix+bar, default branch)" {
  run_merge "gh pr merge"
  [ "$status" -eq 0 ]
  [ "$output" = "[PR cost] unresolved: no PR number or branch" ]

  git -C "$REPO" checkout -q -b worktree-fix+bar
  run_merge "gh pr merge"
  [ "$status" -eq 0 ]
  cost_line '0\.0M tokens, \$0\.00'
  grep -qF 'merge not confirmed; boundary not recorded (record it: bash .gaia/scripts/usage.sh link --merge <N> --key branch:fix/bar)' <<<"$output"
}

@test "a hostile headRefName creates no file, never reaches the block, and records a hashed branch key" {
  gh_view 107 107 'x$(touch pwn)' MERGED 2026-09-25T00:00:00Z
  run_merge "gh pr merge 107"
  [ "$status" -eq 0 ]
  [ ! -e "$REPO/pwn" ]
  [ ! -e "$BATS_TEST_TMPDIR/pwn" ]
  grep -q '^Cost: ' <<<"$output" || { printf '%s\n' "$output" >&2; return 1; }
  grep -qF 'touch' <<<"$output" && return 1
  [ "$(jq -s '[.[] | select(.kind == "merge")] | .[0].key | test("^branch:%[0-9a-f]{16}$")' "$TELEMETRY_DIRECTORY/links.jsonl")" = true ]
}

# ---------- 3. confirmation: only MERGED writes the boundary ----------

@test "an OPEN PR writes no merge row and names the recovery command; the MERGED retry writes exactly one" {
  seed_uat007
  cp "$TELEMETRY_DIRECTORY/links.jsonl" "$TEMPORARY_DIRECTORY/links-before"
  gh_view 105 105 fix/foo OPEN ""
  run_merge "gh pr merge 105 --auto"
  [ "$status" -eq 0 ]
  grep -qF 'merge not confirmed; boundary not recorded (record it: bash .gaia/scripts/usage.sh link --merge 105 --key branch:fix/foo)' <<<"$output"
  cmp "$TEMPORARY_DIRECTORY/links-before" "$TELEMETRY_DIRECTORY/links.jsonl"

  gh_view 105 105 fix/foo MERGED 2026-09-25T02:00:00Z
  run_merge "gh pr merge 105"
  [ "$status" -eq 0 ]
  lacks "merge not confirmed"
  [ "$(merge_rows 105)" -eq 1 ]
}

# ---------- 4. the cap ----------

# The cap tests prove the cap by what it did, not by how long the merge took:
# a wall-clock bound just above the cap failed under parallel machine load
# with nothing wrong. What a missing cap would cost is made far longer than
# BACKSTOP_SECONDS (a 30 s hang, a 60 s lock timeout), so the backstop fails
# it while a loaded run, a few seconds, stays well under.
BACKSTOP_SECONDS=20

# elapsed_since <start seconds>: whole seconds since then.
elapsed_since() { echo $(( $(date +%s) - $1 )); }

# killed_process_gone <pid file> <command text>: passes once no process runs a
# command holding <command text>, and the pid the file holds (when the stand-in
# lived long enough to write one) no longer runs a command of this test's,
# polling up to 5 s because a killed process can outlive the hook's return until
# it is reaped. The pid is judged by its command line because a loaded machine
# can hand a dead pid to an unrelated process. The process listing is what
# proves the kill: a stand-in that was never killed is in it from the moment it
# starts, whether or not it has written its pid yet.
killed_process_gone() {
  local pid="" pid_command processes tries=0
  while [ "$tries" -lt 50 ]; do
    [ -s "$1" ] && pid="$(cat "$1")"
    processes="$(ps -A -o command=)" || return 1
    pid_command=""
    [ -z "$pid" ] || pid_command="$(ps -p "$pid" -o command= 2>/dev/null)" || pid_command=""
    if ! grep -qF -- "$2" <<<"$processes" && ! grep -qF -- "$TEMPORARY_DIRECTORY" <<<"$pid_command"; then return 0; fi
    sleep 0.1
    tries=$((tries + 1))
  done
  echo "still running after the hook returned: pid ${pid:-unrecorded} from $1, or a command holding $2" >&2
  return 1
}

seed_unflushed() {
  local transcript_file
  transcript_file="$PROJECTS_DIRECTORY/$(encode_project_path "$REPO")/s-un.jsonl"
  {
    jq -nc --arg cwd "$REPO" '{type:"user",uuid:"u1",timestamp:"2026-10-01T00:00:00.000Z",cwd:$cwd,sessionId:"s-un",gitBranch:"fix/unfl",message:{role:"user",content:"go"}}'
    jq -nc --arg cwd "$REPO" '{type:"assistant",uuid:"a1",timestamp:"2026-10-01T00:00:01.000Z",cwd:$cwd,sessionId:"s-un",gitBranch:"fix/unfl",
      message:{id:"m1",model:"claude-opus-5-5",role:"assistant",usage:{input_tokens:1000,cache_creation_input_tokens:0,cache_read_input_tokens:0,output_tokens:500,cache_creation:{ephemeral_5m_input_tokens:0,ephemeral_1h_input_tokens:0}},content:[{type:"text",text:"ok"}]}}'
  } >"$transcript_file"
  touch -t 202001010000 "$transcript_file"
  gh_view 106 106 fix/unfl MERGED 2026-10-02T00:00:00Z
}

@test "the flush cap: a held ledger lock holds the merge to the cap, not the lock's own timeout, and marks partial; a free lock flushes synchronously" {
  seed_unflushed
  # The lock's own timeout is three times the backstop, so a ledger write that
  # waited on it instead of on what the cap has left fails the backstop.
  export GAIA_USAGE_MERGE_CAP_SECONDS=1 GAIA_LEDGER_LOCK_FORCE_FALLBACK=1 GAIA_LEDGER_LOCK_TIMEOUT_SECONDS=60
  mkdir "$TELEMETRY_DIRECTORY/specs.lock.d"
  local started_at_seconds elapsed_seconds
  started_at_seconds="$(date +%s)"
  run_merge "gh pr merge 106" s-un
  elapsed_seconds="$(elapsed_since "$started_at_seconds")"
  [ "$status" -eq 0 ]
  [ "$elapsed_seconds" -le "$BACKSTOP_SECONDS" ] || { echo "merge took ${elapsed_seconds}s" >&2; return 1; }
  has_line "  ! Some usage was still being saved, so these figures may be low. For the final numbers run: bash .gaia/scripts/usage.sh pr 106"
  grep -qF '! merge not confirmed; boundary not recorded' <<<"$output"
  [ ! -s "$TELEMETRY_DIRECTORY/links.jsonl" ]
  rmdir "$TELEMETRY_DIRECTORY/specs.lock.d"

  # Control: a free lock flushes synchronously, so the unflushed spend is in
  # the block with no partial marker. The cap is the backstop, not a tight
  # one, so a loaded flush still finishes inside it.
  unset GAIA_LEDGER_LOCK_FORCE_FALLBACK GAIA_LEDGER_LOCK_TIMEOUT_SECONDS
  export GAIA_USAGE_MERGE_CAP_SECONDS="$BACKSTOP_SECONDS"
  run_merge "gh pr merge 106" s-un
  [ "$status" -eq 0 ]
  grep -q '^Cost: 0\.0M tokens, \$0\.0[1-9]' <<<"$output" || { printf '%s\n' "$output" >&2; return 1; }
  lacks "Some usage was still being saved"
  lacks "merge not confirmed"
  lacks "unflushed:"
  [ "$(merge_rows 106)" -eq 1 ]
}

@test "a hung gh read is killed at the cap and treated as unavailable" {
  seed_uat007
  printf '30' >"$GH_STUB_DIRECTORY/sleep"
  # The stub records its pid first; exec keeps that pid for the stub itself.
  mv "$TEMPORARY_DIRECTORY/bin/gh" "$TEMPORARY_DIRECTORY/bin/gh-stub"
  printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$$" >"%s/gh.pid"\nexec bash "%s/gh-stub" "$@"\n' \
    "$GH_STUB_DIRECTORY" "$TEMPORARY_DIRECTORY/bin" >"$TEMPORARY_DIRECTORY/bin/gh"
  chmod +x "$TEMPORARY_DIRECTORY/bin/gh"
  gh_view 103 103 fix/foo MERGED 2026-09-25T02:00:00Z
  export GAIA_USAGE_MERGE_CAP_SECONDS=1
  local started_at_seconds elapsed_seconds
  started_at_seconds="$(date +%s)"
  run_merge "gh pr merge 103"
  elapsed_seconds="$(elapsed_since "$started_at_seconds")"
  [ "$status" -eq 0 ]
  [ "$elapsed_seconds" -le "$BACKSTOP_SECONDS" ] || { echo "merge took ${elapsed_seconds}s" >&2; return 1; }
  killed_process_gone "$GH_STUB_DIRECTORY/gh.pid" "$TEMPORARY_DIRECTORY/bin/gh"
  has_line "[PR cost] pr:103 (branch unresolved)"
  grep -qF '! merge not confirmed' <<<"$output"
  [ "$(merge_rows 103)" -eq 0 ]
}

# ---------- 4b. the render cap ----------

# slow_render <secs>: usage.sh becomes a stand-in whose `pr` readout records
# its pid in $TEMPORARY_DIRECTORY/render.pid, then sleeps <secs> before
# printing; every other subcommand runs the real script.
slow_render() {
  mv "$REPO/.gaia/scripts/usage.sh" "$REPO/.gaia/scripts/usage-real.sh"
  printf '#!/usr/bin/env bash\nif [ "${1-}" = pr ]; then printf "%%s\\n" "$$" >"%s/render.pid"; sleep %s; printf "[PR cost] late\\n"; exit 0; fi\nexec bash "${BASH_SOURCE[0]%%/*}/usage-real.sh" "$@"\n' \
    "$TEMPORARY_DIRECTORY" "$1" >"$REPO/.gaia/scripts/usage.sh"
}

@test "the render cap: a past-cap render is killed with one timed-out line, numberless names the branch, inside-cap prints the block" {
  seed_uat007
  slow_render 30
  gh_view 103 103 fix/foo MERGED 2026-09-25T02:00:00Z
  export GAIA_USAGE_RENDER_CAP_SECONDS=1
  local started_at_seconds elapsed_seconds
  started_at_seconds="$(date +%s)"
  run_merge "gh pr merge 103"
  elapsed_seconds="$(elapsed_since "$started_at_seconds")"
  [ "$status" -eq 0 ]
  [ "$elapsed_seconds" -le "$BACKSTOP_SECONDS" ] || { echo "merge took ${elapsed_seconds}s" >&2; return 1; }
  # The stand-in's path through the hook's own `../..`, as its command line
  # spells it; it is this test's repository, so no other run matches.
  killed_process_gone "$TEMPORARY_DIRECTORY/render.pid" "$REPO/.claude/hooks/../../.gaia/scripts/usage.sh pr"
  has_line "! readout timed out after 1s; rerun: bash .gaia/scripts/usage.sh pr 103"
  [ "$(grep -c 'readout timed out' <<<"$output")" -eq 1 ]
  lacks "[PR cost]"
  lacks "[cycle cost at merge]"
  [ "$(merge_rows 103)" -eq 1 ]

  # Numberless: the rerun line names the branch the block would have used.
  git -C "$REPO" checkout -q -b worktree-fix+bar
  rm -f "$TEMPORARY_DIRECTORY/render.pid"
  run_merge "gh pr merge"
  [ "$status" -eq 0 ]
  killed_process_gone "$TEMPORARY_DIRECTORY/render.pid" "$REPO/.claude/hooks/../../.gaia/scripts/usage.sh pr"
  [ "$output" = "! readout timed out after 1s; rerun: bash .gaia/scripts/usage.sh pr --key branch:fix/bar" ]

  # Control: a render inside the cap prints the block and no timed-out line.
  # The cap is the backstop, not a tight one, so a loaded render still fits.
  mv "$REPO/.gaia/scripts/usage-real.sh" "$REPO/.gaia/scripts/usage.sh"
  export GAIA_USAGE_RENDER_CAP_SECONDS="$BACKSTOP_SECONDS"
  run_merge "gh pr merge 103"
  [ "$status" -eq 0 ]
  cost_line '0\.4M tokens, \$1\.20'
  lacks "readout timed out"
}

# ---------- 5. a reused branch ----------

@test "two merges from a reused branch write two rows and each block counts only its own window" {
  {
    segment_row branch:fix/foo s74 2026-09-23T09:00:00Z 400000 40000
    segment_row branch:fix/foo s75 2026-09-25T09:00:00Z 100000 10000
  } >"$TELEMETRY_DIRECTORY/usage.jsonl"
  gh_view 601 601 fix/foo MERGED 2026-09-24T00:00:00Z
  gh_view 602 602 fix/foo MERGED 2026-09-26T00:00:00Z

  run_merge "gh pr merge 601"
  cost_line '0\.4M tokens, \$1\.20'
  run_merge "gh pr merge 602"
  cost_line '0\.1M tokens, \$0\.30'
  [ "$(jq -s '[.[] | select(.kind == "merge")] | length' "$TELEMETRY_DIRECTORY/links.jsonl")" -eq 2 ]
}

# ---------- operand scan and seams ----------

@test "the operand scan: number, URL, quoted body text, and the first statement only reach gh as the operand" {
  git -C "$REPO" remote add origin https://github.com/o/r.git
  run_merge 'gh pr merge 110 --squash && gh pr merge 111'
  run_merge 'gh pr merge https://github.com/o/r/pull/108 --auto'
  run_merge 'gh pr merge --body "a b c" --subject x 109'
  run_merge 'gh pr merge ; gh pr merge 112'
  local args
  args="$(sed 's/ --json .*//' "$GH_STUB_DIRECTORY/argv.log" | tr '\n' '|')"
  [ "$args" = 'pr view 110|pr view https://github.com/o/r/pull/108|pr view 109|pr view|' ]
}

@test "a repo flag on a later non-gh command does not make the merge another repository's" {
  git -C "$REPO" remote add origin https://github.com/o/r.git
  gh_view 101 101 feat/topic-a-work MERGED 2026-09-25T00:00:00Z

  run_merge "gh pr merge 101 --squash && grep -R TODO app"
  [ "$status" -eq 0 ]
  [ "$(merge_rows 101)" -eq 1 ]
}

@test "the test seam: GAIA_USAGE_HOOKS_DISABLE=1 prints nothing and runs nothing" {
  seed_uat007
  gh_view 101 101 feat/topic-a-work MERGED 2026-09-25T00:00:00Z
  GAIA_USAGE_HOOKS_DISABLE=1 run_merge "gh pr merge 101"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
  [ ! -e "$GH_STUB_DIRECTORY/argv.log" ]
}
