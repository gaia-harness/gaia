# shellcheck shell=bash
# File-wide: the runner's globals are assigned and read in the runner.
# shellcheck disable=SC2154,SC2034
#
# Private to .gaia/tests/verify-harness.sh: collects the fields of the run
# record the runner assembles (verify-run-record.jq shapes it) and appends to
# <main-root>/.gaia/local/protected/verify-runs/runs.jsonl for each branch and
# round run. Nothing here assembles or writes a record. Defines functions only.
# Every collector prints an empty reading rather than failing, so a host without
# a tool records null for that field and the run itself is never affected.
#
# Maintainer-only: .gaia/tests is release-excluded wholesale.

# The 1-minute load average moves slowly, so a sample every 30 seconds shows
# the load a run met without the sampler's own ps adding to it.
verify_sampler_interval_seconds=30

# verify_now: wall-clock seconds, fractional where the shell offers it (bash 5's
# EPOCHREALTIME; its separator follows the locale, so a comma is normalized).
verify_now() {
  if [ -n "${EPOCHREALTIME:-}" ]; then
    printf '%s\n' "${EPOCHREALTIME/,/.}"
  else
    date +%s
  fi
}

# verify_seconds_since <start>: seconds from <start> (a verify_now reading) to now.
verify_seconds_since() {
  awk -v start="$1" -v now="$(verify_now)" 'BEGIN { printf "%.3f\n", now - start }'
}

# verify_children_cpu: set verify_children_cpu_reading to "<user> <system>",
# the CPU seconds of this shell's waited-for children, from the `times`
# builtin's second line; empty when unreadable. `times` reports the process it
# runs in, so a caller must never run this in a command substitution (the
# fork would read its own zeroed counters), and it writes to a file for the
# same reason.
verify_children_cpu() {
  local times_file="$run_temporary_directory/times"
  verify_children_cpu_reading=""
  times >"$times_file" 2>/dev/null || return 0
  verify_children_cpu_reading="$(awk 'NR == 2 {
    for (field = 1; field <= 2; field++) {
      value = $field; gsub(",", ".", value); split(value, parts, "m"); sub("s", "", parts[2])
      printf "%s%.3f", (field == 1 ? "" : " "), parts[1] * 60 + parts[2]
    }
    print ""
  }' "$times_file" 2>/dev/null)"
}

# verify_step_begin: mark the start of a check's step.
verify_step_begin() {
  verify_step_start="$(verify_now)"
  [ -n "${verify_first_step_start:-}" ] || verify_first_step_start="$verify_step_start"
  verify_children_cpu
  verify_step_cpu_before="$verify_children_cpu_reading"
}

# verify_step_end <name> <result> [<base worktree seconds> <base run seconds> <reproduced: true|false>]
# Appends the step's tab-separated row; the CPU figures are the children's
# CPU spent since verify_step_begin. A skipped step has no begin and no timing.
verify_step_end() {
  local seconds="" cpu_after="" cpu_user="" cpu_system=""
  if [ "$2" != skipped ]; then
    seconds="$(verify_seconds_since "$verify_step_start")"
    verify_children_cpu
    cpu_after="$verify_children_cpu_reading"
    if [ -n "$verify_step_cpu_before" ] && [ -n "$cpu_after" ]; then
      cpu_user="$(awk -v before="${verify_step_cpu_before% *}" -v after="${cpu_after% *}" 'BEGIN { printf "%.3f", after - before }')"
      cpu_system="$(awk -v before="${verify_step_cpu_before#* }" -v after="${cpu_after#* }" 'BEGIN { printf "%.3f", after - before }')"
    fi
  fi
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$1" "$2" "$seconds" "$cpu_user" "$cpu_system" \
    "${3:-}" "${4:-}" "${5:-}" >>"$verify_steps_file" 2>/dev/null
}

# verify_load_average: the 1-minute load average (/proc/loadavg on Linux,
# sysctl vm.loadavg on macOS and the BSDs).
verify_load_average() {
  local reading="" rest
  if [ -r /proc/loadavg ]; then
    read -r reading rest </proc/loadavg
  else
    reading="$(sysctl -n vm.loadavg 2>/dev/null | tr -d '{}' | awk '{ print $1 }')"
  fi
  case "$reading" in
    '' | *[!0-9.]*) ;;
    *) printf '%s\n' "$reading" ;;
  esac
}

# verify_swapouts: the host's cumulative swap-out count (Linux pswpout,
# macOS vm_stat Swapouts).
verify_swapouts() {
  if [ -r /proc/vmstat ]; then
    awk '$1 == "pswpout" { print $2 }' /proc/vmstat 2>/dev/null
  elif command -v vm_stat >/dev/null 2>&1; then
    vm_stat 2>/dev/null | awk -F: '/^Swapouts/ { gsub(/[ .]/, "", $2); print $2 }'
  fi
}

# verify_count_heavy_runs <runner pid>: "<verify-harness>\t<audit run>\t<bats5>",
# the other heavy runs on the host. A run is matched by its interpreter and
# argument shape, so an editor, a grep or a suite that merely names one of these
# files is not counted. The runner's ancestors (a pre-push hook, the audit run
# that started a round) and descendants are its own and never counted. A process
# whose parent matches the same kind is that run's own subshell, so each run
# counts once.
verify_count_heavy_runs() {
  ps -A -o pid= -o ppid= -o command= 2>/dev/null | awk -v self="$1" '
    # A script path is relative, or absolute and then possibly holding spaces.
    function kind(text,    bash_runs, node_runs, path) {
      bash_runs = "^ *([^ ]*/)?bash "
      node_runs = "^ *([^ ]*/)?node "
      path = "([^ ]*/|/.*/)?"
      if (text ~ (bash_runs path "verify-harness[.]sh (branch|round|push)( |$)")) return 1
      if (text ~ (node_runs path "gaia(-maintainer)? audit run( |$)")) return 2
      if (text ~ (bash_runs path "bats5[.]sh( |$)")) return 3
      return 0
    }
    { pid = $1; parent[pid] = $2; $1 = ""; $2 = ""; kinds[pid] = kind($0); order[++count] = pid }
    END {
      own[self] = 1
      ancestor = self
      while ((ancestor in parent) && parent[ancestor] > 1 && !(parent[ancestor] in own)) {
        ancestor = parent[ancestor]
        own[ancestor] = 1
      }
      descendants[self] = 1
      changed = 1
      while (changed) {
        changed = 0
        for (index_number = 1; index_number <= count; index_number++) {
          pid = order[index_number]
          if (!(pid in descendants) && (parent[pid] in descendants)) { descendants[pid] = 1; changed = 1 }
        }
      }
      for (index_number = 1; index_number <= count; index_number++) {
        pid = order[index_number]
        if ((pid in own) || (pid in descendants) || kinds[pid] == 0) continue
        if ((parent[pid] in kinds) && kinds[parent[pid]] == kinds[pid]) continue
        totals[kinds[pid]]++
      }
      # No rows means ps could not be read, which is not "no other run".
      if (count > 0) printf "%d\t%d\t%d\n", totals[1], totals[2], totals[3]
    }'
}

# verify_start_sampler <samples file> <runner pid>: one background sampler
# appending "<load>\t<heavy-run counts>" every interval. It exits on TERM
# (taking its sleep with it) and, within a second, on its own once the runner is
# gone, so a runner killed past its EXIT trap leaves nothing behind: it sleeps
# one second at a time and checks the runner between sleeps. Its output goes to
# /dev/null: an inherited stdout would hold a caller's capture open until it
# exited.
verify_start_sampler() {
  local samples_file="$1" runner_pid="$2"
  (
    sampler_sleep_pid=""
    trap '[ -n "$sampler_sleep_pid" ] && kill "$sampler_sleep_pid" 2>/dev/null; exit 0' TERM
    slept_seconds=0
    while kill -0 "$runner_pid" 2>/dev/null; do
      sleep 1 &
      sampler_sleep_pid=$!
      wait "$sampler_sleep_pid"
      kill -0 "$runner_pid" 2>/dev/null || break
      slept_seconds=$((slept_seconds + 1))
      [ "$slept_seconds" -ge "$verify_sampler_interval_seconds" ] || continue
      slept_seconds=0
      printf '%s\t%s\n' "$(verify_load_average)" "$(verify_count_heavy_runs "$runner_pid")" >>"$samples_file"
    done
  ) </dev/null >/dev/null 2>&1 &
  verify_sampler_pid=$!
}

verify_stop_sampler() {
  [ -n "${verify_sampler_pid:-}" ] || return 0
  kill -TERM "$verify_sampler_pid" 2>/dev/null
  wait "$verify_sampler_pid" 2>/dev/null
  verify_sampler_pid=""
}

# verify_collect_tool_versions: set verify_<tool>_version for each tool whose
# version decides how long the steps take; empty when it cannot be read.
verify_collect_tool_versions() {
  verify_shellcheck_version="$(shellcheck --version 2>/dev/null | awk '$1 == "version:" { print $2 }')"
  verify_node_version="$(node --version 2>/dev/null | head -n 1)"
  verify_jq_version="$(jq --version 2>/dev/null | head -n 1)"
  verify_git_version="$(git --version 2>/dev/null | head -n 1)"
  verify_rsync_version="$(rsync --version 2>/dev/null | head -n 1)"
}
