#!/usr/bin/env bats
# Tests for notebook/move.sh run and check: the one-time move of research into
# the notebook. Fixtures are planted directly in the
# pre-notebook layout, which this suite exists to describe, inside throwaway
# repositories; the move is never pointed at the real checkout.
#
# Every invocation puts a recording rm shim first on PATH: the move must never
# delete, and teardown fails any test during which the shim was called.

# Each @test body is its own subshell and several build REPO inline, which the
# linter reads as a lost modification; the shim bodies are written as literal
# single-quoted shell text on purpose.
# shellcheck disable=SC2030,SC2031,SC2016
bats_require_minimum_version 1.5.0

# Builds the throwaway fixture repository the suite acts on.
_fixture_repository() {
  "$BATS_TEST_DIRNAME/../../tests/lib/helpers/tmp-notebook-repo.sh" "$@"
}

setup() {
  SHIM_DIRECTORY="$BATS_TEST_TMPDIR/shims"
  RM_CALLS="$BATS_TEST_TMPDIR/rm-calls"
  mkdir -p "$SHIM_DIRECTORY"
  # The ledger lock's own release (`rm -rf <dir>/specs.lock.d`) is GAIA's
  # transient state, not content the move could lose, so it runs for real and
  # is not recorded; every other rm is.
  printf '#!/bin/sh\ncase "$*" in "-rf "*/specs.lock.d) exec "%s" "$@" ;; esac\necho "$@" >> "%s"\nexit 0\n' \
    "$(command -v rm)" "$RM_CALLS" > "$SHIM_DIRECTORY/rm"
  chmod +x "$SHIM_DIRECTORY/rm"
  export GAIA_NOTEBOOK_MEMORY_DIR="$BATS_TEST_TMPDIR/memory-absent"
  REPO=""
}

teardown() {
  local calls=""
  [ -f "$RM_CALLS" ] && calls="$(cat "$RM_CALLS")"
  [ -n "$REPO" ] && command rm -rf "$REPO" "$REPO-"* "$REPO.git"
  if [ -n "$calls" ]; then
    echo "rm was invoked during the test: $calls" >&2
    return 1
  fi
}

# Runs the move from the fixture, with the rm shim first on PATH.
_move() {
  env PATH="$SHIM_DIRECTORY:$PATH" GAIA_NOTEBOOK_TREE="${MOVE_TREE:-$REPO}" \
    bash "$REPO/.gaia/scripts/notebook/move.sh" "$@"
}

_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

_mode() {
  stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"
}

# One line per regular file under <root>/<kind>: "<kind>/<relative path> <sha256>".
# Lock files the move itself creates are not content.
_kind_manifest() {
  local root="$1" kind="$2" file relative
  [ -d "$root/$kind" ] || return 0
  find "$root/$kind" -type f | LC_ALL=C sort | while IFS= read -r file; do
    relative="${file#"$root/$kind/"}"
    case "${relative##*/}" in specs.lock) continue ;; esac
    printf '%s/%s %s\n' "$kind" "$relative" "$(_sha256 "$file")"
  done
}

_legacy_manifest() {
  _kind_manifest "$REPO/.gaia/local" research
}

_notebook_manifest() {
  _kind_manifest "$REPO/.notebook" research
}

# Every file in the fixture except git's own store, with its checksum.
_tree_manifest() {
  find "$REPO" -path "$REPO/.git" -prune -o -type f -print | LC_ALL=C sort | while IFS= read -r file; do
    printf '%s %s\n' "$file" "$(_sha256 "$file")"
  done
}

_plant_research_folder() {
  local name="$1"
  mkdir -p "$REPO/.gaia/local/research/$name/sub/deep"
  printf '# %s\n' "$name" > "$REPO/.gaia/local/research/$name/README.md"
  printf 'nested\n' > "$REPO/.gaia/local/research/$name/sub/deep/file.txt"
  printf '\000\001\377binary' > "$REPO/.gaia/local/research/$name/blob.dat"
  printf 'a,b\n' > "$REPO/.gaia/local/research/$name/data.csv"
  printf 'hidden\n' > "$REPO/.gaia/local/research/$name/.hidden"
  chmod 750 "$REPO/.gaia/local/research/$name/data.csv"
}

# Plants the pre-notebook layout under the fixture.
_plant_legacy() {
  local local_directory="$REPO/.gaia/local"
  _plant_research_folder alpha-2026-01-01
  _plant_research_folder beta
  printf 'loose\n' > "$local_directory/research/notes.txt"
}

_fixture_with_legacy() {
  REPO="$(_fixture_repository --no-catalog)"
  _plant_legacy
}

@test "check exits 3 while the move is pending, 0 after it and 0 with nothing to move" {
  _fixture_with_legacy
  run _move check
  [ "$status" -eq 3 ]
  run _move run
  [ "$status" -eq 0 ]
  run _move check
  [ "$status" -eq 0 ]

  command rm -rf "$REPO" "$REPO-"*
  REPO="$(_fixture_repository --no-catalog)"
  run _move check
  [ "$status" -eq 0 ] || { echo "nothing-to-move case: status $status"; return 1; }
}

@test "the move relocates items by rename, registers untagged rows, writes the marker and reconciles clean" {
  _fixture_with_legacy
  local before after
  before="$(_legacy_manifest)"
  [ "$(printf '%s\n' "$before" | wc -l | tr -d ' ')" -ge 8 ]
  [ "$(_mode "$REPO/.gaia/local/research/beta/data.csv")" = 750 ]

  run _move run
  [ "$status" -eq 0 ]
  [ "$(_mode "$REPO/.notebook/research/beta/data.csv")" = 750 ]

  # Every pre-move file exists exactly once across the notebook and the old root.
  after="$( { _notebook_manifest; _legacy_manifest; } | LC_ALL=C sort)"
  [ "$before" = "$after" ]

  [ -f "$REPO/.notebook/research/alpha-2026-01-01/sub/deep/file.txt" ]
  [ -f "$REPO/.notebook/research/notes.txt" ]
  [ ! -e "$REPO/.gaia/local/research/beta" ]
  [[ "$output" == *"loose research file moved: research/notes.txt"* ]]
  [[ "$output" == *"moved research folders: 2"* ]]

  local catalog="$REPO/.notebook/catalog.json"
  jq -e '.move_complete.at | type == "string"' "$catalog"
  [ "$(jq '.items | length' "$catalog")" -eq 2 ]
  # One untagged row per research folder, none for the loose file.
  jq -e '.items[] | select(.kind == "research" and .id == "beta")
    | .status == "untagged" and .path == "research/beta" and .created_at == .status_changed_at' "$catalog"
  [ "$(jq '[.items[] | select(has("reap"))] | length' "$catalog")" -eq 0 ]

  run env GAIA_NOTEBOOK_TREE="$REPO" bash "$REPO/.gaia/scripts/notebook/reconcile.sh"
  [ "$status" -eq 0 ]
  # The sweep did look at the notebook: it names the moved loose file.
  [[ "$output" == *"research/notes.txt: loose file"* ]]
}

# bats test_tags=protected
@test "a both-present collision keeps both copies and a second run changes nothing" {
  _fixture_with_legacy
  mkdir -p "$REPO/.notebook/research/beta"
  printf 'notebook copy\n' > "$REPO/.notebook/research/beta/README.md"
  local before_copy old_before
  before_copy="$(_sha256 "$REPO/.notebook/research/beta/README.md")"
  old_before="$(_sha256 "$REPO/.gaia/local/research/beta/README.md")"

  run _move run
  [ "$status" -eq 0 ]
  [ "$(_sha256 "$REPO/.notebook/research/beta/README.md")" = "$before_copy" ]
  [ "$(_sha256 "$REPO/.gaia/local/research/beta/README.md")" = "$old_before" ]
  [ ! -e "$REPO/.notebook/research/beta/blob.dat" ]
  [[ "$output" == *"collision, both copies kept (the notebook copy is untouched): .gaia/local/research/beta"* ]]
  [[ "$output" == *"collisions: 1"* ]]

  local tree_after_first
  tree_after_first="$(_tree_manifest)"
  run _move run
  [ "$status" -eq 0 ]
  [ "$(_tree_manifest)" = "$tree_after_first" ]
}

# Counts every rename out of the old roots and fails the one after <limit>.
_install_failing_mv() {
  local limit="$1"
  local real_mv
  real_mv="$(command -v mv)"
  printf '%s\n' '#!/bin/sh' \
    'case "$*" in' \
    '  */.gaia/local/*)' \
    "    count=\$(cat \"$BATS_TEST_TMPDIR/mv-count\" 2>/dev/null || echo 0)" \
    "    echo \$((count + 1)) > \"$BATS_TEST_TMPDIR/mv-count\"" \
    "    if [ \"\$count\" -ge \"$limit\" ]; then echo 'mv shim: injected failure' >&2; exit 1; fi" \
    '    ;;' \
    'esac' \
    "exec \"$real_mv\" \"\$@\"" > "$SHIM_DIRECTORY/mv"
  chmod +x "$SHIM_DIRECTORY/mv"
  command rm -f "$BATS_TEST_TMPDIR/mv-count"
}

_remove_failing_mv() {
  command rm -f "$SHIM_DIRECTORY/mv"
}

# The catalog without the stamps that legitimately differ between two runs.
_normalized_catalog() {
  jq -S 'del(.move_complete) | .items |= (map(if .kind == "research" then del(.created_at, .status_changed_at) else . end) | sort_by(.kind, .id))' \
    "$REPO/.notebook/catalog.json"
}

@test "a move interrupted after the fold or part way through a re-run converges to the uninterrupted end state" {
  # Reference: one uninterrupted run, counting how many renames it makes.
  _fixture_with_legacy
  _install_failing_mv 100000
  run _move run
  [ "$status" -eq 0 ]
  local total reference_catalog reference_files
  total="$(cat "$BATS_TEST_TMPDIR/mv-count")"
  [ "$total" -ge 3 ]
  reference_catalog="$(_normalized_catalog)"
  reference_files="$( { _notebook_manifest; _legacy_manifest; } | LC_ALL=C sort)"
  _remove_failing_mv
  command rm -rf "$REPO" "$REPO-"*

  local cut
  for cut in 0 $((total - 1)); do
    _fixture_with_legacy
    _install_failing_mv "$cut"
    run _move run
    [ "$status" -eq 1 ]
    # The marker is written last, so an interrupted move never reads as done.
    [ "$(jq 'has("move_complete")' "$REPO/.notebook/catalog.json")" = false ]
    # The partial state lost no file.
    [ "$( { _notebook_manifest; _legacy_manifest; } | LC_ALL=C sort)" = "$reference_files" ]

    _remove_failing_mv
    run _move run
    [ "$status" -eq 0 ]
    [[ "$output" == *"collisions: 0"* ]]
    [ "$(_normalized_catalog)" = "$reference_catalog" ]
    [ "$( { _notebook_manifest; _legacy_manifest; } | LC_ALL=C sort)" = "$reference_files" ]
    jq -e 'has("move_complete")' "$REPO/.notebook/catalog.json"
    command rm -rf "$REPO" "$REPO-"*
  done
  REPO=""
}

@test "the move refuses while a linked worktree lacks the notebook library, naming each" {
  _fixture_with_legacy
  local empty_tree stale_commit tree_before
  empty_tree="$(git -C "$REPO" hash-object -t tree /dev/null)"
  stale_commit="$(git -C "$REPO" commit-tree "$empty_tree" -m stale)"
  git -C "$REPO" worktree add --quiet -b stale-one "$REPO-stale-one" "$stale_commit"
  git -C "$REPO" worktree add --quiet -b stale-two "$REPO-stale-two" "$stale_commit"
  tree_before="$(_tree_manifest)"

  run _move run
  [ "$status" -eq 9 ]
  [[ "$output" == *"worktree $REPO-stale-one (branch stale-one)"* ]]
  [[ "$output" == *"worktree $REPO-stale-two (branch stale-two)"* ]]
  [[ "$output" == *"catch that branch up with main, or remove the worktree"* ]]
  [ "$(_tree_manifest)" = "$tree_before" ]
  [ -d "$REPO/.gaia/local/research/alpha-2026-01-01" ]
}

@test "a linked worktree that carries the library does not block the move" {
  _fixture_with_legacy
  git -C "$REPO" worktree add --quiet -b current-one "$REPO-current-one"
  run _move run
  [ "$status" -eq 0 ]
}

@test "the move refuses to run from a linked worktree" {
  _fixture_with_legacy
  git -C "$REPO" worktree add --quiet -b linked-one "$REPO-linked-one"
  local tree_before
  tree_before="$(_tree_manifest)"
  MOVE_TREE="$REPO-linked-one" run _move run
  [ "$status" -eq 9 ]
  [[ "$output" == *"run from the main checkout"* ]]
  [ "$(_tree_manifest)" = "$tree_before" ]
}

@test "the move refuses when .notebook is not gitignored" {
  _fixture_with_legacy
  printf '.gaia/local\n' > "$REPO/.gitignore"
  local tree_before
  tree_before="$(_tree_manifest)"
  run _move run
  [ "$status" -eq 9 ]
  [[ "$output" == *"does not ignore .notebook"* ]]
  [[ "$output" == *"add the line .notebook to its .gitignore"* ]]
  [ "$(_tree_manifest)" = "$tree_before" ]
}

@test "the move refuses when an old root is on a different device" {
  _fixture_with_legacy
  local real_stat
  real_stat="$(command -v stat)"
  printf '%s\n' '#!/bin/sh' \
    'for last in "$@"; do :; done' \
    'case "$last" in */.gaia/local/research) echo 999999; exit 0 ;; esac' \
    "exec \"$real_stat\" \"\$@\"" > "$SHIM_DIRECTORY/stat"
  chmod +x "$SHIM_DIRECTORY/stat"
  local tree_before
  tree_before="$(_tree_manifest)"
  run _move run
  [ "$status" -eq 9 ]
  [[ "$output" == *"different device"* ]]
  [[ "$output" == *".gaia/local/research"* ]]
  [ "$(_tree_manifest)" = "$tree_before" ]
}

@test "the report names run states and notebook files that cite an old location, and memory files only when one qualifies" {
  _fixture_with_legacy
  mkdir -p "$REPO/.gaia/local/runs/some-branch"
  printf 'see .gaia/local/research/alpha-2026-01-01/README.md\n' > "$REPO/.gaia/local/runs/some-branch/STATE.md"
  printf 'cite .gaia/local/research/beta/README.md\n' > "$REPO/.gaia/local/research/beta/CITES.md"
  local memory="$BATS_TEST_TMPDIR/memory"
  mkdir -p "$memory"
  printf 'cache is .gaia/local/cache/x\n' > "$memory/clean.md"
  export GAIA_NOTEBOOK_MEMORY_DIR="$memory"
  run _move run
  [ "$status" -eq 0 ]
  [[ "$output" == *"run state names an old location: .gaia/local/runs/some-branch/STATE.md"* ]]
  [[ "$output" == *"notebook file names an old location: .notebook/research/beta/CITES.md"* ]]
  [[ "$output" != *"memory-repoint"* ]] || return 1
  [[ "$output" != *"clean.md"* ]] || return 1

  # A memory file that names an old location is listed and the repoint command is named.
  printf 'research lives in .gaia/local/research/ today\n' > "$memory/has-old.md"
  run _move run
  [ "$status" -eq 0 ]
  [[ "$output" == *"memory file names an old location: $memory/has-old.md"* ]]
  [[ "$output" != *"clean.md"* ]] || return 1
  [[ "$output" == *"move.sh memory-repoint"* ]]
  # The move itself repoints nothing.
  grep -qF '.gaia/local/research/' "$memory/has-old.md"
}
