#!/usr/bin/env bats
# Tests for `.gaia/scripts/audit-noop-detect.sh`.
#
# The helper is the deterministic kernel of the dispatched-agent no-op guard:
# given `--shape agent-report-file` and the on-disk `--path`, it prints
# `real`/`noop` and exits 0/1 accordingly, or 2 on a usage error. This suite
# covers the shape's REAL fixtures, its absent/malformed/reminder-echo
# fixtures, the count gates and the usage-error paths.
#
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

assert_contains() {
  grep -qF -- "$1" <<<"$output"
}

# _noop_expect <status> <output|""> <helper args...>: run the helper once and
# require its exit status and, when given, its stdout. On a mismatch it prints
# the row's arguments and returns 1, which fails the test.
_noop_expect() {
  local want_status="$1" want_output="$2"
  shift 2
  run "$SCRIPT" "$@"
  if [ "$status" -ne "$want_status" ] || { [ -n "$want_output" ] && [ "$output" != "$want_output" ]; }; then
    printf 'case failed: %s\n  want status=%s output=%s, got status=%s output=%s\n' \
      "$*" "$want_status" "${want_output:-<any>}" "$status" "$output"
    return 1
  fi
  return 0
}

setup() {
  THIS_DIRECTORY="$( cd "$( dirname "$BATS_TEST_FILENAME" )" && pwd )"
  # shellcheck source=.gaia/tests/helpers/path.sh
  . "$( cd "$THIS_DIRECTORY/../../.." && pwd )/.gaia/tests/helpers/path.sh"
  SCRIPT="$THIS_DIRECTORY/../audit-noop-detect.sh"
  [ -x "$SCRIPT" ]
  FIXTURES_DIRECTORY="$THIS_DIRECTORY/fixtures/audit-noop"
}

# Usage errors (exit 2)

# bats test_tags=whole-tree
@test "usage error: bad shape or path arguments exit 2" {
  # case: unknown --shape
  _noop_expect 2 "" --shape not-a-real-shape --path "$FIXTURES_DIRECTORY/shared/reminder-echo.txt"
  # case: a retired shape
  _noop_expect 2 "" --shape audit-team-member --path "$FIXTURES_DIRECTORY/shared/reminder-echo.txt"
  # case: missing --path
  _noop_expect 2 "" --shape agent-report-file
  # case: missing --shape
  _noop_expect 2 "" --path "$FIXTURES_DIRECTORY/shared/reminder-echo.txt"
  # case: a retired flag
  _noop_expect 2 "" --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/real-array.json" --marker "$BATS_TEST_TMPDIR/x.ok"
  # case: no arguments
  _noop_expect 2 ""
}

# Cross-cutting: exit-code-is-the-boolean contract, purity

@test "exit code is the boolean; stdout is human-readable only" {
  run "$SCRIPT" --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/real-array.json"
  [ "$status" -eq 0 ]
  assert_contains "real"
}

@test "helper makes no writes: an empty cwd gains no new files after a run" {
  workdir="$BATS_TEST_TMPDIR/no-writes-check"
  mkdir -p "$workdir"
  before="$(find "$workdir" -mindepth 1 | wc -l | tr -d ' ')"
  ( cd "$workdir" && "$SCRIPT" --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/real-array.json" >/dev/null )
  after="$(find "$workdir" -mindepth 1 | wc -l | tr -d ' ')"
  [ "$before" = "0" ]
  [ "$after" = "0" ]
}

# agent-report-file: the generic file-backed report contract for a dispatch
# composed at the point of need.
#
# The shape separates "the agent wrote nothing" from "the agent wrote an empty
# answer", so an empty report is REAL. Without that separation an absent report is
# indistinguishable from a clean result, and the likeliest reading of a missing
# report is the one a caller must not draw, so the failure is biased toward
# false confidence (gaia-react/gaia#1409).
#
# The count assertions pin the same collapse one level down: existence-plus-
# parses alone was not sufficient in the field, because a truncated write
# parses fine and reads as a real result. Only the caller knows its own
# denominator, so only the caller can assert it.

@test "agent-report-file: array shapes are REAL" {
  # case: top-level array
  _noop_expect 0 real --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/real-array.json"
  # case: EMPTY top-level array (an empty answer is a real result)
  _noop_expect 0 real --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/real-empty-array.json"
  # case: --report-key names the container holding the array
  _noop_expect 0 real --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/real-keyed.json" --report-key verdicts
  # case: EMPTY --report-key array
  _noop_expect 0 real --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/real-keyed-empty.json" --report-key verdicts
}

@test "agent-report-file: unusable reports are NO-OP" {
  # case: absent path
  _noop_expect 1 noop --shape agent-report-file --path "$BATS_TEST_TMPDIR/never-written.json"
  # case: malformed JSON
  _noop_expect 1 noop --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/malformed.json"
  # case: a parsing scalar (parses, but is not a report container)
  _noop_expect 1 noop --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/scalar.json"
  # case: an object without the named key
  _noop_expect 1 noop --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/wrong-key.json" --report-key verdicts
  # case: an object with no --report-key (the top level must be the array)
  _noop_expect 1 noop --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/real-keyed.json"
  # case: harness-reminder-echo return
  _noop_expect 1 noop --shape agent-report-file --path "$FIXTURES_DIRECTORY/shared/reminder-echo.txt"
}

# --expect-count / --min-count: the caller's own denominator

@test "agent-report-file: count gates" {
  # case: --expect-count matching the array length
  _noop_expect 0 real --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/real-array.json" --expect-count 3
  # case: a SHORT report under --expect-count (a truncated write parses fine)
  _noop_expect 1 noop --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/real-array.json" --expect-count 18
  # case: a LONG report over --expect-count (exact means exact)
  _noop_expect 1 noop --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/real-array.json" --expect-count 2
  # case: --expect-count 0 accepts a deliberate empty answer
  _noop_expect 0 real --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/real-empty-array.json" --expect-count 0
  # case: --expect-count applies through --report-key
  _noop_expect 0 real --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/real-keyed.json" --report-key verdicts --expect-count 3
  # case: --min-count met
  _noop_expect 0 real --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/real-array.json" --min-count 3
  # case: --min-count exceeded (a floor is not a ceiling)
  _noop_expect 0 real --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/real-array.json" --min-count 1
  # case: --min-count unmet
  _noop_expect 1 noop --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/real-empty-array.json" --min-count 1
}

# Usage errors specific to the count assertions

@test "usage error: count flag misuse exits 2" {
  # case: both count flags
  _noop_expect 2 "" --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/real-array.json" --expect-count 3 --min-count 1
  # case: non-integer --expect-count
  _noop_expect 2 "" --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/real-array.json" --expect-count three
  # case: negative --min-count
  _noop_expect 2 "" --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/real-array.json" --min-count -1
  # case: EMPTY --min-count
  _noop_expect 2 "" --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/real-array.json" --min-count ""
  # case: trailing --expect-count with no value
  _noop_expect 2 "" --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/real-array.json" --expect-count
  # case: EMPTY --expect-count (named below)
  _noop_expect 2 "" --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/real-array.json" --expect-count ""
  assert_contains "--expect-count must be a non-negative integer" || return 1
  # case: both count flags EMPTY
  _noop_expect 2 "" --shape agent-report-file --path "$FIXTURES_DIRECTORY/agent-report/real-array.json" --expect-count "" --min-count ""
}

# An EMPTY count is a usage error, never a silently dropped assertion. A caller
# interpolating an unset variable passes one, and gating on the value rather
# than on the flag's presence reads that as "no count asked for": the predicate
# collapses back to existence-plus-parses and a truncated report classifies
# REAL, which is precisely what the flag exists to prevent. It is the fail-open
# direction, so it is pinned in both flags and against a short report.
