# shellcheck shell=bash
# File-wide: the REPLY_ and COUNT_ variables are read by the sourcing suite, and
# the REPO, GH_BIN, TALLY_ROOT, HOOKS_DIRECTORY and BACKSTOP_ ones are set by it.
# shellcheck disable=SC2034,SC2154,SC2016
#
# Counted-work helpers for .gaia/tests/hooks/verb-arming-cost.bats: how many
# executables a run launches and how many shell commands it executes, both the
# same on a loaded machine as on an idle one, which a timing is not. Defines
# functions only. autonomy-gate-work.sh also sources it, for the bash floor.
#
# Maintainer-only: .gaia/tests is release-excluded wholesale.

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

# bash_traces_to_descriptor <bash>: BASH_XTRACEFD needs bash 4.1, so an older
# bash fails here rather than counting nothing.
bash_traces_to_descriptor() {
  "$1" -c '[ "${BASH_VERSINFO[0]}" -gt 4 ] || { [ "${BASH_VERSINFO[0]}" -eq 4 ] && [ "${BASH_VERSINFO[1]}" -ge 1 ]; }' \
    || { echo "counting needs bash 4.1 or later on PATH (BASH_XTRACEFD); $1 is older" >&2; return 1; }
}

# milliseconds_of <seconds>: bash's %R figure as whole milliseconds.
milliseconds_of() {
  LC_ALL=C awk -v seconds="$1" 'BEGIN{printf "%d", (seconds*1000)+0.5}'
}

# Puts a counting shim for every executable on PATH into COUNT_SHIMS: each
# launch appends one byte to COUNT_CALLS/<tool>, then execs the real tool.
# The shims run under the bash bats resolves, not /bin/sh, because
# count_hook_work exports SHELLOPTS=xtrace: macOS /bin/sh is bash 3.2, which
# imports that option but ignores BASH_XTRACEFD, so a /bin/sh shim would write
# its trace into the hook's stderr and change what a `2>&1` capture reads.
build_counting_shims() {
  local shim_bash
  shim_bash=$(command -v bash)
  bash_traces_to_descriptor "$shim_bash" || return 1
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

# Runs HOOK against CMD's JSON envelope from $REPO, with the gh stub and the
# counting shims on PATH and every bash in the run tracing to its own file
# descriptor, and sets three figures: REPLY_LAUNCHES, the executables the run
# launched, counted per tool in COUNT_CALLS; REPLY_TRACED, the shell commands
# every bash in the run executed, which is where the verb-arming walk spends
# its time, since it is pure shell and launches nothing; and REPLY_MS, the
# wall time, for a backstop only. Call build_counting_shims first.
count_hook_work() {
  local hook="$1" command_text="$2" jsonfile trace_file elapsed_seconds call_file
  jsonfile=$(json_envelope_for "$command_text")
  trace_file=$(mktemp)
  rm -f "${COUNT_CALLS:?}"/*
  elapsed_seconds=$(
    cd "$REPO" || exit 1
    PATH="$GH_BIN:$COUNT_SHIMS:$PATH"
    export GAIA_TALLY_PROJECTS_ROOT="$TALLY_ROOT"
    # Pins the radix character bash writes %R with: a comma locale prints
    # `0,904`, which a C-locale awk reads as 0. LC_ALL, not LC_NUMERIC, since an
    # ambient LC_ALL overrides every category. Not exported here, so the hook
    # runs under the ambient locale unless LC_ALL is already exported: an
    # assignment keeps the export attribute, and C then reaches the hook too.
    LC_ALL=C
    TIMEFORMAT='%R'
    # SHELLOPTS in the environment turns xtrace on in every bash the hook
    # starts, and BASH_XTRACEFD keeps the trace off stderr, which the hooks
    # capture and read.
    { time env SHELLOPTS=xtrace BASH_XTRACEFD=7 PS4='+ ' bash "$hook" <"$jsonfile" >/dev/null 2>&1 7>"$trace_file"; } 2>&1
  )
  rm -f "$jsonfile"
  REPLY_MS=$(milliseconds_of "$elapsed_seconds")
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

# hook_work_within <hook> <command text> <label> <launch ceiling> <traced ceiling>:
# one hook's counts held to the ceilings and its wall time to the backstop.
# Call build_counting_shims first.
hook_work_within() {
  count_hook_work "$1" "$2" || return 1
  echo "$3: ${REPLY_LAUNCHES} launches (ceiling $4), ${REPLY_TRACED} traced commands (ceiling $5), ${REPLY_MS}ms" >&2
  # A zero means the shims or the trace did not apply, not a cheap hook.
  [ "$REPLY_LAUNCHES" -gt 0 ] && [ "$REPLY_TRACED" -gt 0 ] || return 1
  [ "$REPLY_LAUNCHES" -le "$4" ] || return 1
  [ "$REPLY_TRACED" -le "$5" ] || return 1
  [ "$REPLY_MS" -le "$BACKSTOP_COUNTED_ROW_MS" ]
}

# count_view_work <text>: runs gaia_verb_arm_view on <text> with no hook process
# around it, and sets REPLY_TRACED, the shell commands the call executed, and
# REPLY_MS, for a backstop only. The text reaches the child on a file, never in
# argv: Linux caps a single exec argument at 128KB, below the largest payload.
count_view_work() {
  local text="$1" text_file trace_file elapsed_seconds
  bash_traces_to_descriptor "$(command -v bash)" || return 1
  text_file=$(mktemp)
  trace_file=$(mktemp)
  printf '%s' "$text" > "$text_file"
  elapsed_seconds=$(bash -c '
    # Radix pin, for the reason count_hook_work gives.
    LC_ALL=C
    TIMEFORMAT="%R"
    . "$1/verb-arming.sh"
    . "$1/verb-arming-walk.sh"
    # -d "" reads to NUL, i.e. the whole file, keeping the trailing newline the
    # length bound is measured against. Non-zero at EOF is expected.
    IFS= read -r -d "" _text < "$2" || :
    BASH_XTRACEFD=7
    PS4="+ "
    { time { set -x; gaia_verb_arm_view "$_text" >/dev/null; set +x; }; } 2>&1
  ' _ "$HOOKS_DIRECTORY/lib" "$text_file" 7>"$trace_file")
  REPLY_MS=$(milliseconds_of "$elapsed_seconds")
  REPLY_TRACED=$(grep -c '^+' "$trace_file" || true)
  rm -f "$text_file" "$trace_file"
}

# view_work_within <text> <label> <floor> <traced ceiling>: the view's count at
# or above <floor>, so a call that never ran fails, and at most the ceiling.
view_work_within() {
  count_view_work "$1" || return 1
  echo "$2: ${REPLY_TRACED} traced commands (floor $3, ceiling $4), ${REPLY_MS}ms" >&2
  [ "$REPLY_TRACED" -ge "$3" ] || return 1
  [ "$REPLY_TRACED" -le "$4" ] || return 1
  [ "$REPLY_MS" -le "$BACKSTOP_COUNTED_ROW_MS" ]
}

# all_hooks_work_within <command text> <label> <launch ceiling> <traced ceiling>:
# runs every hook the suite's adopting_hooks lists once on the command and
# holds the summed counts to the ceilings and the summed wall time to the
# backstop.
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
