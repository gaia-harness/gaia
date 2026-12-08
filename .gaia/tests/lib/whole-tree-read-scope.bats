#!/usr/bin/env bats
#
# Tests for a whole-tree suite's declared read scope: the mark guard
# (.gaia/tests/whole-tree-mark-guard.sh) holds every read it can see inside
# the scope and refuses a declaration it cannot bound, and the runner's reader
# (verify_read_scope_misses in .gaia/tests/helpers/verify-harness-bats-lib.sh)
# lets delta mode skip a declared suite only when no delta path falls inside
# its scope. Delta mode's use of the reader is in verify-harness-delta.bats.
#
# Fixture suites live in a tree under $BATS_TEST_TMPDIR; every tag line and
# scope line they carry is assembled at run time, so none sits at column 0
# here.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/lib/whole-tree-read-scope.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  GUARD="$REPO_ROOT/.gaia/tests/whole-tree-mark-guard.sh"
  TREE="$BATS_TEST_TMPDIR/tree"
  mkdir -p "$TREE/.gaia/tests/lib" "$TREE/.gaia/scripts" "$TREE/wiki" "$TREE/.claude/agents"
  printf 'page\n' >"$TREE/wiki/page.md"
  printf 'agent\n' >"$TREE/.claude/agents/one.md"
  printf '#!/usr/bin/env bash\nexit 0\n' >"$TREE/.gaia/scripts/scanner.sh"
  SUITE="$TREE/.gaia/tests/lib/scoped.bats"
}

# write_suite <scope operands|""> <test body line>...: one test carrying the
# whole-tree test mark, rooted at the tree, with the scope line when given.
write_suite() {
  local scope="$1" line
  shift
  {
    printf '%s\n' '#!/usr/bin/env bats'
    [ -n "$scope" ] && printf '# %s %s\n' 'whole-tree-reads:' "$scope"
    printf '%s\n' 'setup() {'
    printf '%s\n' '  ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"'
    printf '%s\n' '}'
    printf '# bats %s\n' 'test_tags=whole-tree'
    printf '%s\n' '@test "reads" {'
    for line in "$@"; do printf '  %s\n' "$line"; done
    printf '%s\n' '}'
  } >"$SUITE"
}

guard() {
  run bash "$GUARD" --root "$TREE" "$SUITE"
}

expect_clean() {
  guard
  [ "$status" -eq 0 ] || { printf 'case: %s\nexpected clean, got %s:\n%s\n' "$1" "$status" "$output" >&2; return 1; }
}

# expect_finding <case> <text>: the guard exits 1 and names the text.
expect_finding() {
  guard
  [ "$status" -eq 1 ] || { printf 'case: %s\nexpected exit 1, got %s:\n%s\n' "$1" "$status" "$output" >&2; return 1; }
  grep -qF -- "$2" <<<"$output" && return 0
  printf 'case: %s\nexpected the output to contain: %s\n--- output ---\n%s\n' "$1" "$2" "$output" >&2
  return 1
}

# bats test_tags=protected
@test "the guard accepts a scope that holds every read it sees, and names each read outside it" {
  write_suite 'wiki/' 'run git -C "$ROOT" ls-files -z -- wiki/'
  expect_clean "an ls-files operand under a declared directory" || return 1
  write_suite '.claude/' 'run find "$ROOT/.claude" -name "*.md"'
  expect_clean "a find root under a declared directory" || return 1
  write_suite '.claude/agents/' 'for agent in "$ROOT"/.claude/agents/*.md; do [ -f "$agent" ]; done'
  expect_clean "a glob loop under a declared directory" || return 1
  write_suite 'wiki/ .claude/' 'run git -C "$ROOT" grep -l needle -- wiki .claude/agents'
  expect_clean "git grep pathspecs after -- under two declared directories" || return 1
  write_suite 'wiki/page.md' 'run find "$ROOT/wiki/page.md" -newer "$BATS_TEST_FILENAME"'
  expect_clean "a declared file" || return 1
  write_suite '.gaia/scripts/' 'SCRIPTS="$ROOT/.gaia/scripts"' 'for f in "$SCRIPTS"/scan*.sh; do [ -f "$f" ]; done'
  expect_clean "a root variable that names a directory below the root" || return 1
  write_suite '.claude/' 'run git -C "$ROOT/.claude" ls-files -z -- agents/'
  expect_clean "git -C a directory below the root, its pathspec joined below it" || return 1

  write_suite '.claude/' 'run git -C "$ROOT" ls-files -z -- wiki/'
  expect_finding "an ls-files operand outside the scope" 'reads wiki/, outside the declared read scope' || return 1
  write_suite '.claude/rules/' 'for agent in "$ROOT"/.claude/agents/*.md; do [ -f "$agent" ]; done'
  expect_finding "a glob loop outside the scope" 'reads .claude/agents/*.md, outside the declared read scope' || return 1
  write_suite 'wiki/' 'run git -C "$ROOT" ls-files -z -- "*.md"'
  expect_finding "a pathspec glob over the whole tree" 'reads *.md, outside the declared read scope' || return 1
  write_suite 'wiki/' 'run find "$ROOT/wiki" "$ROOT/.claude/agents" -name "*.md"'
  expect_finding "a find's second start path outside the scope" 'reads .claude/agents, outside the declared read scope' || return 1
  write_suite 'wiki/' 'a="$(git -C "$ROOT" ls-files -z -- .gaia/)"; b="$(git -C "$ROOT" ls-files -z -- wiki/)"'
  expect_finding "the first of two listings on one line outside the scope" 'reads .gaia/, outside the declared read scope' || return 1
  write_suite 'wiki/' 'for f in "$ROOT"/.claude/*.md; do git -C "$ROOT" ls-files -z -- wiki/; done'
  expect_finding "a glob loop beside a listing on one line outside the scope" 'reads .claude/*.md, outside the declared read scope' || return 1
  write_suite '.claude/agents/' 'run git -C "$ROOT/.claude" ls-files -z --'
  expect_finding "git -C a directory below the root with no pathspec" 'reads .claude, outside the declared read scope' || return 1
  write_suite 'wiki/' 'run find "$ROOT/wiki" "$ROOT/.gaia/scripts/tests/fixtures" -name "*.md"'
  expect_finding "a find over a tracked fixtures directory outside the scope" 'reads .gaia/scripts/tests/fixtures, outside the declared read scope' || return 1
  write_suite 'wiki/' 'for f in "$ROOT"/.gaia/tests/fixtures/*.md; do git -C "$ROOT" ls-files -z -- wiki/; done'
  expect_finding "a glob loop over a tracked fixtures directory beside an in-scope listing" 'reads .gaia/tests/fixtures/*.md, outside the declared read scope' || return 1
}

# bats test_tags=protected
@test "the guard refuses a scope it cannot bound: a hop, a computed or missing operand, a test with no read it sees" {
  write_suite '.gaia/' 'run bash "$ROOT/.gaia/scripts/scanner.sh" --root "$ROOT"'
  expect_finding "a script handed the root" 'so its reads cannot be held to the declared read scope' || return 1
  write_suite 'wiki/' 'directory=wiki' 'run git -C "$ROOT" ls-files -z -- "$directory"'
  expect_finding "a variable pathspec" 'operand is not a literal path' || return 1
  write_suite 'wiki/' 'run git -C "$ROOT" grep -l needle wiki'
  expect_finding "git grep with no -- separator" 'operand is not a literal path' || return 1
  write_suite 'wiki/' 'run git -C "$ROOT" ls-files -z --'
  expect_finding "ls-files with no pathspec" 'reads the whole repository' || return 1
  write_suite 'wiki/' 'run find "$ROOT" -name "*.md"'
  expect_finding "find at the root" 'reads the whole repository' || return 1
  write_suite 'wiki/' 'run cat "$BATS_TEST_TMPDIR/x"'
  expect_finding "a marked test with no read the guard sees" 'this guard sees no read in it' || return 1
  write_suite 'wiki/' 'dir="$ROOT/wiki"' 'dir="$ROOT/.gaia/scripts"' 'for f in "$dir"/*.sh; do [ -f "$f" ]; done'
  expect_finding "a root variable assigned two different paths" 'operand is not a literal path' || return 1
  write_suite 'wiki/' 'for f in "$ROOT"/wiki/*.md; do scan_tree "$ROOT"; done'
  expect_finding "an in-scope glob loop beside a helper handed the root" 'beside its glob loop' || return 1
  write_suite 'wiki/' 'for f in "$ROOT"/wiki/*.md; do bash "$ROOT/.gaia/scripts/scanner.sh" "$ROOT"; done'
  expect_finding "an in-scope glob loop beside a script handed the root" 'beside its glob loop' || return 1
  write_suite 'wiki/' 'for f in "$ROOT"/wiki/*.md; do :; done; find -L "$ROOT" -name "*.sh"'
  expect_finding "a find with a leading -L option beside an in-scope glob loop" 'reads the whole repository' || return 1
  write_suite 'wiki/' 'for f in "$ROOT"/wiki/*.md; do :; done; cd "$ROOT" && git ls-files -z --'
  expect_finding "a listing with no -C, after changing into the root" 'operand is not a literal path' || return 1
  write_suite 'wiki/' 'for f in "$ROOT"/wiki/*.md; do :; done; git --work-tree="$ROOT" ls-files -z --'
  expect_finding "a listing that names the root through --work-tree" 'operand is not a literal path' || return 1
  write_suite 'wiki/' 'for f in "$ROOT"/wiki/*.md; do :; done; cd "$ROOT" && find . -name "*.sh"'
  expect_finding "a find run after changing into the root" 'operand is not a literal path' || return 1
  write_suite 'wiki/' 'for f in "$ROOT"/{wiki,.claude}/*.md; do [ -f "$f" ]; done'
  expect_finding "a glob loop over a brace expansion" 'operand is not a literal path' || return 1
  write_suite 'wiki/' 'for f in "$ROOT"/@(wiki|.claude)/*.md; do [ -f "$f" ]; done'
  expect_finding "a glob loop over an extglob" 'operand is not a literal path' || return 1

  write_suite 'wiki/' 'run cat "$BATS_TEST_TMPDIR/x"'
  printf '%s\n' 'list_pages() {' '  git -C "$ROOT" ls-files -z -- wiki/' '}' >>"$SUITE"
  expect_finding "a marked test that calls no helper holding a read" 'this guard sees no read in it' || return 1
  write_suite 'wiki/' 'run list_pages'
  printf '%s\n' 'list_pages() {' '  git -C "$ROOT" ls-files -z -- wiki/' '}' >>"$SUITE"
  expect_clean "a marked test that calls the helper holding its read" || return 1
}

@test "the guard checks the scope line itself: placement, operands, a second line, an unmarked suite" {
  write_suite '' 'run git -C "$ROOT" ls-files -z -- wiki/'
  printf '# %s %s\n' 'whole-tree-reads:' 'wiki/' >>"$SUITE"
  expect_finding "a scope line after the first test" 'sits after the first @test' || return 1
  local operand
  for operand in '*.md' '/wiki/' '../wiki/' 'wiki/../x/' '{wiki,.claude}/' '@(wiki|x)/' 'wiki//'; do
    write_suite "$operand" 'run git -C "$ROOT" ls-files -z -- wiki/'
    expect_finding "operand $operand" "read scope operand \"$operand\" is not" || return 1
  done
  write_suite 'wiki/' 'run git -C "$ROOT" ls-files -z -- wiki/'
  awk 'NR == 2 { print; print } NR != 2' "$SUITE" >"$SUITE.twice" && mv "$SUITE.twice" "$SUITE"
  expect_finding "a second scope line" 'a second read scope line' || return 1
  write_suite 'wiki/' 'run git -C "$ROOT" ls-files -z -- wiki/'
  grep -v 'test_tags' "$SUITE" >"$SUITE.unmarked" && mv "$SUITE.unmarked" "$SUITE"
  expect_finding "no marked test" 'a read scope line in a suite with no whole-tree-marked test' || return 1
  # The guard knows a tracked directory only from a repository's index.
  git -C "$TREE" init -q && git -C "$TREE" add -A || return 1
  write_suite 'wiki' 'run git -C "$ROOT" ls-files -z -- wiki/'
  expect_finding "a tracked directory with no trailing /" 'read scope operand "wiki" names a directory' || return 1
}

@test "the reader skips a declared suite only when no delta path falls inside its scope" {
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/helpers/verify-harness-bats-lib.sh"
  local delta="$BATS_TEST_TMPDIR/delta" row scope paths expected
  for row in \
    'misses|wiki/ .claude/agents/|.gaia/cli/src/a.ts notes/b.md' \
    'directory hit|wiki/ .claude/agents/|notes/b.md .claude/agents/new.md' \
    'file hit|wiki/page.md|wiki/page.md' \
    'file miss|wiki/page.md|wiki/page.md.bak wiki/other.md' \
    'prefix is not a directory|wiki/|wikis/page.md' \
    'no scope line||notes/b.md' \
    'glob operand|*.md|notes/b.md' \
    'absolute operand|/wiki/|notes/b.md' \
    'trailing .. operand|wiki/..|notes/b.md' \
    'trailing . operand|wiki/.|notes/b.md' \
    'directory operand with no trailing /|wiki|notes/b.md' \
    'brace operand|{wiki,.claude}/|notes/b.md' \
    'doubled slash operand|wiki//|notes/b.md' \
    "carriage return line ending|wiki/"$'\r'"|wiki/page.md" \
    'empty delta|wiki/|'; do
    IFS='|' read -r label scope paths <<<"$row"
    write_suite "$scope" 'run git -C "$ROOT" ls-files -z -- wiki/'
    : >"$delta"
    for path in $paths; do printf '%s\0' "$path" >>"$delta"; done
    case "$label" in
      misses | 'file miss' | 'prefix is not a directory' | 'empty delta') expected=0 ;;
      *) expected=1 ;;
    esac
    run verify_read_scope_misses "$TREE" .gaia/tests/lib/scoped.bats "$delta"
    [ "$status" -eq "$expected" ] || { printf 'case %s: expected %s, got %s\n' "$label" "$expected" "$status" >&2; return 1; }
  done
  write_suite 'wiki/' 'run git -C "$ROOT" ls-files -z -- wiki/'
  run verify_read_scope_misses "$TREE" .gaia/tests/lib/scoped.bats "$BATS_TEST_TMPDIR/no-such-delta"
  [ "$status" -eq 1 ] || { printf 'case unreadable delta file: expected 1, got %s\n' "$status" >&2; return 1; }
}
