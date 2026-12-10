#!/usr/bin/env bats
#
# Tests for the run record .gaia/tests/verify-harness.sh appends for every
# branch and round run: one JSON line per run, whatever the run's ending,
# written from the EXIT trap to the main checkout's verify-runs file, with a
# background load sampler that never outlives the run, and a write failure
# that never changes the run's exit status. Fixtures come from
# .gaia/tests/lib/helpers/verify-harness-fixture.sh; the fixture is its own
# main checkout, so the record lands at $VHF_RUNS.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/lib/verify-harness-run-record.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/lib/helpers/verify-harness-fixture.sh"
  command -v jq >/dev/null || skip "jq not installed"
}

# record_count_is <n>: the run record file holds exactly <n> lines, each JSON.
record_count_is() {
  local line_count
  line_count="$(wc -l <"$VHF_RUNS" 2>/dev/null | tr -d ' ')"
  [ "${line_count:-0}" -eq "$1" ] || { printf 'expected %s record lines, found %s\n' "$1" "${line_count:-0}" >&2; cat "$VHF_RUNS" >&2; return 1; }
  jq -e . "$VHF_RUNS" >/dev/null
}

# last_record_has <jq expression>: the newest record satisfies the expression.
last_record_has() {
  tail -n 1 "$VHF_RUNS" | jq -e "$1" >/dev/null && return 0
  printf 'the last record fails: %s\n' "$1" >&2
  tail -n 1 "$VHF_RUNS" | jq . >&2
  return 1
}

# A timed step: named, with a result, wall-clock and children CPU seconds.
timed_step='(.seconds | type) == "number" and (.cpu_user_seconds | type) == "number" and (.cpu_system_seconds | type) == "number"'

# process_snapshot: "<pid> <ppid> <command>" for every process.
process_snapshot() {
  ps -A -o pid= -o ppid= -o command=
}

# One fixture for every case, in this order: a passing branch run, a failing
# one, a refusal on a dirty tree, then a round run killed while its last check
# blocks. Each case appends exactly one line.
@test "a passing, failing, refused and killed run each append one record with its verdict and steps, and leave no sampler behind" {
  fixture
  local head_sha merge_base ready_file="$BATS_TEST_TMPDIR/check-ready" log_file="$BATS_TEST_TMPDIR/runner.log"
  local runner_pid check_pid waited=0 kill_status snapshot sampler_pid sampler_sleep_pid
  merge_base="$(vhf_git rev-parse refs/remotes/origin/main)"

  printf 'case: %s\n' "a passing branch run"
  printf 'x two\n' >src/x-input.txt
  vhf_commit "a passing change"
  head_sha="$(vhf_git rev-parse HEAD)"
  run_runner branch
  [ "$status" -eq 0 ]
  record_count_is 1
  last_record_has '.schema == 1 and .mode == "branch" and .verdict == "pass" and .exit_status == 0'
  last_record_has ".branch == \"feat/verify\" and .head == \"$head_sha\" and .merge_base == \"$merge_base\" and .changed_paths == 1"
  last_record_has '[.steps[].name] == ["shell-lint", "line-limit", "release-scrub leak check", "01-files-present", "02-marker-strip"]'
  last_record_has "all(.steps[]; .result == \"pass\" and .base_rerun == null and $timed_step)"
  last_record_has '(.duration_seconds | type) == "number" and (.startup_seconds | type) == "number"'
  last_record_has '(.host.cores | type) == "number" and (.host.os | type) == "string" and (.runner.bash | type) == "string"'
  last_record_has '(.load_samples | type) == "array" and (.started_at | test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T"))'

  printf 'case: %s\n' "a failing branch run"
  vhf_control 02-marker-strip "  - broken on the branch"
  vhf_commit "a failing change"
  run_runner branch
  [ "$status" -eq 1 ]
  record_count_is 2
  last_record_has '.verdict == "fail" and .exit_status == 1'
  last_record_has '.steps[] | select(.name == "02-marker-strip") | .result == "fail" and .base_rerun.reproduced == false and (.base_rerun.run_seconds | type) == "number"'
  last_record_has '.steps[] | select(.name == "shell-lint") | .result == "pass" and .failures == []'
  last_record_has '.steps[] | select(.name == "02-marker-strip") | (.failures | length) > 0 and all(.failures[]; .class == "new" and (.item | length) > 0)'

  printf 'case: %s\n' "a refused branch run"
  printf 'dirty\n' >src/x-input.txt
  run_runner branch
  [ "$status" -eq 3 ]
  record_count_is 3
  last_record_has '.verdict == "refused" and .exit_status == 3 and .steps == []'
  vhf_git checkout -q -- src/x-input.txt
  vhf_control 02-marker-strip ""
  vhf_commit "the fix"

  printf 'case: %s\n' "a round run killed with TERM while its last check blocks"
  printf '#!/usr/bin/env bash\nprintf "%%s" "$$" >"%s"\nexec sleep 30\n' "$ready_file" >.gaia/tests/distribution/02-marker-strip.sh
  # A non-interactive shell starts a background job with SIGINT ignored; perl
  # resets it so the runner's own traps behave as they do in a terminal.
  perl -e '$SIG{INT} = "DEFAULT"; exec @ARGV or die "exec: $!\n"' \
    bash "$VHF_ROOT/.gaia/tests/verify-harness.sh" round </dev/null >"$log_file" 2>&1 &
  runner_pid=$!
  while [ ! -s "$ready_file" ] && [ "$waited" -lt 100 ]; do
    sleep 0.1
    waited=$((waited + 1))
  done
  [ -s "$ready_file" ] || { kill -KILL "$runner_pid" 2>/dev/null; printf 'the blocking check never started\n' >&2; return 1; }
  check_pid="$(cat "$ready_file")"
  # The sampler is the runner's child whose own child is its interval sleep.
  snapshot="$(process_snapshot)"
  sampler_sleep_pid="$(awk -v runner="$runner_pid" -v check="$check_pid" '
    { parent[$1] = $2; command[$1] = $0 }
    END { for (pid in parent) if (pid != check && command[pid] ~ / sleep 30$/ && parent[parent[pid]] == runner) print pid }
  ' <<<"$snapshot")"
  sampler_pid="$(awk -v sleeper="$sampler_sleep_pid" '$1 == sleeper { print $2 }' <<<"$snapshot")"
  [ -n "$sampler_sleep_pid" ] && [ -n "$sampler_pid" ] || { printf 'no sampler found under %s\n%s\n' "$runner_pid" "$snapshot" >&2; kill -KILL "$runner_pid"; return 1; }
  kill -TERM "$runner_pid"
  kill -TERM "$check_pid"
  kill_status=0
  wait "$runner_pid" || kill_status=$?
  [ "$kill_status" -eq 143 ] || { printf 'runner exited %s\n' "$kill_status" >&2; cat "$log_file" >&2; return 1; }
  [ "$(tail -n 1 "$log_file")" = "verify-harness exit 143" ]
  record_count_is 4
  last_record_has '.mode == "round" and .verdict == "killed" and .exit_status == 143'
  last_record_has '[.steps[].name] == ["shell-lint", "line-limit", "release-scrub leak check", "01-files-present"]'
  kill -0 "$sampler_pid" 2>/dev/null && { printf 'the sampler %s outlived the run\n' "$sampler_pid" >&2; return 1; }
  kill -0 "$sampler_sleep_pid" 2>/dev/null && { printf 'the sampler sleep %s outlived the run\n' "$sampler_sleep_pid" >&2; return 1; }
  true
}

@test "the record classes a failure main also has as pre-existing, and nulls what it could not read" {
  fixture --no-branch
  vhf_control 02-marker-strip "  - broken on main"
  vhf_commit "main is broken"
  vhf_branch
  printf 'x two\n' >src/x-input.txt
  vhf_commit "a change"
  printf '#!/bin/sh\nexit 1\n' >"$VHF_SHIM/ps"
  chmod +x "$VHF_SHIM/ps"

  printf 'case: %s\n' "a pre-existing failure, with ps refused"
  run_runner branch
  [ "$status" -eq 0 ]
  last_record_has '.steps[] | select(.name == "02-marker-strip") | .result == "pre-existing" and all(.failures[]; .class == "pre-existing") and (.failures | length) > 0'
  last_record_has '.overlapping_heavy_runs == null'
  last_record_has '(.runner.git | type) == "string" and (.runner.jq | type) == "string" and .runner.shellcheck == null'

  printf 'case: %s\n' "no temporary directory"
  run env TMPDIR="$BATS_TEST_TMPDIR/absent" bash "$VHF_ROOT/.gaia/tests/verify-harness.sh" branch
  [ "$status" -eq 2 ]
  last_record_has '.verdict == "refused" and .exit_status == 2'
}

@test "an unwritable run record warns and leaves the exit status and the exit line unchanged" {
  fixture
  # A file where the record directory belongs: no mkdir or append can succeed,
  # whoever the test runs as.
  mkdir -p "${VHF_RUNS%/*/*}"
  printf 'not a directory\n' >"${VHF_RUNS%/*}"

  printf 'case: %s\n' "a passing run stays 0"
  run_runner branch
  [ "$status" -eq 0 ]
  has 'WARN  run record not written: '
  [ "$(printf '%s\n' "$output" | tail -n 1)" = "verify-harness exit 0" ]

  printf 'case: %s\n' "a failing run stays 1"
  vhf_control 01-files-present "  - broken"
  vhf_commit "a failing change"
  run_runner branch
  [ "$status" -eq 1 ]
  has 'WARN  run record not written: '
  [ "$(printf '%s\n' "$output" | tail -n 1)" = "verify-harness exit 1" ]
}
