#!/usr/bin/env bats

# .gaia/tests/ci-change-base.sh against a real origin: which commit a CI job
# compares the merge commit under test with. The checkout is the one CI makes,
# two commits deep, so an earlier merge commit is absent until it is fetched.

setup() {
  SCRIPT="$BATS_TEST_DIRNAME/../ci-change-base.sh"
  ORIGIN="$BATS_TEST_TMPDIR/origin"
  CHECKOUT="$BATS_TEST_TMPDIR/checkout"
  git init --quiet --initial-branch=main "$ORIGIN"
  git -C "$ORIGIN" config user.email test@example.com
  git -C "$ORIGIN" config user.name Test
  git -C "$ORIGIN" config commit.gpgsign false
  # GitHub serves any commit by its sha.
  git -C "$ORIGIN" config uploadpack.allowAnySHA1InWant true
  printf 'shared\n' >"$ORIGIN/shared.txt"
  git -C "$ORIGIN" add shared.txt
  git -C "$ORIGIN" commit --quiet -m shared
  git -C "$ORIGIN" checkout --quiet -b feature
  commit_file feature first
  merge_commit
  GREEN="$MERGED"
}

# commit_file <branch> <name>
commit_file() {
  git -C "$ORIGIN" checkout --quiet "$1"
  printf '%s\n' "$2" >"$ORIGIN/$2.txt"
  git -C "$ORIGIN" add "$2.txt"
  git -C "$ORIGIN" commit --quiet -m "$2"
}

# The commit GitHub tests for the pull request: the branch merged into main.
merge_commit() {
  git -C "$ORIGIN" checkout --quiet --detach main
  git -C "$ORIGIN" merge --quiet --no-ff --no-edit feature
  MERGED="$(git -C "$ORIGIN" rev-parse HEAD)"
  git -C "$ORIGIN" checkout --quiet feature
}

check_out_merge() {
  rm -rf "$CHECKOUT"
  git init --quiet "$CHECKOUT"
  git -C "$CHECKOUT" remote add origin "$ORIGIN"
  # Loose objects, so a case can take one away.
  git -C "$CHECKOUT" config fetch.unpackLimit 1000
  git -C "$CHECKOUT" fetch --quiet --depth=2 origin "$MERGED"
  git -C "$CHECKOUT" checkout --quiet --detach FETCH_HEAD
}

# choose <event> <tested commit>: sets TESTED and BASE from the step's outputs.
choose() {
  : >"$BATS_TEST_TMPDIR/output"
  run bash -c 'cd "$1" && EVENT_NAME="$2" TESTED_COMMIT="$3" MERGE_COMMIT="$4" bash "$5" "$6"' _ \
    "$CHECKOUT" "$1" "$2" "$MERGED" "$SCRIPT" "$BATS_TEST_TMPDIR/output"
  [ "$status" -eq 0 ] || { echo "status $status: $output"; return 1; }
  TESTED="$(sed -n 's/^tested=//p' "$BATS_TEST_TMPDIR/output")"
  BASE="$(sed -n 's/^base=//p' "$BATS_TEST_TMPDIR/output")"
}

changed_since_base() {
  git -C "$CHECKOUT" diff --name-only -z "$BASE" "$MERGED" | tr '\0' ' '
}

@test "a pull request with an earlier green run compares with the commit that run tested, main's changes since included (case table: branch moved, main moved, main merged in, nothing changed)" {
  echo "case: the branch gained a commit"
  commit_file feature second
  merge_commit
  check_out_merge
  choose pull_request "$GREEN"
  [ "$TESTED" = "$GREEN" ]
  [ "$(changed_since_base)" = "second.txt " ]
  grep -qF "comparing with $GREEN" <<<"$output"

  echo "case: main moved too"
  commit_file main moved
  merge_commit
  check_out_merge
  choose pull_request "$GREEN"
  [ "$TESTED" = "$GREEN" ]
  [ "$(changed_since_base)" = "moved.txt second.txt " ]

  echo "case: the branch merged main"
  git -C "$ORIGIN" merge --quiet --no-edit main
  merge_commit
  check_out_merge
  choose pull_request "$GREEN"
  [ "$TESTED" = "$GREEN" ]
  [ "$(changed_since_base)" = "moved.txt second.txt " ]

  echo "case: the same commit again"
  choose pull_request "$MERGED"
  [ "$TESTED" = "$MERGED" ]
  [ -z "$(changed_since_base)" ]
}

@test "an earlier green commit is still fetched on a machine with no timeout command" {
  commit_file feature second
  merge_commit
  check_out_merge
  local bare_path="$BATS_TEST_TMPDIR/bare-path"
  mkdir -p "$bare_path"
  ln -s "$(command -v git)" "$bare_path/git"
  : >"$BATS_TEST_TMPDIR/output"
  run bash -c 'cd "$1" && PATH="$2" EVENT_NAME=pull_request TESTED_COMMIT="$3" MERGE_COMMIT="$4" "$BASH" "$5" "$6"' _ \
    "$CHECKOUT" "$bare_path" "$GREEN" "$MERGED" "$SCRIPT" "$BATS_TEST_TMPDIR/output"
  [ "$status" -eq 0 ]
  grep -qxF "tested=$GREEN" "$BATS_TEST_TMPDIR/output"
}

# bats test_tags=protected
@test "anything but a readable earlier commit on a pull request compares the whole pull request (case table: none, malformed, unfetchable, unreadable, push, dispatch)" {
  local label event tested tree
  commit_file feature second
  merge_commit
  check_out_merge
  while IFS='|' read -r label event tested; do
    choose "$event" "$tested"
    [ -z "$TESTED" ] || { echo "$label: tested=$TESTED"; return 1; }
    [ "$(changed_since_base)" = "first.txt second.txt " ] || { echo "$label: base $BASE"; return 1; }
  done <<EOF
none|pull_request|
malformed|pull_request|HEAD
unfetchable|pull_request|0123456789012345678901234567890123456789
push|push|$GREEN
dispatch|workflow_dispatch|$GREEN
EOF

  # The commit is here and its tree is not, so only the diff can tell.
  echo "case: unreadable"
  git -C "$CHECKOUT" fetch --quiet --depth=1 origin "$GREEN"
  tree="$(git -C "$CHECKOUT" rev-parse "$GREEN^{tree}")"
  rm -f "$CHECKOUT/.git/objects/${tree:0:2}/${tree:2}"
  git -C "$CHECKOUT" cat-file -e "$GREEN^{commit}"
  git -C "$CHECKOUT" cat-file -e "$tree" 2>/dev/null && return 1
  choose pull_request "$GREEN"
  [ -z "$TESTED" ]
  [ "$(changed_since_base)" = "first.txt second.txt " ]
}
