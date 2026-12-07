#!/usr/bin/env bats

# Every statusline script is committed executable. /setup-gaia runs chmod +x
# over the folder, so a script indexed 100644 turns into an uncommitted mode
# change in an adopter's tree, and Phase 3's clean-tree check then refuses to
# create the GitHub repository. The index mode is the one that ships; the
# working-tree bit is not consulted.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
}

# bats test_tags=whole-tree
# whole-tree-reads: .gaia/statusline/
@test "every tracked statusline script is executable in the index" {
  git -C "$REPO_ROOT" ls-files -s -z -- '.gaia/statusline/*.sh' >"$BATS_TEST_TMPDIR/index-entries"
  tracked_count=0
  non_executable=""
  while IFS= read -r -d '' entry; do
    tracked_count=$((tracked_count + 1))
    case "$entry" in
      '100755 '*) ;;
      *) non_executable="$non_executable$entry"$'\n' ;;
    esac
  done <"$BATS_TEST_TMPDIR/index-entries"
  [ "$tracked_count" -gt 0 ]
  [ -z "$non_executable" ] || {
    printf 'not tracked 100755:\n%s' "$non_executable" >&2
    return 1
  }
}
