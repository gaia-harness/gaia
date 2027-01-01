#!/usr/bin/env bats

# Cost budget for the shared verb-arming decision (.claude/hooks/lib/verb-arming.sh,
# .claude/hooks/lib/verb-arming-walk.sh). SPEC-075 deliberately deferred the
# per-call number to this plan; this file is the record that closes that
# deferral, per the plan's task-cost-budget.md.
#
# STATED BUDGET (machine: Apple Silicon macOS; bash 3.2.57 stock /bin/bash and
# bash 5.3.15 Homebrew; figures are per-hook-process wall time, median of a
# few runs, at the sizes the arming scan actually sees):
#
#   size    one hook, raw-matching   one hook, non-matching
#   200B    ~19-21ms                 ~16-20ms
#   2KB     ~21-23ms                 ~16-19ms
#   8KB     ~27ms                    ~16-19ms
#   16KB    ~32-38ms                 ~16-20ms
#   32KB (past bound, one hook)      ~75-90ms (walker takes the identity path;
#                                    the hook body, not the walk, is the cost)
#
#   gaia_verb_arm_view alone (library call, no hook process): 16KB ~8-12ms,
#   32KB past-bound ~1-3ms (bash 3.2, the slow host this budget is written for).
#
#   Every adopting hook, one tool call (bash 5.3.15): a 200-character ordinary
#   `git commit` totals ~180-195ms; a 16KB raw-matching `gh pr merge` (most pay
#   the walk; the rest raw-miss and skip it) totals ~315-355ms.
#
#   Both figures were re-measured when four hooks took a `bash -n` parse check
#   on their pre-gate verb-arming load (gaia-react/gaia#1556). What that change
#   costs is stated here as an ARITHMETIC BOUND, not as a subtracted delta.
#   `bash -n` costs ~3.1ms on 3.2.57 and ~5.7ms on 5.3.15 over 200 forks, which
#   is the one figure here that measures cleanly, so the bound for a row is
#   that figure times the number of parse checks the row actually reaches.
#
#   Count the parse checks per row, not per hook, because #1556 also added
#   checks PAST each hook's gate and an armed hook pays those on top of its
#   pre-gate one. Traced with `bash -x` against these rows' own fixtures:
#
#     200B ordinary `git commit`: 1 fork. No adopting hook arms on a git
#       verb, so the parse-checked hook (capture-gh-artifact.sh) pays its one
#       pre-gate check. Bound: ~+3.1ms on 3.2.57, ~+5.7ms on 5.3.15.
#     16KB raw-matching heredoc: 1 fork. The fixture raw-matches but ends up
#       UNARMED once the walker proves the body is data (the cat-HEREDOC note
#       below), so the parse-checked hook pays its pre-gate check and nothing
#       more. Bound: ~+3.1ms on 3.2.57, ~+5.7ms on 5.3.15.
#
#   Sizing a fifth parse-checked hook means asking which rows arm it, since an
#   armed hook pays its post-gate checks on top. "None" is a valid answer, and
#   it is this row's: where nothing arms, one fork per parse-checked hook is
#   exactly the count.
#
#   Trace against the row's OWN fixture, not an approximation of it. A 16KB
#   heredoc and a 32KB one answer differently: the walker takes the identity
#   path once the text is longer than GAIA_VERB_ARM_MAXIMUM_CHARACTERS (16,384
#   characters; the guard is verb-arming-walk.sh:283, the first thing
#   gaia_verb_arm_view does), so past it the body is never proven data and hooks
#   that would otherwise stand down can arm. That is the past-bound 32KB row's
#   whole subject, the last row of the size table above.
#
#   Not GAIA_VERB_ARM_SCAN_PREFIX, which an earlier draft of this paragraph
#   named: that one is 2048 and caps only how much text pass 3 hands
#   gaia_scan_first_command. Reading it as the walker's boundary puts the
#   threshold 8x too low and makes the 8KB and 16KB rows look past it, which
#   would contradict the 16KB bullet directly above.
#
#   Across that boundary capture-gh-artifact.sh stays at its pre-gate check, so
#   the parse-check count is 1 fork on both sides; a parse-checked hook that
#   arms on `gh pr merge` would add its post-gate check at 16,385 characters or
#   more, matching the `-le` test the guard above names.
#
#   An off-by-one sits between a requested size and the length the walker
#   measures, and a sweep that misses it reads the boundary in the wrong
#   place. `build_armed_payload N` returns N-1 characters, because the `$(...)`
#   capturing it strips the closer's trailing newline. A second strip is
#   available but not live here: each hook's own `cmd=$(jq -r ...)` takes a
#   trailing newline off a payload that carries one, and this fixture's went to
#   the `$(...)` above, so subtracting it too lands on 16,382 and places the
#   boundary one character low. The table's "16KB" row is really a
#   16,383-character fixture, and a sweep indexed by the JSON string's length
#   finds the step one higher than it is -- an earlier draft of this paragraph
#   reported "no clean step" from a sweep carrying that error.
#
#   The end-to-end delta is deliberately NOT quoted, because it could not be
#   measured on this machine. A/B-ing base against HEAD copies of one hook at a
#   time in the same tree, 40 iterations each, returned deltas from -3.3ms to
#   +4.9ms with inconsistent sign: the effect sits under this harness's own
#   run-to-run spread, so any single subtraction of two of these ranges reports
#   noise with a plausible magnitude. Size a fifth parse-checked hook off the
#   per-fork figure times the hooks that pay it, never off a difference of two
#   totals measured here.
#
#   Separately, the ~200-230ms this row used to state was already exceeded by
#   the base before the parse checks landed, so most of that gap is prior drift
#   rather than this change.
#
# The figures above are measurements, not what the tests assert. Every row
# bounds counted work (see Ceilings below), with one wall-time backstop far
# above a loaded run so a hang still fails.
#
# WHY "ONE HOOK PROCESS" MEANS pr-merge-audit-check.sh FOR THE SIZE SWEEP, and
# pr-merge-cost.sh FOR THE PAST-BOUND CASE. A payload that raw-matches
# and stays masked (the common shape below) never reaches a hook's own
# post-arming logic at all, so which hook is swept barely matters there.
# A GENUINELY ARMED large payload is a different story: pr-merge-audit-check.sh
# calls into repo-scope.sh, an existing scanner unrelated to this SPEC, whose
# own cost on a large armed command is not bounded the way the arming walk is
# -- a pre-existing cost issue in a different file, not something this budget
# owns or should let leak into its own ceiling. pr-merge-cost.sh makes no
# repo-scope call on its arming path, so it isolates the past-bound case to
# what this budget actually measures: the arming library's own cost.
#
# WHICH repo-scope FUNCTION THAT COST BELONGED TO. An earlier reading of this
# named `command_targets_foreign_repo` and put the figure at 1.2-3.4s on a 32KB
# armed command. Measured in isolation that function is flat at ~0.02s across
# payload shapes and does not grow from 16KB to 32KB: it runs a few sed/grep
# subprocesses over the text rather than walking it. The cost was
# `gaia_scan_first_command`, which accumulated one word a character at a time
# and so was quadratic in a quoted `--body`. That is now bounded
# (.gaia/tests/hooks/repo-scope-scan-first-command.bats carries its budget),
# which changes the size of the leak this substitution avoids but not the
# reason for it: a hook that makes no repo-scope call measures the arming
# library and nothing else, whatever repo-scope happens to cost.
#
# WHY THE "RAW-MATCHING" PAYLOAD IS A cat-HEREDOC. Per Phase 1's own figure
# (~9ms per gaia_verb_arm_view call on a 16,259-character worst-case `cat`
# heredoc payload), the walk is paid only when the RAW match hits, and the raw
# match hitting on a payload with no `<<` at all costs nothing extra: the
# walker's very first check is "does this text contain `<<` anywhere", and it
# returns immediately when it does not. A plain `gh pr merge 1` padded with
# trailing characters raw-matches at the very start and never reaches that
# check meaningfully at any size, so it would NOT exercise the class this
# budget exists to pin. The heredoc-body shape below -- `cat <<'ZZEOF' > file`
# with the verb on its own line inside the body -- is what a real
# false-arming tool call looks like (a commit whose message or a written file
# happens to carry the verb text), it raw-matches via the separator arm, it
# forces the walk, and BELOW the character bound it ends up correctly
# unarmed once the walker proves the body is data. That "ends up unarmed"
# property is also what keeps this fixture cheap and hook-agnostic: the hook
# takes its normal not-armed fast exit right after the arming call, so no
# fixture here needs the audit record and resolver machinery real merges need.

bats_require_minimum_version 1.5.0

setup() {
  # HOOKS_DIRECTORY is the real hooks dir, so the real usage-merge.sh would run in
  # every armed row below and, with the shared gh stub answering MERGED, drive
  # ledger writes into every count. The seam keeps every other row counting the
  # hook alone; the usage-merge row unsets it.
  export GAIA_USAGE_HOOKS_DISABLE=1
  HOOKS_DIRECTORY=$(cd "$BATS_TEST_DIRNAME/../../../.claude/hooks" && pwd)
  # shellcheck source=/dev/null
  . "$BATS_TEST_DIRNAME/../helpers/work-count.sh"

  REPO=$(mktemp -d -t verb-arming-cost-XXXXXX)
  git -C "$REPO" init --quiet --initial-branch=main
  git -C "$REPO" config user.email "test@example.com"
  git -C "$REPO" config user.name "Test"
  git -C "$REPO" config commit.gpgsign false
  mkdir -p "$REPO/wiki"
  echo "# wiki" > "$REPO/wiki/index.md"
  git -C "$REPO" add wiki/index.md
  git -C "$REPO" commit --quiet -m init

  GH_BIN="$REPO/.ghbin"
  mkdir -p "$GH_BIN"
  cat > "$GH_BIN/gh" <<'GHEOF'
#!/usr/bin/env bash
case "$1" in
  auth) exit 0 ;;
  repo) printf 'gaia-react/gaia\n'; exit 0 ;;
  pr) printf '{"title":"","baseRefName":"","number":"30","state":"MERGED","isCrossRepository":false,"author":{"login":"bot"}}\n'; exit 0 ;;
  issue) printf '[]\n'; exit 0 ;;
  api) printf 'null\n'; exit 0 ;;
  *) exit 0 ;;
esac
GHEOF
  chmod +x "$GH_BIN/gh"

  # A documented test seam (usage-lib.sh): points the transcript scan at an
  # empty tree instead of this machine's real ~/.claude/projects, which would
  # make the counts depend on however much real session history happens to be on
  # disk.
  TALLY_ROOT="$REPO/.tally-empty"
  mkdir -p "$TALLY_ROOT"
}

teardown() {
  # The usage-merge row leaves its flusher stand-in running.
  [ -s "${FLUSH_PID_FILE:-}" ] && kill "$(cat "$FLUSH_PID_FILE")" 2>/dev/null
  [ -n "${REPO:-}" ] && rm -rf "$REPO"
  return 0
}

# ---------------------------------------------------------------------------
# Payload builders
# ---------------------------------------------------------------------------

# A same-length "cat <<'ZZEOF' > file" heredoc body carrying VERB on its own
# line, padded with 'y' filler to exactly TOTAL characters (best-effort at the
# smallest sizes, where the fixed overhead dominates). Raw-matches via the
# separator arm (the newline ahead of VERB), pays for the walk, and -- below
# GAIA_VERB_ARM_MAXIMUM_CHARACTERS -- ends up correctly unarmed once the body is
# proven data.
build_armed_payload() {
  local verb="$1" total="$2"
  local opener=$'cat <<'"'"'ZZEOF'"'"' > /tmp/gaia-va-cost.out\n'
  local closer=$'\nZZEOF\n'
  local fixed=$(( ${#opener} + ${#closer} + ${#verb} + 2 ))
  local pad=$(( total - fixed ))
  [ "$pad" -lt 0 ] && pad=0
  local half=$(( pad / 2 )) rest fillA fillB
  rest=$(( pad - half ))
  fillA=$(head -c "$half" < /dev/zero | tr '\0' 'y')
  fillB=$(head -c "$rest" < /dev/zero | tr '\0' 'y')
  printf '%s%s\n%s\n%s%s' "$opener" "$fillA" "$verb" "$fillB" "$closer"
}

# A payload that raw-matches nothing: the raw match never hits, so the walk
# is never paid regardless of size. 'echo ' is turned away by every one of
# the adopting hooks' tokenizer pre-filters too. The pre-filter reads the first
# TWO characters of the verb's own words, so 'e' alone does not settle it: what
# turns 'echo' away is that no admitted word begins 'ec'.
build_nonmatch_payload() {
  local total="$1" prefix='echo '
  local filler_length=$(( total - ${#prefix} ))
  [ "$filler_length" -lt 0 ] && filler_length=0
  printf '%s%s' "$prefix" "$(head -c "$filler_length" < /dev/zero | tr '\0' 'x')"
}

# A plain (non-heredoc) armed payload: raw-matches at the very start, so it
# never reaches the walker's "does this contain <<" check meaningfully. Used
# only for the past-bound case, where the point is that the bound short-
# circuits BEFORE the walker does any real work at all.
build_plain_armed_payload() {
  local verb="$1" total="$2"
  local filler_length=$(( total - ${#verb} - 1 ))
  [ "$filler_length" -lt 0 ] && filler_length=0
  printf '%s %s' "$verb" "$(head -c "$filler_length" < /dev/zero | tr '\0' 'y')"
}

# The adopting hooks: the root .claude/hooks/*.sh files that load
# lib/verb-arming.sh (grep -l 'lib/verb-arming.sh' .claude/hooks/*.sh).
adopting_hooks() {
  printf '%s\n' \
    pr-merge-audit-check.sh \
    worthiness-presence-check.sh \
    pr-merge-cost.sh \
    issue-claim-release.sh \
    debt-sentinel-touch.sh \
    capture-gh-artifact.sh \
    workflow-doctrine-inject.sh
}

# ---------------------------------------------------------------------------
# Ceilings. Every row bounds work, not time: a hook process's wall time
# measures the machine's load as much as the hook, and fails under parallel
# runs with nothing wrong. A row counts what that time is spent on, which no
# load changes: the executables launched, a hook's fixed cost, and the shell
# commands run, where the walk spends its time.
# ---------------------------------------------------------------------------

# One hook (pr-merge-audit-check.sh), raw-matching heredoc payload, up to 16KB.
# Measured on bash 5.3 (macOS): 7 launches, 449 traced commands. A walk that
# steps the body a character at a time adds over 16,000.
CEILING_ONE_HOOK_RAWMATCH_LAUNCHES=10
CEILING_ONE_HOOK_RAWMATCH_TRACED=900

# One hook, non-matching payload, any size: the raw match never hits. Measured
# 6 launches, 181 traced commands; the walk adds about 270.
CEILING_ONE_HOOK_NONMATCH_LAUNCHES=9
CEILING_ONE_HOOK_NONMATCH_TRACED=300

# Every adopting hook, one tool call.
#
# Measured on bash 5.3 (macOS): a 200-character `git commit` makes 35
# launches and 1113 traced commands over the hooks; a 16KB raw-matching
# heredoc makes 40 and 2455, the walk's share being the ~270 extra commands
# each walking hook runs. Launch ceilings sit at 1.5x, so three more launches
# a hook fails. Traced ceilings sit at 2x, room for ordinary hook edits and a
# bash version's own tracing, while a walk that steps a 16KB body a character
# at a time adds over 16,000 commands per walking hook, and a walk paid on
# every 200-character call adds about 400 per hook.
CEILING_ALL_HOOKS_ORDINARY_LAUNCHES=52
CEILING_ALL_HOOKS_ORDINARY_TRACED=2200
CEILING_ALL_HOOKS_RAWMATCH_LAUNCHES=60
CEILING_ALL_HOOKS_RAWMATCH_TRACED=4900

# Wall-time backstop for every counted row, so a hang still fails. Far above
# a loaded run, because the counts, not this, are the bound.
BACKSTOP_COUNTED_ROW_MS=30000

# Past-bound (32KB), one hook (pr-merge-cost.sh), armed for real and not.
# Measured 6 launches and 242 traced commands armed, 4 and 185 not.
CEILING_PAST_BOUND_LAUNCHES=9
CEILING_PAST_BOUND_TRACED=480

# gaia_verb_arm_view alone, 256KB, well past the bound: the length check must
# return before any walk. Measured 8 traced commands; the same payload walked,
# with GAIA_VERB_ARM_MAXIMUM_CHARACTERS raised past it, traces 210.
CEILING_VIEW_PAST_BOUND_TRACED=50

# gaia_verb_arm_view alone, 16KB, no hook process around it. Measured 205; the
# floor fails a call that never walked.
FLOOR_VIEW_16K_TRACED=100
CEILING_VIEW_16K_TRACED=600

# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------

@test "cost: gaia_verb_arm_view alone stays inside the span-skipping ceiling at 16KB" {
  local payload
  payload=$(build_armed_payload "gh pr merge 1" 16384)
  view_work_within "$payload" "gaia_verb_arm_view at 16KB" \
    "$FLOOR_VIEW_16K_TRACED" "$CEILING_VIEW_16K_TRACED"
}

@test "cost: a raw-matching payload's per-hook cost stays inside the span-skipping envelope, 200B through 16KB" {
  local payload_size payload
  build_counting_shims
  for payload_size in 200 2048 8192 16384; do
    payload=$(build_armed_payload "gh pr merge 1" "$payload_size")
    hook_work_within "$HOOKS_DIRECTORY/pr-merge-audit-check.sh" "$payload" "raw-matching size=$payload_size" \
      "$CEILING_ONE_HOOK_RAWMATCH_LAUNCHES" "$CEILING_ONE_HOOK_RAWMATCH_TRACED"
  done
}

@test "cost: a non-matching payload never pays the walk, 200B through 16KB" {
  local payload_size payload
  build_counting_shims
  for payload_size in 200 2048 8192 16384; do
    payload=$(build_nonmatch_payload "$payload_size")
    hook_work_within "$HOOKS_DIRECTORY/pr-merge-audit-check.sh" "$payload" "non-matching size=$payload_size" \
      "$CEILING_ONE_HOOK_NONMATCH_LAUNCHES" "$CEILING_ONE_HOOK_NONMATCH_TRACED"
  done
}

@test "cost: a payload past the character bound never pays the walk, so only the hook body's own cost is left" {
  # setup exports GAIA_USAGE_HOOKS_DISABLE, so usage-merge.sh exits before it
  # reads or writes anything and the armed path is the hook's own work alone.
  local hook="$HOOKS_DIRECTORY/pr-merge-cost.sh"
  local armed nonmatch
  armed=$(build_plain_armed_payload "gh pr merge 30 --squash" 32768)
  nonmatch=$(build_nonmatch_payload 32768)
  build_counting_shims

  hook_work_within "$hook" "$armed" "past-bound armed (32KB)" \
    "$CEILING_PAST_BOUND_LAUNCHES" "$CEILING_PAST_BOUND_TRACED"
  hook_work_within "$hook" "$nonmatch" "past-bound non-matching (32KB)" \
    "$CEILING_PAST_BOUND_LAUNCHES" "$CEILING_PAST_BOUND_TRACED"
}

@test "cost: gaia_verb_arm_view past the bound costs about what identity costs, not what a real walk costs" {
  local payload
  payload=$(build_armed_payload "gh pr merge 1" 262144)
  view_work_within "$payload" "gaia_verb_arm_view past bound (256KB)" \
    1 "$CEILING_VIEW_PAST_BOUND_TRACED"
}

# bats test_tags=whole-tree
@test "cost: every adopting hook processes one ordinary 200-byte git-commit tool call within budget" {
  local command_text
  command_text="git commit -m x $(head -c 180 < /dev/zero | tr '\0' 'y')"
  all_hooks_work_within "$command_text" "200B ordinary git commit" \
    "$CEILING_ALL_HOOKS_ORDINARY_LAUNCHES" "$CEILING_ALL_HOOKS_ORDINARY_TRACED"
}

# bats test_tags=whole-tree
@test "cost: every adopting hook processes one 16KB raw-matching gh-pr-merge tool call within budget" {
  local command_text
  command_text=$(build_armed_payload "gh pr merge 1" 16384)
  all_hooks_work_within "$command_text" "16KB raw-matching gh pr merge" \
    "$CEILING_ALL_HOOKS_RAWMATCH_LAUNCHES" "$CEILING_ALL_HOOKS_RAWMATCH_TRACED"
}

# The merge hook with the usage block live: a repo carrying the usage scripts,
# the seam unset, a cap of one second, and a `gh` whose `pr view` exits 1, so
# the row counts the work on the path that cannot confirm a merge (flush, failed read,
# pr-branch, render). The stub is local to this row and replaces the shared one
# only inside this test's own $REPO.
# Like the all-hooks rows it bounds the work by count, not time: 78 launches
# measured (git and jq most of them), with a flusher that does nothing, so the
# figure is the hook's own work and does not move with how far a background
# flush got. Ceiling 90, so a second render (21 launches) fails. The `sleep`
# launches are left out: they are the poll loops' 0.1s ticks, whose number grows
# with the time the background jobs take, so with load. The backstop catches a
# hang, and the row's second run bounds the cap.
CEILING_USAGE_MERGE_LAUNCHES=90

# bats test_tags=whole-tree
@test "cost: the merge hook with the usage block live bounds its launches when gh cannot answer" {
  local copied_file
  mkdir -p "$REPO/.claude/hooks/lib" "$REPO/.gaia/scripts"
  cp "$HOOKS_DIRECTORY/pr-merge-cost.sh" "$REPO/.claude/hooks/"
  for copied_file in verb-arming.sh verb-arming-walk.sh verb-arming-view.sh verb-arming-live-helpers.sh \
    verb-arming-live-view.sh repo-scope.sh repo-scope-segment.sh repo-scope-scan.sh repo-scope-home.sh \
    safe-read.sh hook-payload.sh audit-scope.sh; do
    cp "$HOOKS_DIRECTORY/lib/$copied_file" "$REPO/.claude/hooks/lib/"
  done
  for copied_file in "$HOOKS_DIRECTORY"/../../.gaia/scripts/usage*.sh "$HOOKS_DIRECTORY"/../../.gaia/scripts/token-pricing-lib.sh \
    "$HOOKS_DIRECTORY"/../../.gaia/scripts/main-root-lib.sh "$HOOKS_DIRECTORY"/../../.gaia/scripts/session-id-lib.sh "$HOOKS_DIRECTORY"/../../.gaia/scripts/effort-lib.sh \
    "$HOOKS_DIRECTORY"/../../.gaia/scripts/branch-name-lib.sh "$HOOKS_DIRECTORY"/../../.gaia/scripts/gh-repository-lib.sh; do
    cp "$copied_file" "$REPO/.gaia/scripts/"
  done
  cp "$HOOKS_DIRECTORY/../../.gaia/scripts/with-ledger-lock.sh" "$REPO/.gaia/scripts/"
  cp "$HOOKS_DIRECTORY/../../.gaia/scripts/exclusive-lock-lib.sh" "$REPO/.gaia/scripts/"
  printf '#!/usr/bin/env bash\nexit 1\n' >"$GH_BIN/gh"
  chmod +x "$GH_BIN/gh"

  unset GAIA_USAGE_HOOKS_DISABLE
  # The counted run's flusher does nothing: a real one runs behind the hook, so
  # the launches read at the hook's return would depend on how far it got. The
  # caps are far away, so a loaded run cuts nothing short either.
  printf '#!/usr/bin/env bash\nexit 0\n' >"$REPO/.gaia/scripts/usage-flush.sh"
  export GAIA_USAGE_MERGE_CAP_SECONDS=30 GAIA_USAGE_RENDER_CAP_SECONDS=30
  build_counting_shims || return 1
  count_hook_work "$REPO/.claude/hooks/pr-merge-cost.sh" "gh pr merge 30 --squash" || return 1
  local sleeps=0 launches
  [ ! -f "$COUNT_CALLS/sleep" ] || sleeps=$(( $(wc -c <"$COUNT_CALLS/sleep") ))
  launches=$(( REPLY_LAUNCHES - sleeps ))
  echo "pr-merge-cost.sh with the usage block live, gh failing, cap 1s: ${launches} launches besides ${sleeps} poll sleeps (ceiling ${CEILING_USAGE_MERGE_LAUNCHES}), ${REPLY_MS}ms (backstop ${BACKSTOP_COUNTED_ROW_MS}ms)" >&2
  [ -s "$COUNT_CALLS/jq" ] || { echo "the jq counter saw no call; the shims did not apply" >&2; return 1; }
  [ "$launches" -le "$CEILING_USAGE_MERGE_LAUNCHES" ] || return 1
  [ "$REPLY_MS" -le "$BACKSTOP_COUNTED_ROW_MS" ] || return 1

  # The cap, in a second run that is not counted: the flusher is a stand-in that
  # outlives it, so a hook still holding to the cap returns while the stand-in
  # runs, and one that waits for the flusher finds it gone. Only the first flush,
  # the merge block's, stands in; it records its pid first and execs its sleep,
  # so that pid stays its own.
  local payload_file waited=0
  export GAIA_USAGE_MERGE_CAP_SECONDS=1
  unset GAIA_USAGE_RENDER_CAP_SECONDS
  FLUSH_PID_FILE="$REPO/flush.pid"
  printf '#!/usr/bin/env bash\n[ -e "%s" ] && exit 0\nprintf "%%s\\n" "$$" >"%s"\nexec sleep 40\n' \
    "$FLUSH_PID_FILE" "$FLUSH_PID_FILE" >"$REPO/.gaia/scripts/usage-flush.sh"
  payload_file=$(json_envelope_for "gh pr merge 30 --squash")
  (cd "$REPO" && PATH="$GH_BIN:$PATH" GAIA_TALLY_PROJECTS_ROOT="$TALLY_ROOT" \
    bash "$REPO/.claude/hooks/pr-merge-cost.sh" <"$payload_file" >/dev/null 2>&1 3>&-) || return 1
  rm -f "$payload_file"
  while [ ! -s "$FLUSH_PID_FILE" ] && [ "$waited" -lt 100 ]; do
    sleep 0.1
    waited=$((waited + 1))
  done
  [ -s "$FLUSH_PID_FILE" ] || { echo "the flusher stand-in never started" >&2; return 1; }
  kill -0 "$(cat "$FLUSH_PID_FILE")" 2>/dev/null \
    || { echo "the flusher had ended when the hook returned: the hook waited for it past the cap" >&2; return 1; }
}
