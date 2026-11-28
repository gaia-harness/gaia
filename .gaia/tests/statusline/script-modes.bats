#!/usr/bin/env bats

# Every statusline script is committed executable. /setup-gaia runs chmod +x
# over the folder, so a script indexed 100644 turns into an uncommitted mode
# change in an adopter's tree, which its clean-tree check then refuses. The
# index mode is the one that ships; the working-tree bit is not consulted.
#
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
}

# bats test_tags=whole-tree
@test "every tracked statusline script is executable in the index" {
  run git -C "$REPO_ROOT" ls-files -s -- '.gaia/statusline/*.sh'
  [ "$status" -eq 0 ]
  [ -n "$output" ]
  non_executable=$(grep -v -- '^100755 ' <<<"$output" || true)
  [ -z "$non_executable" ] || {
    printf 'not tracked 100755:\n%s\n' "$non_executable" >&2
    return 1
  }
}
