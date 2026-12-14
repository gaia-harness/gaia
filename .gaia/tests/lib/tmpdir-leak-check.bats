#!/usr/bin/env bats
# Suite for .gaia/tests/tmpdir-leak-check.sh: a command run under it gets a
# fresh TMPDIR, and anything it leaves there fails the run.

setup() {
  CHECK="$BATS_TEST_DIRNAME/../tmpdir-leak-check.sh"
  # The check's own temp root lands here, so a test can see it was removed.
  export TMPDIR="$BATS_TEST_TMPDIR/outer/"
  mkdir -p "$TMPDIR"
}

@test "a command that leaves a temp directory fails, named, and the root is removed" {
  run bash "$CHECK" bash -c 'mkdir "$TMPDIR/left-behind"'
  [ "$status" -eq 1 ] || return 1
  [[ "$output" == *"left these entries in TMPDIR"* ]] || return 1
  [[ "$output" == *"  left-behind"* ]] || return 1
  [ -z "$(ls -A "$TMPDIR")" ] || return 1
}

@test "a command that cleans up passes; tool caches are not counted" {
  run bash "$CHECK" bash -c 'mkdir "$TMPDIR/node-compile-cache" "$TMPDIR/tsx-501" "$TMPDIR/removed"; rm -rf "$TMPDIR/removed"'
  [ "$status" -eq 0 ] || return 1
  [ -z "$output" ] || return 1
}

@test "a failing command keeps its own exit status" {
  run bash "$CHECK" bash -c 'exit 7'
  [ "$status" -eq 7 ] || return 1
}

@test "the check makes its own root under TMPDIR, so the removal assertion above can fail on macOS too" {
  run bash "$CHECK" bash -c 'printf "%s\n" "$TMPDIR"'
  [ "$status" -eq 0 ] || return 1
  [[ "$output" == "$TMPDIR"* ]] || { echo "root outside TMPDIR: $output"; return 1; }
}
