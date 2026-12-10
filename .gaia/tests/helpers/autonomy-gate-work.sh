# shellcheck shell=bash
# File-wide: HOOK and MAIN are set by the sourcing suite, and the single-quoted
# text is the child shell's program.
# shellcheck disable=SC2154,SC2016
#
# Counted-work helpers for .gaia/tests/hooks/autonomy-gate.bats. Sources
# work-count.sh for its bash floor, and defines functions and one constant only.
#
# The long-command tests bound the gate's work, not its time: a wall-clock bound
# failed under parallel machine load with nothing wrong. The expansion and the
# whole-text reading are pure shell, so the count is the shell commands
# gaia_autonomy_bash_gate executes, which no load changes. The gate runs in a
# bash of its own rather than through the hook, because the hook kills its scan
# at a deadline: a runaway scan cut short there would count no more than a sound
# one. The predicate never matches, so no deny ends the scan early and the count
# covers the gate's whole reading.
#
# Each ceiling sits at about twice the count the test prints on bash 5.3
# (macOS): room for ordinary gate edits and another bash's tracing, while a cap
# the gate stops checking multiplies the count several times over or runs into
# the backstop. Each count must also reach a quarter of its ceiling, half the
# measured figure, so a gate that never ran or stopped short fails.
#
# Maintainer-only: .gaia/tests is release-excluded wholesale.

# shellcheck source=work-count.sh
. "${BASH_SOURCE[0]%/*}/work-count.sh"

# GATE_BACKSTOP_SECONDS kills a counted run that hangs; it sits far above a
# loaded run because the count, not this, is the bound. A traced run of the
# larger cases takes tens of seconds on an idle machine.
GATE_BACKSTOP_SECONDS=300

# cap_work_ceiling <cap>: the work ceiling for padded_past_cap's <cap> case.
cap_work_ceiling() {
  case "$1" in
    bound-values) echo 64000 ;;
    combinations) echo 18000 ;;
    characters) echo 109000 ;;
    work-budget) echo 137000 ;;
    work-budget-empty) echo 256000 ;;
    expanded-command) echo 202000 ;;
    *) return 1 ;;
  esac
}

# gate_work_within <command> <ceiling>: run the gate of the hook under test
# (its libraries beside it) on <command> from the main checkout, counting each
# command it executes, and pass when the gate was defined, finished inside the
# backstop, and traced at least a quarter of <ceiling> and at most <ceiling>.
# The trace is counted as it arrives, through a pipe: kept as a file it reaches
# hundreds of MB on the larger cases. BASH_XTRACEFD keeps the trace off stderr
# and needs bash 4.1; an older bash fails here, saying so.
gate_work_within() {
  local library="${HOOK%/*}/lib" trace_pipe="$BATS_TEST_TMPDIR/gate-trace" count_file="$BATS_TEST_TMPDIR/gate-count"
  local counter_process gate_process watchdog_process gate_status=0 traced
  bash_traces_to_descriptor "$(command -v bash)" || return 1
  rm -f "$trace_pipe"
  mkfifo "$trace_pipe" || return 1
  # Only lines that open a command: a traced value holding a newline continues
  # on lines of its own.
  grep -c '^+' <"$trace_pipe" >"$count_file" 3>&- &
  counter_process=$!
  # The pipe's write end opens on the subshell, so the counter reaches its end
  # even when the gate never starts.
  (
    cd "$MAIN" || exit 1
    exec bash -c '
      library="$1"
      . "$library/audit-loop-write-scan.sh" || exit 90
      . "$library/bash-write-target.sh" || exit 90
      . "$library/autonomy-statements.sh" || exit 90
      . "$library/autonomy-assignments.sh" || exit 90
      declare -F gaia_autonomy_bash_gate >/dev/null || exit 90
      never_protected() { return 1; }
      BASH_XTRACEFD=7
      PS4="+ "
      set -x
      gaia_autonomy_bash_gate "$2" never_protected true true
    ' count-gate "$library" "$1" >/dev/null 2>&1
  ) 7>"$trace_pipe" &
  gate_process=$!
  # The watchdog closes bats' fd 3 and takes its sleep down with it: an orphaned
  # sleep holding fd 3 keeps the suite from finishing.
  (
    sleep "$GATE_BACKSTOP_SECONDS" &
    sleep_process=$!
    trap 'kill "$sleep_process" 2>/dev/null; exit 0' TERM
    # The counter too: a subshell the gate left running holds the pipe open.
    wait "$sleep_process" && kill "$gate_process" "$counter_process" 2>/dev/null
  ) >/dev/null 2>&1 </dev/null 3>&- &
  watchdog_process=$!
  wait "$gate_process" || gate_status=$?
  wait "$counter_process" || true
  kill "$watchdog_process" 2>/dev/null || true
  traced=$(cat "$count_file")
  echo "gate traced ${traced} commands (floor $(($2 / 4)), ceiling $2), exit ${gate_status}" >&2
  # 90 is a gate that did not load, 127 one that could not be run, and 128 or
  # more the watchdog's kill past the backstop.
  [ "$gate_status" -ne 90 ] && [ "$gate_status" -ne 127 ] && [ "$gate_status" -lt 128 ] || return 1
  [ "$traced" -ge "$(($2 / 4))" ] || return 1
  [ "$traced" -le "$2" ]
}
