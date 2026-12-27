#!/usr/bin/env bats
#
# The Quality Gate page's value-set step runs on every commit, ahead of the
# skip decision, and blocks on exit 1 or 2. The test reads the page and runs
# the committed gaia bundle in a tree it builds at run time.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  PAGE="$REPO_ROOT/wiki/decisions/Quality Gate.md"
  BUNDLE="$REPO_ROOT/.gaia/cli/gaia"
  TREE="$BATS_TEST_TMPDIR/tree"
}

# The fenced block that follows the given label line.
page_block() {
  awk -v label="$1:" '
    $0 == label { armed = 1; next }
    armed && /^```bash$/ { in_block = 1; next }
    in_block && /^```$/ { exit }
    in_block { print }
  ' "$PAGE"
}

# The paragraph of the page that opens with the bolded step name.
page_value_sets_paragraph() {
  grep -m1 '^[0-9]*\. \*\*Value sets\*\*' "$PAGE"
}

# The command the page states for the step: the first backticked `... value-sets`.
page_value_sets_command() {
  page_value_sets_paragraph | sed -n 's/^[^`]*`\([^`]* value-sets\)`.*/\1/p'
}

# A committed tree holding the bundle and scripts/lib.sh with an array.
build_tree() {
  mkdir -p "$TREE/.gaia/cli" "$TREE/scripts" "$TREE/wiki"
  cp "$BUNDLE" "$TREE/.gaia/cli/gaia"
  git -C "$TREE" init -q
  git -C "$TREE" config user.email t@example.com
  git -C "$TREE" config user.name T
  git -C "$TREE" config commit.gpgsign false
  printf 'kinds=(%s %s %s)\n' alpha beta gamma >"$TREE/scripts/lib.sh"
  git -C "$TREE" add -A
  git -C "$TREE" commit -q -m init
}

run_page_command() {
  local command
  command="$(page_value_sets_command)"
  [ -n "$command" ] || { echo "the page states no value-sets command"; return 1; }
  (cd "$TREE" && bash -c "$command" 2>&1)
}

# bats test_tags=whole-tree
@test "the value-set step runs on every commit before the skip decision, blocks on a duplicate, and leaves the Quick check unchanged" {
  local paragraph quick_check

  # The page states the step, the command and the blocking exit codes, before the skip logic.
  paragraph="$(page_value_sets_paragraph)"
  [ -n "$paragraph" ]
  printf '%s\n' "$paragraph" | grep -qF 'gaia value-sets' || { echo "no command"; return 1; }
  printf '%s\n' "$paragraph" | grep -qF 'whatever is staged' || { echo "not on every commit"; return 1; }
  printf '%s\n' "$paragraph" | grep -qF 'Exit 1 (findings) or 2 (cannot run) blocks the commit' || { echo "no blocking exits"; return 1; }
  [ "$(grep -n '^[0-9]*\. \*\*Value sets\*\*' "$PAGE" | head -1 | cut -d: -f1)" -lt "$(grep -n '^## When to skip the gate' "$PAGE" | head -1 | cut -d: -f1)" ]
  grep -qF '| Value sets ' "$PAGE" || { echo "no result row"; return 1; }
  grep -qF 'the value-set step runs even then' "$PAGE" || grep -qF 'The value-set step runs even then' "$PAGE" || { echo "skip section silent"; return 1; }

  # Only scripts/dup.sh staged, repeating the array from scripts/lib.sh: the step exits 1.
  build_tree
  printf 'copy=(%s %s %s)\n' gamma beta alpha >"$TREE/scripts/dup.sh"
  git -C "$TREE" add scripts/dup.sh
  run run_page_command
  [ "$status" -eq 1 ] || { echo "status $status: $output"; return 1; }
  printf '%s\n' "$output" | grep -qF 'scripts/dup.sh' || { echo "dup.sh not named: $output"; return 1; }

  # The Quick check matches nothing for that staged set.
  quick_check="$(page_block "Quick check")"
  [ -n "$quick_check" ]
  run bash -c 'cd "$1" && bash -c "$2"' _ "$TREE" "$quick_check"
  [ "$status" -eq 40 ] || { echo "quick check exit $status: $output"; return 1; }
  [ -z "$output" ] || { echo "quick check selected: $output"; return 1; }

  # Only wiki pages staged on a clean tree: the step exits 0.
  git -C "$TREE" reset -q
  rm -f "$TREE/scripts/dup.sh"
  printf 'page\n' >"$TREE/wiki/a.md"
  git -C "$TREE" add wiki/a.md
  run run_page_command
  [ "$status" -eq 0 ] || { echo "status $status: $output"; return 1; }
}
