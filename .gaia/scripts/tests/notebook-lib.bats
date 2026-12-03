#!/usr/bin/env bats
#
# Catalog suite for the notebook library (.gaia/scripts/notebook/): the
# catalog schema and its corrupt-catalog refusal, the gitignore precondition,
# register and update semantics, and the unresolvable-main refusal. Paths,
# listing and the tree selector live in notebook-lib-paths.bats; locking and
# concurrent writers in notebook-lib-concurrency.bats.
#
# Every fixture is a throwaway git repository holding copies of the library
# and the two files it sources, at their real relative paths. Every library
# call names its tree through GAIA_NOTEBOOK_TREE or runs from inside the
# fixture, so no call can resolve the real checkout.
#
# Run under bash 5: bash .gaia/scripts/bats5.sh <this file> < /dev/null

bats_require_minimum_version 1.5.0

setup() {
  unset GAIA_NOTEBOOK_TREE GAIA_NOTEBOOK_MEMORY_DIR GAIA_NOTEBOOK_CATALOG_LOCK_HELD \
    GAIA_LEDGER_LOCK_FORCE_FALLBACK GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR
  SOURCE_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd -P)"
  SCRATCH="$(cd "$BATS_TEST_TMPDIR" && pwd -P)"
  # A cwd outside any repository: a call that ignored the tree selector would
  # fail to resolve rather than reach the checkout running this suite.
  cd "$SCRATCH" || return 1
  REPO="$(make_repo repo)"
  LIBRARY="$REPO/.gaia/scripts/notebook/notebook-lib.sh"
  CATALOG="$REPO/.notebook/catalog.json"
}

# make_repo <name> [no-ignore]: prints the physical path of a new fixture
# repository with the library committed, so a linked worktree carries it too.
make_repo() {
  local repository="$SCRATCH/$1" relative
  mkdir -p "$repository"
  git -C "$repository" init -q --initial-branch=main
  git -C "$repository" config user.email gaia-test@example.com
  git -C "$repository" config user.name "GAIA Test"
  git -C "$repository" config commit.gpgsign false
  : >"$SCRATCH/empty-excludes"
  git -C "$repository" config core.excludesFile "$SCRATCH/empty-excludes"
  if [ "${2:-}" != "no-ignore" ]; then
    printf '.notebook\n' >"$repository/.gitignore"
  else
    printf 'node_modules\n' >"$repository/.gitignore"
  fi
  mkdir -p "$repository/.gaia/scripts/notebook"
  for relative in .gaia/scripts/main-root-lib.sh .gaia/scripts/with-ledger-lock.sh .gaia/scripts/exclusive-lock-lib.sh \
    .gaia/scripts/notebook/notebook-lib.sh .gaia/scripts/notebook/notebook-lib-catalog.sh \
    .gaia/scripts/notebook/notebook-lib-paths.sh .gaia/scripts/notebook/legacy-roots.sh; do
    cp "$SOURCE_ROOT/$relative" "$repository/$relative"
  done
  git -C "$repository" add -A
  git -C "$repository" commit -q -m init
  printf '%s\n' "$(cd "$repository" && pwd -P)"
}

notebook() {
  GAIA_NOTEBOOK_TREE="$REPO" bash "$LIBRARY" "$@"
}

# notebook_sourced <shell text>: runs the text with the library sourced,
# against the fixture.
notebook_sourced() {
  GAIA_NOTEBOOK_TREE="$REPO" bash -c 'source "$1"; eval "$2"' _ "$LIBRARY" "$1"
}

in_directory() {
  local directory="$1"
  shift
  (cd "$directory" && "$@")
}

file_digest() {
  if [ ! -e "$1" ]; then
    printf 'absent\n'
    return 0
  fi
  { shasum -a 256 "$1" 2>/dev/null || sha256sum "$1"; } | cut -d' ' -f1
}

catalog_field() {
  jq -r "$1" "$CATALOG"
}

seed_old_stamps() {
  local updated
  updated="$(jq '.items |= map(. + {created_at: "2020-01-01T00:00:00Z", status_changed_at: "2020-01-01T00:00:00Z"})' "$CATALOG")"
  printf '%s\n' "$updated" >"$CATALOG"
}

# Every verb the dispatcher's usage line names, read from the library so a
# verb added there and missing here fails the coverage check below.
library_verbs() {
  run --separate-stderr bash "$LIBRARY" no-such-verb
  printf '%s\n' "$stderr" | sed -e 's/^[^{]*{//' -e 's/}[^}]*$//' | tr '|' '\n' \
    | sed -e 's/^ *//' | cut -d' ' -f1 | LC_ALL=C sort
}

# One valid invocation per verb except root and move-state, against a research row.
verb_invocations() {
  cat <<'EOF'
path research
get research 2026-10-01-topic
list research
folders research
register research 2026-10-01-topic active
set-status research 2026-10-01-topic closed
update research 2026-10-01-topic {}
classify .notebook/research/2026-10-01-topic
EOF
}

@test "register then set-status keeps one research row and restamps the status change" {
  run notebook register research 2026-10-01-topic active
  [ "$status" -eq 0 ]
  [ "$(catalog_field '[.items[] | select(.kind == "research")] | length')" = 1 ]
  [ "$(catalog_field '.items[0].status')" = active ]
  [ "$(catalog_field '.items[0].created_at')" = "$(catalog_field '.items[0].status_changed_at')" ]
  [ "$(catalog_field '.items[0].path')" = research/2026-10-01-topic ]
  [ "$(catalog_field 'has("move_complete")')" = false ]
  seed_old_stamps
  run notebook set-status research 2026-10-01-topic closed
  [ "$status" -eq 0 ]
  [ "$(catalog_field '[.items[] | select(.kind == "research")] | length')" = 1 ]
  [ "$(catalog_field '.items[0].status')" = closed ]
  local changed created
  changed="$(catalog_field '.items[0].status_changed_at')"
  created="$(catalog_field '.items[0].created_at')"
  [ "$created" = "2020-01-01T00:00:00Z" ]
  [ "$changed" != "$created" ]
  [[ "$changed" > "$created" ]]
}

@test "registering an existing research row leaves it unchanged" {
  run notebook register research 2026-10-01-topic active
  [ "$status" -eq 0 ]
  local before
  before="$(file_digest "$CATALOG")"
  run notebook register research 2026-10-01-topic closed
  [ "$status" -eq 0 ]
  [ "$(file_digest "$CATALOG")" = "$before" ]
}

@test "the verb invocation list covers every verb the dispatcher names" {
  local expected actual
  expected="$(library_verbs)"
  [ -n "$expected" ]
  actual="$({ verb_invocations | cut -d' ' -f1; printf 'root\nmove-state\n'; } | LC_ALL=C sort)"
  [ "$actual" = "$expected" ]
}

@test "a corrupt catalog makes list, register, update and set-status exit 4 and change nothing" {
  local corrupt_cases=(
    'not json at all'
    '{"version":2,"items":[]}'
    '{"version":1,"items":{}}'
    '{"version":1,"items":[{"kind":"widget","id":"x","status":"active"}]}'
  )
  local invocations=(
    'list research'
    'register research 2026-10-01-topic active'
    'update research 2026-10-01-topic {"status":"closed"}'
    'set-status research 2026-10-01-topic closed'
  )
  mkdir -p "$REPO/.notebook"
  local corrupt invocation before checked=0
  for corrupt in "${corrupt_cases[@]}"; do
    printf '%s\n' "$corrupt" >"$CATALOG"
    before="$(file_digest "$CATALOG")"
    for invocation in "${invocations[@]}"; do
      # shellcheck disable=SC2086
      run --separate-stderr notebook $invocation
      [ "$status" -eq 4 ] || { echo "'$corrupt' / '$invocation' exited $status"; return 1; }
      [[ "$stderr" == *GAIA_NOTEBOOK_CATALOG_CORRUPT* ]]
      [ "$(file_digest "$CATALOG")" = "$before" ]
      checked=$((checked + 1))
    done
  done
  [ "$checked" -eq $(( ${#corrupt_cases[@]} * ${#invocations[@]} )) ]
}

@test "a catalog left with spec and plan rows still reads, never returns them, and drops them on the next write" {
  mkdir -p "$REPO/.notebook"
  cat >"$CATALOG" <<'JSON'
{"version":1,"items":[
{"kind":"spec","id":"old-spec","path":"specs/old-spec","status":"active"},
{"kind":"research","id":"2026-10-01-topic","path":"research/2026-10-01-topic","status":"active"},
{"kind":"plan","id":"old-plan","path":"plans/old-plan","status":"active"}]}
JSON
  run --separate-stderr notebook list research
  [ "$status" -eq 0 ]
  [[ "$output" == *2026-10-01-topic* ]]
  run --separate-stderr notebook_sourced 'gaia_notebook_catalog_read | jq -r "[.items[].kind] | join(\",\")"'
  [ "$status" -eq 0 ]
  [ "$output" = research ]
  [ "$(catalog_field '.items | length')" = 3 ]
  run --separate-stderr notebook register research 2026-10-02-other active
  [ "$status" -eq 0 ]
  [ "$(catalog_field '[.items[].kind] | join(",")')" = research,research ]
}

@test "register refuses with 5 and creates nothing when main does not ignore .notebook" {
  REPO="$(make_repo unignored no-ignore)"
  LIBRARY="$REPO/.gaia/scripts/notebook/notebook-lib.sh"
  run --separate-stderr notebook register research 2026-10-01-topic active
  [ "$status" -eq 5 ]
  [[ "$stderr" == *".notebook"* ]]
  [[ "$stderr" == *".gitignore"* ]]
  [ ! -e "$REPO/.notebook" ]
  printf '.notebook\n' >>"$REPO/.gitignore"
  run notebook register research 2026-10-01-topic active
  [ "$status" -eq 0 ]
  [ -f "$REPO/.notebook/catalog.json" ]
}

@test "update refuses a missing row with 6, merges onto an existing row, and refuses a non-canonical status" {
  run notebook update research 2026-10-01-topic '{"status":"closed"}'
  [ "$status" -eq 6 ]
  run notebook register research 2026-10-01-topic active --subject "a subject" --extra '{"mystery":{"kept":true}}'
  [ "$status" -eq 0 ]
  seed_old_stamps
  run notebook update research 2026-10-01-topic '{"status":"pending"}'
  [ "$status" -eq 0 ]
  [ "$(catalog_field '.items[0].status')" = pending ]
  [ "$(catalog_field '.items[0].status_changed_at')" != "2020-01-01T00:00:00Z" ]
  [ "$(catalog_field '.items[0].created_at')" = "2020-01-01T00:00:00Z" ]
  [ "$(catalog_field '.items[0].mystery.kept')" = true ]
  [ "$(catalog_field '.items[0].subject')" = "a subject" ]
  seed_old_stamps
  run notebook update research 2026-10-01-topic '{"pr_number":12}'
  [ "$status" -eq 0 ]
  [ "$(catalog_field '.items[0].status_changed_at')" = "2020-01-01T00:00:00Z" ]
  run notebook update research 2026-10-01-topic '{"status":"closed","status_changed_at":"2021-01-01T00:00:00Z"}'
  [ "$status" -eq 0 ]
  [ "$(catalog_field '.items[0].status_changed_at')" = "2021-01-01T00:00:00Z" ]

  local before
  before="$(file_digest "$CATALOG")"
  run notebook update research 2026-10-01-topic '{"status":"draft"}'
  [ "$status" -eq 2 ]
  [ "$(file_digest "$CATALOG")" = "$before" ]
  run notebook update research 2026-10-01-topic '[1]'
  [ "$status" -eq 2 ]
  run notebook update research 2026-10-01-topic '{"id":"2026-10-02-other"}'
  [ "$status" -eq 2 ]
  [ "$(file_digest "$CATALOG")" = "$before" ]
}

@test "with the main root unresolvable every verb exits 1 and writes nothing" {
  local outside="$SCRATCH/not-a-repo" invocation count=0
  mkdir -p "$outside"
  run git -C "$outside" rev-parse --git-dir
  [ "$status" -ne 0 ]
  while IFS= read -r invocation; do
    # shellcheck disable=SC2086
    run in_directory "$outside" bash "$LIBRARY" $invocation
    [ "$status" -eq 1 ] || { echo "'$invocation' exited $status"; return 1; }
    count=$((count + 1))
  done < <(verb_invocations; printf 'root\nmove-state\n')
  [ "$count" -eq $(( $(verb_invocations | wc -l | tr -d ' ') + 2 )) ]
  [ -z "$(ls -A "$outside")" ]
  [ ! -e "$REPO/.notebook" ]
}

@test "register merges extra fields in one row and refuses reserved keys or a non-object" {
  run notebook_sourced 'gaia_notebook_register research 2026-10-05-topic active "t" "" "{\"source\":\"local\",\"mystery\":42}"'
  [ "$status" -eq 0 ]
  [ "$(catalog_field '.items | length')" = 1 ]
  [ "$(catalog_field '.items[0].source')" = local ]
  [ "$(catalog_field '.items[0].mystery')" = 42 ]
  [ "$(catalog_field '.items[0].subject')" = t ]
  [ "$(catalog_field '.items[0] | has("links")')" = false ]
  local before extra
  before="$(file_digest "$CATALOG")"
  for extra in '{"status":"closed"}' '{"id":"2026-10-07-topic"}' '[1]' 'not json'; do
    run notebook register research 2026-10-06-topic active --extra "$extra"
    [ "$status" -eq 2 ] || { echo "$extra -> $status"; return 1; }
  done
  run notebook register research 2026-10-06-topic active --links '"text"'
  [ "$status" -eq 2 ]
  run notebook register research 2026-10-06-topic abandoned-ish
  [ "$status" -eq 2 ]
  [ "$(file_digest "$CATALOG")" = "$before" ]
}

@test "get prints one row, list filters by status, and record_reap and snooze write their fields" {
  run notebook register research 2026-10-01-a active
  run notebook register research 2026-10-01-b closed
  run notebook get research 2026-10-01-a
  [ "$status" -eq 0 ]
  [ "$(printf '%s' "$output" | jq -r .status)" = active ]
  run notebook get research 2026-10-01-c
  [ "$status" -eq 1 ]
  run notebook list research --status closed
  [ "$status" -eq 0 ]
  [ "$(printf '%s' "$output" | jq -r '[.[].id] | join(",")')" = 2026-10-01-b ]
  run notebook list research --status bogus
  [ "$status" -eq 2 ]
  run notebook_sourced 'gaia_notebook_record_reap research 2026-10-01-b research-reaper && gaia_notebook_snooze 2026-10-01-a 2030-01-01T00:00:00Z'
  [ "$status" -eq 0 ]
  [ "$(catalog_field '.items[] | select(.id == "2026-10-01-b") | .reap.by')" = research-reaper ]
  [ "$(catalog_field '.items[] | select(.id == "2026-10-01-a") | .snoozed_until')" = 2030-01-01T00:00:00Z ]
}
