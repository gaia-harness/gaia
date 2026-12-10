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
# The audit's own two reference points (plan-time directive, PERF-007): about
# 0.06s span-skipping against about 1.01s byte-walking, PER HOOK, at 16KB on
# stock bash 3.2. Every ceiling below is set against those two figures, not
# against this machine's numbers, so a shared runner being slow cannot red a
# ceiling and only losing the span-skip bound can. Each ceiling states its own
# headroom (over the measured figures above) and margin (below the 1.01s/hook
# byte-walk figure, scaled to how many hooks or how much size a given ceiling
# covers) in its own comment, per acceptance criterion 3.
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
  # ledger writes during timing. The seam keeps every existing row timing what
  # it timed before; the usage-merge row unsets it.
  export GAIA_USAGE_HOOKS_DISABLE=1
  HOOKS_DIRECTORY=$(cd "$BATS_TEST_DIRNAME/../../../.claude/hooks" && pwd)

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
  # make timing depend on however much real session history happens to be on
  # disk.
  TALLY_ROOT="$REPO/.tally-empty"
  mkdir -p "$TALLY_ROOT"
}

teardown() {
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

# ---------------------------------------------------------------------------
# Timing helpers
# ---------------------------------------------------------------------------

# Writes a PreToolUse Bash JSON envelope for CMD to a tmp file and prints its
# path. --rawfile keeps this argv-free for a 16-32KB payload, unlike --arg.
json_envelope_for() {
  local command_text="$1" command_file jsonfile
  command_file=$(mktemp)
  jsonfile=$(mktemp)
  printf '%s' "$command_text" > "$command_file"
  jq -n --rawfile command_text "$command_file" \
    '{tool_name:"Bash", tool_input:{command:$command_text}, tool_response:{stdout:"",stderr:"",interrupted:false}, hook_event_name:"PreToolUse", session_id:"cost-budget", stop_hook_active:false}' \
    > "$jsonfile"
  rm -f "$command_file"
  printf '%s' "$jsonfile"
}

# Runs HOOK against CMD's JSON envelope from $REPO, with the gh stub on PATH,
# and sets REPLY_MS to the elapsed wall time in milliseconds. Uses bash's own
# `time` reserved word plus TIMEFORMAT, a builtin with millisecond-plus
# resolution on every bash version: nothing here depends on a GNU-only or
# BSD-only `date` flag (acceptance criterion 5), unlike `date +%s%N` (GNU
# only) or `date -v`/`date -d` (BSD/GNU split).
time_hook_ms() {
  local hook="$1" command_text="$2" jsonfile elapsed_seconds
  jsonfile=$(json_envelope_for "$command_text")
  elapsed_seconds=$(
    cd "$REPO" || exit 1
    PATH="$GH_BIN:$PATH"
    export GAIA_TALLY_PROJECTS_ROOT="$TALLY_ROOT"
    # Pins the radix character bash writes %R with. Without it a comma locale
    # prints `0,904`, and a C-locale awk converts that -v assignment up to the
    # comma and stops, so the timing floors to whole seconds: a sub-second cost
    # reads 0 and every ceiling here greens for any cost at all.
    #
    # LC_ALL, not LC_NUMERIC, and the difference is not stylistic: LC_ALL
    # OVERRIDES every individual category, so setting LC_NUMERIC while an
    # ambient LC_ALL is exported does exactly nothing. That is the shape a
    # hostile runner actually arrives in, and it is the shape the weaker pin
    # silently fails to cover.
    #
    # The assignment is deliberately NOT exported, so its reach is this
    # subshell's own %R rendering and nothing else: the timed hook child below
    # still runs under the ambient locale, which is what keeps this timer
    # measuring the hook a real tool call would get rather than one run in a
    # locale no user has. What keeps that hook's own cost independent of the
    # locale is the libraries self-pinning LC_ALL=C around their hot scans and
    # restoring it, not this line, so do not read this pin as covering them.
    LC_ALL=C
    TIMEFORMAT='%R'
    { time bash "$hook" < "$jsonfile" >/dev/null 2>&1; } 2>&1
  )
  rm -f "$jsonfile"
  REPLY_MS=$(LC_ALL=C awk -v seconds="$elapsed_seconds" 'BEGIN{printf "%d", (seconds*1000)+0.5}')
  # Fail closed rather than let an unparseable timing read as a fast one.
  [ "$REPLY_MS" -gt 0 ] || return 1
}

# Same as gaia_verb_arm_view (loaded fresh each call), timed directly with no
# hook process around it. Isolates the walker's own cost from a hook's fixed
# per-process overhead (bash startup, jq parse, git calls).
#
# The payload reaches the child shell on a FILE, never in argv, for the same
# reason json_envelope_for feeds jq with --rawfile. Linux caps a SINGLE exec
# argument at MAX_ARG_STRLEN (32 pages, 128KB) independently of the much larger
# total ARG_MAX, so the 256KB past-bound payload makes the exec itself fail with
# "Argument list too long" (status 126) before the walker is ever called; macOS
# has no such per-argument cap, so an argv-passing version greens locally and
# reds only on CI. The read happens outside the timed region, so the file
# round-trip does not enter the measurement.
time_view_ms() {
  local text="$1" library_file walk elapsed_seconds textfile
  library_file=$(cd "$HOOKS_DIRECTORY/lib" && pwd)/verb-arming.sh
  walk=$(cd "$HOOKS_DIRECTORY/lib" && pwd)/verb-arming-walk.sh
  textfile=$(mktemp)
  printf '%s' "$text" > "$textfile"
  elapsed_seconds=$(bash -c '
    # Radix pin, for the reason time_hook_ms above gives.
    LC_ALL=C
    TIMEFORMAT="%R"
    . "$1"
    . "$2"
    # -d "" reads to NUL, i.e. the whole file, keeping the trailing newline a
    # $(<file) substitution would strip and with it the payload length the
    # bound is being measured against. Non-zero at EOF is expected.
    IFS= read -r -d "" _text < "$3" || :
    { time gaia_verb_arm_view "$_text" >/dev/null; } 2>&1
  ' _ "$library_file" "$walk" "$textfile")
  rm -f "$textfile"
  REPLY_MS=$(LC_ALL=C awk -v seconds="$elapsed_seconds" 'BEGIN{printf "%d", (seconds*1000)+0.5}')
  [ "$REPLY_MS" -gt 0 ] || return 1
}

# Puts a counting shim for every executable on PATH into COUNT_SHIMS: each
# launch appends one byte to COUNT_CALLS/<tool>, then execs the real tool.
# The shims run under the bash bats resolves, not /bin/sh, because
# count_hook_work exports SHELLOPTS=xtrace: macOS /bin/sh is bash 3.2, which
# imports that option but ignores BASH_XTRACEFD, so a /bin/sh shim would write
# its trace into the hook's stderr and change what a `2>&1` capture reads.
# BASH_XTRACEFD needs bash 4.1, so an older bash fails here rather than
# counting nothing.
build_counting_shims() {
  local shim_bash
  shim_bash=$(command -v bash)
  "$shim_bash" -c '[ "${BASH_VERSINFO[0]}" -gt 4 ] || { [ "${BASH_VERSINFO[0]}" -eq 4 ] && [ "${BASH_VERSINFO[1]}" -ge 1 ]; }' \
    || { echo "counting needs bash 4.1 or later on PATH (BASH_XTRACEFD); $shim_bash is older" >&2; return 1; }
  COUNT_SHIMS="$BATS_TEST_TMPDIR/count-shims"
  COUNT_CALLS="$BATS_TEST_TMPDIR/count-calls"
  mkdir -p "$COUNT_SHIMS" "$COUNT_CALLS"
  # In its own bash: bats traps every command, which makes this loop crawl.
  bash -c '
    IFS=:
    for directory in $PATH; do
      for real_tool in "$directory"/*; do
        tool="${real_tool##*/}"
        [ -f "$real_tool" ] && [ -x "$real_tool" ] && [ ! -e "$1/$tool" ] || continue
        printf "#!%s\nprintf x >>\"%s\"\nexec \"%s\" \"\$@\"\n" "$3" "$2/$tool" "$real_tool" >"$1/$tool"
      done
    done
    cd "$1" && printf "%s\0" * | xargs -0 chmod +x
  ' shim-every-tool "$COUNT_SHIMS" "$COUNT_CALLS" "$shim_bash"
}

# Runs HOOK against CMD's JSON envelope the way time_hook_ms does, with the
# counting shims on PATH and every bash in the run tracing to its own file
# descriptor, and sets three figures: REPLY_LAUNCHES, the executables the run
# launched, counted per tool in COUNT_CALLS; REPLY_TRACED, the shell commands
# every bash in the run executed, which is where the verb-arming walk spends
# its time, since it is pure shell and launches nothing; and REPLY_MS, the
# wall time, for a backstop only. Both counts are the same on a loaded machine
# as on an idle one, which a timing is not. Call build_counting_shims first.
count_hook_work() {
  local hook="$1" command_text="$2" jsonfile trace_file elapsed_seconds call_file
  jsonfile=$(json_envelope_for "$command_text")
  trace_file=$(mktemp)
  rm -f "${COUNT_CALLS:?}"/*
  elapsed_seconds=$(
    cd "$REPO" || exit 1
    PATH="$GH_BIN:$COUNT_SHIMS:$PATH"
    export GAIA_TALLY_PROJECTS_ROOT="$TALLY_ROOT"
    # Radix pin, for the reason time_hook_ms gives.
    LC_ALL=C
    TIMEFORMAT='%R'
    # SHELLOPTS in the environment turns xtrace on in every bash the hook
    # starts, and BASH_XTRACEFD keeps the trace off stderr, which the hooks
    # capture and read.
    { time env SHELLOPTS=xtrace BASH_XTRACEFD=7 PS4='+ ' bash "$hook" <"$jsonfile" >/dev/null 2>&1 7>"$trace_file"; } 2>&1
  )
  rm -f "$jsonfile"
  REPLY_MS=$(LC_ALL=C awk -v seconds="$elapsed_seconds" 'BEGIN{printf "%d", (seconds*1000)+0.5}')
  # Only lines that open a command: a traced value holding a newline continues
  # on lines of its own.
  REPLY_TRACED=$(grep -c '^+' "$trace_file" || true)
  rm -f "$trace_file"
  REPLY_LAUNCHES=0
  for call_file in "$COUNT_CALLS"/*; do
    [ -f "$call_file" ] || continue
    REPLY_LAUNCHES=$(( REPLY_LAUNCHES + $(wc -c <"$call_file") ))
  done
  [ "$REPLY_MS" -gt 0 ] || return 1
}

# all_hooks_work_within <command text> <label> <launch ceiling> <traced ceiling>:
# runs every adopting hook once on the command and holds the summed counts to
# the ceilings and the summed wall time to the backstop.
all_hooks_work_within() {
  local command_text="$1" label="$2" launch_ceiling="$3" traced_ceiling="$4"
  local launches=0 traced=0 total_ms=0 hook_name armed=0
  build_counting_shims || return 1
  while IFS= read -r hook_name; do
    count_hook_work "$HOOKS_DIRECTORY/$hook_name" "$command_text" || return 1
    echo "  $hook_name: ${REPLY_LAUNCHES} launches, ${REPLY_TRACED} traced commands, ${REPLY_MS}ms" >&2
    # Every hook launches at least its jq parse and traces its own lines, so a
    # zero means the shims or the trace did not apply, not a cheap hook.
    [ "$REPLY_LAUNCHES" -gt 0 ] && [ "$REPLY_TRACED" -gt 0 ] || { echo "$hook_name counted nothing" >&2; return 1; }
    launches=$(( launches + REPLY_LAUNCHES ))
    traced=$(( traced + REPLY_TRACED ))
    total_ms=$(( total_ms + REPLY_MS ))
    armed=$(( armed + 1 ))
  done < <(adopting_hooks)
  # A derivation that fails yields no hooks, and a loop over none of them sums
  # to zero, which sits under every ceiling.
  [ "$armed" -gt 0 ] || return 1
  echo "all-hooks total over ${armed} hooks, ${label}: ${launches} launches (ceiling ${launch_ceiling}), ${traced} traced commands (ceiling ${traced_ceiling}), ${total_ms}ms (backstop ${BACKSTOP_COUNTED_ROW_MS}ms)" >&2
  [ "$launches" -le "$launch_ceiling" ] || return 1
  [ "$traced" -le "$traced_ceiling" ] || return 1
  [ "$total_ms" -le "$BACKSTOP_COUNTED_ROW_MS" ]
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
# Ceilings. Each states its measured baseline, its headroom over that
# baseline, and its margin below the audit's ~1.01s-per-hook byte-walking
# figure (scaled per ceiling), per acceptance criterion 3.
# ---------------------------------------------------------------------------

# One hook, raw-matching heredoc payload, up to 16KB. Measured max ~38ms.
# Headroom: 300/38 ~= 7.9x. Margin below the 1010ms byte-walk failure mode:
# 1010/300 ~= 3.4x.
CEILING_ONE_HOOK_RAWMATCH_MS=300

# One hook, non-matching payload, any size: the raw match never hits, so
# this should stay near baseline (~16-21ms measured) regardless of size.
# Headroom: 150/21 ~= 7.1x. Margin below the failure this catches (the
# raw-match gate breaking so a non-matching payload takes the armed path
# instead, which for several hooks is a >1s cost class, not just the 1010ms
# byte-walk figure): 1010/150 ~= 6.7x, conservatively.
CEILING_ONE_HOOK_NONMATCH_MS=150

# Every adopting hook, one tool call: these rows bound the work, not the
# time. The sum of a hook process's wall time measured the machine's load as
# much as the hooks, and failed under parallel runs with nothing wrong. They
# count instead what that time is spent on, which no load changes: the
# executables the hooks launch, a hook's fixed cost, and the shell commands
# they run, where the walk spends its time.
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

# Past-bound (32KB), one hook (pr-merge-cost.sh), armed for real: the walker's
# length check must short-circuit before it does any real work. What is left
# is hook-body cost, not walk cost: measured ~39-43ms across six runs against
# ~28-32ms for an unmatched payload, the gap being the armed path's own work
# (it launches usage-merge.sh, which exits at once under the disable seam).
# Headroom: 300/43 ~= 7.0x. Margin below a conservative doubling of the 16KB
# byte-walk figure for a 32KB unbounded walk (2020ms): 2020/300 ~= 6.7x.
CEILING_PAST_BOUND_MS=300

# gaia_verb_arm_view alone, 256KB, well past the bound: the length check must
# short-circuit before any real work, so this should cost about what the
# 16KB view call costs (measured ~6-21ms), not what actually walking 256KB
# costs. A 256KB single-heredoc payload is chosen (rather than the smaller
# 32KB above) because the separation is what makes this ceiling ROBUST rather
# than borderline: measured identity cost at this size is ~6-21ms, while
# measured real-walk cost at this size (GAIA_VERB_ARM_MAXIMUM_CHARACTERS raised past
# it) is ~760ms on bash 3.2 -- a ~36x gap, wide enough that ordinary run-to-
# run jitter cannot cross it by accident. Headroom: 150/21 ~= 7.1x. Margin
# below the measured real-walk failure mode (760ms): 760/150 ~= 5.1x. This is
# the ceiling that demonstrably reds when GAIA_VERB_ARM_MAXIMUM_CHARACTERS is removed
# or raised past this payload's size (see the plan's red-first discipline;
# proven by hand, not committed as a self-mutating test).
CEILING_VIEW_PAST_BOUND_MS=150

# gaia_verb_arm_view alone, 16KB, no hook process around it. Measured
# ~8-12ms on bash 3.2. Headroom: 100/12 ~= 8.3x. Margin below 1010ms:
# 1010/100 = 10.1x.
CEILING_VIEW_16K_MS=100

# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------

@test "cost: gaia_verb_arm_view alone stays inside the span-skipping ceiling at 16KB" {
  local payload
  payload=$(build_armed_payload "gh pr merge 1" 16384)
  time_view_ms "$payload"
  echo "gaia_verb_arm_view at 16KB: ${REPLY_MS}ms (ceiling ${CEILING_VIEW_16K_MS}ms)" >&2
  [ "$REPLY_MS" -le "$CEILING_VIEW_16K_MS" ]
}

@test "cost: a raw-matching payload's per-hook cost stays inside the span-skipping envelope, 200B through 16KB" {
  local payload_size payload
  for payload_size in 200 2048 8192 16384; do
    payload=$(build_armed_payload "gh pr merge 1" "$payload_size")
    time_hook_ms "$HOOKS_DIRECTORY/pr-merge-audit-check.sh" "$payload"
    echo "raw-matching size=$payload_size: ${REPLY_MS}ms (ceiling ${CEILING_ONE_HOOK_RAWMATCH_MS}ms)" >&2
    [ "$REPLY_MS" -le "$CEILING_ONE_HOOK_RAWMATCH_MS" ]
  done
}

@test "cost: a non-matching payload never pays the walk, 200B through 16KB" {
  local payload_size payload
  for payload_size in 200 2048 8192 16384; do
    payload=$(build_nonmatch_payload "$payload_size")
    time_hook_ms "$HOOKS_DIRECTORY/pr-merge-audit-check.sh" "$payload"
    echo "non-matching size=$payload_size: ${REPLY_MS}ms (ceiling ${CEILING_ONE_HOOK_NONMATCH_MS}ms)" >&2
    [ "$REPLY_MS" -le "$CEILING_ONE_HOOK_NONMATCH_MS" ]
  done
}

@test "cost: a payload past the character bound never pays the walk, so only the hook body's own cost is left" {
  # setup exports GAIA_USAGE_HOOKS_DISABLE, so usage-merge.sh exits before it
  # reads or writes anything and the armed path is the hook's own work alone.
  local hook="$HOOKS_DIRECTORY/pr-merge-cost.sh"
  local armed nonmatch
  armed=$(build_plain_armed_payload "gh pr merge 30 --squash" 32768)
  nonmatch=$(build_nonmatch_payload 32768)

  time_hook_ms "$hook" "$armed"
  local armed_ms="$REPLY_MS"
  time_hook_ms "$hook" "$nonmatch"
  local nonmatch_ms="$REPLY_MS"

  echo "past-bound armed (32KB): ${armed_ms}ms; non-matching (32KB): ${nonmatch_ms}ms (ceiling ${CEILING_PAST_BOUND_MS}ms)" >&2
  [ "$armed_ms" -le "$CEILING_PAST_BOUND_MS" ]
  [ "$nonmatch_ms" -le "$CEILING_PAST_BOUND_MS" ]
}

@test "cost: gaia_verb_arm_view past the bound costs about what identity costs, not what a real walk costs" {
  # 256KB, not 32KB: see CEILING_VIEW_PAST_BOUND_MS's comment for why the
  # larger size is what makes this assertion able to actually red rather
  # than merely pass.
  local payload
  payload=$(build_armed_payload "gh pr merge 1" 262144)
  time_view_ms "$payload"
  echo "gaia_verb_arm_view past bound (256KB): ${REPLY_MS}ms (ceiling ${CEILING_VIEW_PAST_BOUND_MS}ms)" >&2
  [ "$REPLY_MS" -le "$CEILING_VIEW_PAST_BOUND_MS" ]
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
# Measured ~550-620ms over four runs on the maintainer machine; that is the
# fixed cost of the flusher, the pr-branch lookup, and the render, none of which
# waits on the cap here because nothing is slow. Like the all-hooks rows it
# bounds that work by count, not time: 100 launches measured (git and jq most
# of them, the same whether or not the flusher outlives the cap). Ceiling 115,
# so a second render (21 launches) fails. The `sleep` launches are left out:
# they are the poll loops' 0.1s ticks, whose number grows with the time the
# background jobs take, so with load; the caps bound them, and
# usage-merge.bats tests the caps. The backstop catches a hang.
CEILING_USAGE_MERGE_LAUNCHES=115

# bats test_tags=whole-tree
@test "cost: the merge hook with the usage block live bounds its launches when gh cannot answer" {
  local copied_file
  mkdir -p "$REPO/.claude/hooks/lib" "$REPO/.gaia/scripts"
  cp "$HOOKS_DIRECTORY/pr-merge-cost.sh" "$REPO/.claude/hooks/"
  for copied_file in verb-arming.sh verb-arming-walk.sh verb-arming-view.sh verb-arming-live-helpers.sh \
    verb-arming-live-view.sh repo-scope.sh repo-scope-segment.sh repo-scope-scan.sh repo-scope-home.sh \
    hook-payload.sh audit-scope.sh; do
    cp "$HOOKS_DIRECTORY/lib/$copied_file" "$REPO/.claude/hooks/lib/"
  done
  for copied_file in "$HOOKS_DIRECTORY"/../../.gaia/scripts/usage*.sh "$HOOKS_DIRECTORY"/../../.gaia/scripts/token-pricing-lib.sh \
    "$HOOKS_DIRECTORY"/../../.gaia/scripts/main-root-lib.sh "$HOOKS_DIRECTORY"/../../.gaia/scripts/context-checkpoint-lib.sh \
    "$HOOKS_DIRECTORY"/../../.gaia/scripts/branch-name-lib.sh; do
    cp "$copied_file" "$REPO/.gaia/scripts/"
  done
  cp "$HOOKS_DIRECTORY/../../.gaia/scripts/with-ledger-lock.sh" "$REPO/.gaia/scripts/"
  cp "$HOOKS_DIRECTORY/../../.gaia/scripts/exclusive-lock-lib.sh" "$REPO/.gaia/scripts/"
  printf '#!/usr/bin/env bash\nexit 1\n' >"$GH_BIN/gh"
  chmod +x "$GH_BIN/gh"

  unset GAIA_USAGE_HOOKS_DISABLE
  export GAIA_USAGE_MERGE_CAP_SECONDS=1
  build_counting_shims || return 1
  count_hook_work "$REPO/.claude/hooks/pr-merge-cost.sh" "gh pr merge 30 --squash" || return 1
  local sleeps=0 launches
  [ ! -f "$COUNT_CALLS/sleep" ] || sleeps=$(( $(wc -c <"$COUNT_CALLS/sleep") ))
  launches=$(( REPLY_LAUNCHES - sleeps ))
  echo "pr-merge-cost.sh with the usage block live, gh failing, cap 1s: ${launches} launches besides ${sleeps} poll sleeps (ceiling ${CEILING_USAGE_MERGE_LAUNCHES}), ${REPLY_MS}ms (backstop ${BACKSTOP_COUNTED_ROW_MS}ms)" >&2
  [ -s "$COUNT_CALLS/jq" ] || { echo "the jq counter saw no call; the shims did not apply" >&2; return 1; }
  [ "$launches" -le "$CEILING_USAGE_MERGE_LAUNCHES" ] || return 1
  [ "$REPLY_MS" -le "$BACKSTOP_COUNTED_ROW_MS" ]
}
