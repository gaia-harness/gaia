#!/usr/bin/env bats
#
# audit-run-archive.sh and its calls from the state reaper: a branch's audit
# run folders are saved under protected/audit-runs before its run folder is
# removed, and a run folder whose archive fails is kept.
#
# Every case builds its own main checkout under $BATS_TEST_TMPDIR, so nothing
# here reaches the real .gaia/local.
#
# Run under bash 5: `.gaia/scripts/bats5.sh .gaia/scripts/tests/audit-run-archive.bats`.
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

VERB_FILES="state-cleanup.sh state-reaper.sh state-reaper-classes.sh state-reaper-lib.sh main-root-lib.sh state-registry-lib.sh branch-name-lib.sh audit-key-lib.sh audit-loop-state-lib.sh exclusive-lock-lib.sh branch-authorship-lib.sh stash-reap-lib.sh with-ledger-lock.sh audit-run-archive.sh"

setup() {
  SCRIPT_DIRECTORY="$(cd "$(dirname "$BATS_TEST_FILENAME")/.." && pwd)"
  unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_PREFIX
  export GIT_CONFIG_GLOBAL=/dev/null
  export GIT_CONFIG_NOSYSTEM=1
  MAIN="$BATS_TEST_TMPDIR/main"
  LOCAL="$MAIN/.gaia/local"
  ARCHIVE="$SCRIPT_DIRECTORY/audit-run-archive.sh"
}

make_main() {
  local file
  git init -q -b trunk "$MAIN"
  git -C "$MAIN" -c user.name=fixture -c user.email=fixture@example.com commit -q --allow-empty -m init
  mkdir -p "$MAIN/.gaia/scripts/notebook" "$LOCAL"
  for file in $VERB_FILES; do
    cp "$SCRIPT_DIRECTORY/$file" "$MAIN/.gaia/scripts/$file" || return 1
  done
  cp "$SCRIPT_DIRECTORY"/notebook/*.sh "$MAIN/.gaia/scripts/notebook/" || return 1
  cp "$SCRIPT_DIRECTORY/../state-registry.json" "$MAIN/.gaia/state-registry.json" || return 1
  mkdir -p "$MAIN/.claude/hooks/lib"
  cp "$SCRIPT_DIRECTORY/../../.claude/hooks/lib/main-git-guard-stash.sh" "$MAIN/.claude/hooks/lib/" || return 1
}

# plant_run <key> <stamp>: one audit run folder with a file in it.
plant_run() {
  mkdir -p "$LOCAL/runs/$1/audit/$2/calls"
  printf '{"stamp":"%s"}\n' "$2" >"$LOCAL/runs/$1/audit/$2/calls/review.out.json"
}

# archived_file <key> <stamp> <path>: prints one file from an archived run.
archived_file() {
  tar -xzOf "$LOCAL/protected/audit-runs/$1/$2.tar.gz" "$2/$3"
}

# age_tree <relative> <days>: backdates every entry under a .gaia/local path.
age_tree() {
  local epoch stamp
  epoch=$(($(date +%s) - $2 * 86400 - 3600))
  stamp="$(date -r "$epoch" +%Y%m%d%H%M.%S 2>/dev/null || date -d "@$epoch" +%Y%m%d%H%M.%S)"
  find "$LOCAL/$1" -exec touch -h -t "$stamp" {} +
}

@test "a run stamp is archived again, beside its earlier archive, only once something in it changed; the files beside it and the review record on every call" {
  mkdir -p "$LOCAL"
  plant_run feat/one 2026-12-01T00-00-00.000Z
  printf 'loose\n' >"$LOCAL/runs/feat/one/audit/.marker"
  printf '{"pr":41}\n' >"$LOCAL/runs/feat/one/pr-review.json"
  # A stamp's machinery copy holds an audit folder of its own.
  mkdir -p "$LOCAL/runs/feat/one/audit/2026-12-01T00-00-00.000Z/machinery/.gaia/audit/prompts"

  run bash "$ARCHIVE" "$LOCAL" runs/feat/one
  [ "$status" -eq 0 ]
  [ "$(archived_file feat/one 2026-12-01T00-00-00.000Z calls/review.out.json)" = '{"stamp":"2026-12-01T00-00-00.000Z"}' ]
  [ "$(tar -xzOf "$LOCAL/protected/audit-runs/feat/one/audit-files.2026-12-01T00-00-00.000Z.tar.gz" .marker)" = loose ]
  [ "$(tar -xzOf "$LOCAL/protected/audit-runs/feat/one/pr-review-41.tar.gz" pr-review.json)" = '{"pr":41}' ]
  [ -e "$LOCAL/protected/audit-runs/feat/one/audit" ] && return 1

  # A stamp unchanged since its archive is left as it is.
  first_archive="$LOCAL/protected/audit-runs/feat/one/2026-12-01T00-00-00.000Z.tar.gz"
  touch -r "$first_archive" "$BATS_TEST_TMPDIR/archived-at"
  run bash "$ARCHIVE" "$LOCAL" runs/feat/one
  [ "$status" -eq 0 ]
  [ -z "$(find "$first_archive" -newer "$BATS_TEST_TMPDIR/archived-at")" ]
  [ "$(find "$LOCAL/protected/audit-runs/feat/one" -name '2026-12-01T00-00-00.000Z.*.tar.gz' | wc -l | tr -d ' ')" = 0 ]

  # A run still being written after its archive is archived again, and the
  # earlier archive is kept as it was, even when the run has since lost files;
  # a file restored with an old time still counts.
  printf 'changed\n' >"$LOCAL/runs/feat/one/audit/2026-12-01T00-00-00.000Z/calls/review.out.json"
  rm -rf "$LOCAL/runs/feat/one/audit/2026-12-01T00-00-00.000Z/machinery"
  plant_run feat/one 2026-12-02T00-00-00.000Z
  printf 'later\n' >"$LOCAL/runs/feat/one/audit/.marker"
  printf '{"pr":41,"later":true}\n' >"$LOCAL/runs/feat/one/pr-review.json"
  run bash "$ARCHIVE" "$LOCAL" runs/feat/one
  [ "$status" -eq 0 ]
  [ "$(archived_file feat/one 2026-12-01T00-00-00.000Z calls/review.out.json)" = '{"stamp":"2026-12-01T00-00-00.000Z"}' ]
  rearchived="$(find "$LOCAL/protected/audit-runs/feat/one" -name '2026-12-01T00-00-00.000Z.*.tar.gz')"
  [ "$(printf '%s\n' "$rearchived" | grep -c .)" = 1 ]
  [ "$(tar -xzOf "$rearchived" 2026-12-01T00-00-00.000Z/calls/review.out.json)" = changed ]
  tar -tzf "$first_archive" | grep -q '2026-12-01T00-00-00.000Z/machinery/'
  mkdir -p "$LOCAL/runs/feat/one/audit/2026-12-01T00-00-00.000Z/late"
  : >"$LOCAL/runs/feat/one/audit/2026-12-01T00-00-00.000Z/late/old.txt"
  touch -t 202001010000 "$LOCAL/runs/feat/one/audit/2026-12-01T00-00-00.000Z/late/old.txt" "$LOCAL/runs/feat/one/audit/2026-12-01T00-00-00.000Z/late" "$LOCAL/runs/feat/one/audit/2026-12-01T00-00-00.000Z"
  run bash "$ARCHIVE" "$LOCAL" runs/feat/one
  [ "$status" -eq 0 ]
  [ "$(find "$LOCAL/protected/audit-runs/feat/one" -name '2026-12-01T00-00-00.000Z.*.tar.gz' | wc -l | tr -d ' ')" = 2 ]
  [ "$(archived_file feat/one 2026-12-02T00-00-00.000Z calls/review.out.json)" = '{"stamp":"2026-12-02T00-00-00.000Z"}' ]
  [ "$(tar -xzOf "$LOCAL/protected/audit-runs/feat/one/audit-files.2026-12-02T00-00-00.000Z.tar.gz" .marker)" = later ]
  [ "$(tar -xzOf "$LOCAL/protected/audit-runs/feat/one/pr-review-41.tar.gz" pr-review.json)" = '{"pr":41,"later":true}' ]
}

@test "a review record with no pull request number is archived under one name however often it is archived" {
  mkdir -p "$LOCAL/runs/feat/loose"
  printf '{"pr":null}\n' >"$LOCAL/runs/feat/loose/pr-review.json"
  run bash "$ARCHIVE" "$LOCAL" runs/feat/loose
  [ "$status" -eq 0 ]
  run bash "$ARCHIVE" "$LOCAL" runs/feat/loose
  [ "$status" -eq 0 ]
  [ "$(find "$LOCAL/protected/audit-runs/feat/loose" -type f -name 'pr-review-unnumbered-*.tar.gz' | wc -l | tr -d ' ')" = 1 ]
}

@test "a reused branch name keeps the earlier pull request's review record and loose files" {
  mkdir -p "$LOCAL"
  plant_run chore/deps 2026-12-01T00-00-00.000Z
  printf 'first\n' >"$LOCAL/runs/chore/deps/audit/.marker"
  printf '{"pr":10}\n' >"$LOCAL/runs/chore/deps/pr-review.json"
  run bash "$ARCHIVE" "$LOCAL" runs/chore/deps
  [ "$status" -eq 0 ]
  rm -rf "$LOCAL/runs/chore/deps"

  plant_run chore/deps 2026-12-09T00-00-00.000Z
  printf 'second\n' >"$LOCAL/runs/chore/deps/audit/.marker"
  printf '{"pr":20}\n' >"$LOCAL/runs/chore/deps/pr-review.json"
  run bash "$ARCHIVE" "$LOCAL" runs/chore/deps
  [ "$status" -eq 0 ]
  [ "$(tar -xzOf "$LOCAL/protected/audit-runs/chore/deps/pr-review-10.tar.gz" pr-review.json)" = '{"pr":10}' ]
  [ "$(tar -xzOf "$LOCAL/protected/audit-runs/chore/deps/pr-review-20.tar.gz" pr-review.json)" = '{"pr":20}' ]
  [ "$(tar -xzOf "$LOCAL/protected/audit-runs/chore/deps/audit-files.2026-12-01T00-00-00.000Z.tar.gz" .marker)" = first ]
  [ "$(tar -xzOf "$LOCAL/protected/audit-runs/chore/deps/audit-files.2026-12-09T00-00-00.000Z.tar.gz" .marker)" = second ]
}

@test "a run entry with no audit folder archives nothing and succeeds; a path outside runs/ is a usage error" {
  mkdir -p "$LOCAL/runs/feat/plain"
  : >"$LOCAL/runs/feat/plain/STATE.md"
  run bash "$ARCHIVE" "$LOCAL" runs/feat/plain
  [ "$status" -eq 0 ]
  [ ! -e "$LOCAL/protected/audit-runs" ]

  # An empty audit folder writes nothing, so no archive folder is made.
  mkdir -p "$LOCAL/runs/feat/empty/audit"
  run bash "$ARCHIVE" "$LOCAL" runs/feat/empty
  [ "$status" -eq 0 ]
  [ ! -e "$LOCAL/protected/audit-runs" ]

  run bash "$ARCHIVE" "$LOCAL" protected/audit
  [ "$status" -eq 2 ]
}

@test "a branch with an audit path component is archived, named as the entry or below a prefix" {
  mkdir -p "$LOCAL"
  plant_run feat/audit 2026-12-01T00-00-00.000Z
  plant_run x/audit/y 2026-12-02T00-00-00.000Z
  # The branch x/audit's own run folder, below the prefix x.
  plant_run x/audit 2026-12-03T00-00-00.000Z
  : >"$LOCAL/runs/x/audit/STATE.md"
  printf '{"pr":9}\n' >"$LOCAL/runs/x/audit/pr-review.json"

  run bash "$ARCHIVE" "$LOCAL" runs/feat/audit
  [ "$status" -eq 0 ]
  [ "$(archived_file feat/audit 2026-12-01T00-00-00.000Z calls/review.out.json)" = '{"stamp":"2026-12-01T00-00-00.000Z"}' ]

  run bash "$ARCHIVE" "$LOCAL" runs/x
  [ "$status" -eq 0 ]
  [ "$(archived_file x/audit/y 2026-12-02T00-00-00.000Z calls/review.out.json)" = '{"stamp":"2026-12-02T00-00-00.000Z"}' ]
  [ "$(tar -xzOf "$LOCAL/protected/audit-runs/x/audit/pr-review-9.tar.gz" pr-review.json)" = '{"pr":9}' ]
  # The prefix's `audit` folder is a branch's run folder, never a stamp or
  # loose files of x.
  [ "$(find "$LOCAL/protected/audit-runs/x" -maxdepth 1 -type f | wc -l | tr -d ' ')" = 0 ]

  # The branch z/audit with no runs yet: its files are neither z's nor its own.
  mkdir -p "$LOCAL/runs/z/audit"
  : >"$LOCAL/runs/z/audit/STATE.md"
  run bash "$ARCHIVE" "$LOCAL" runs/z
  [ "$status" -eq 0 ]
  [ ! -e "$LOCAL/protected/audit-runs/z" ]
}

# bats test_tags=protected
@test "a killed run's child settings files are never archived, and the archives are readable only by their owner" {
  mkdir -p "$LOCAL"
  plant_run feat/killed 2026-12-01T00-00-00.000Z
  printf '{"env":"secret"}\n' >"$LOCAL/runs/feat/killed/audit/2026-12-01T00-00-00.000Z/write-settings.json"
  printf '{"env":"secret"}\n' >"$LOCAL/runs/feat/killed/audit/2026-12-01T00-00-00.000Z/read-only-settings.json"

  run bash "$ARCHIVE" "$LOCAL" runs/feat/killed
  [ "$status" -eq 0 ]
  local tarball="$LOCAL/protected/audit-runs/feat/killed/2026-12-01T00-00-00.000Z.tar.gz"
  tar -tzf "$tarball" | grep -q 'calls/review.out.json' || return 1
  tar -tzf "$tarball" | grep -q 'settings.json' && return 1
  [ "$(find "$tarball" -perm 600)" = "$tarball" ]
}

@test "the archive leaves out exactly the child settings files the audit driver writes" {
  local isolation="$SCRIPT_DIRECTORY/../cli/src/audit/isolation.ts" written excluded
  written="$(grep -oE "'[a-z-]+-settings\.json'" "$isolation" | tr -d "'" | sort -u)"
  excluded="$(grep -oE -- '--exclude=[a-z-]+-settings\.json' "$ARCHIVE" | sed 's/^--exclude=//' | sort -u)"
  [ -n "$written" ]
  [ "$written" = "$excluded" ]
}

@test "a folder the walk cannot read fails the archive" {
  # A root process reads a mode-000 folder, so nothing would fail.
  [ "$(id -u)" -ne 0 ] || skip 'runs as root'
  mkdir -p "$LOCAL/runs/feat/locked"
  plant_run feat/open 2026-12-01T00-00-00.000Z
  chmod 000 "$LOCAL/runs/feat/locked"

  run bash "$ARCHIVE" "$LOCAL" runs/feat
  chmod 755 "$LOCAL/runs/feat/locked"
  [ "$status" -eq 1 ]
  [ -f "$LOCAL/protected/audit-runs/feat/open/2026-12-01T00-00-00.000Z.tar.gz" ]
}

@test "the post-merge cleanup archives a merged branch's audit runs before it removes the run folder" {
  make_main
  plant_run feat/merged 2026-12-03T00-00-00.000Z

  run bash "$MAIN/.gaia/scripts/state-cleanup.sh" --branch feat/merged
  [ "$status" -eq 0 ]
  [ ! -e "$LOCAL/runs/feat/merged" ]
  [ "$(archived_file feat/merged 2026-12-03T00-00-00.000Z calls/review.out.json)" = '{"stamp":"2026-12-03T00-00-00.000Z"}' ]
}

# bats test_tags=protected
@test "the backstop reaper archives every branch's runs under a prefix folder it removes whole" {
  make_main
  local age_days
  age_days=$(($(jq -r '.entries[] | select(.id == "runs") | .retention.days' "$MAIN/.gaia/state-registry.json") + 1))
  plant_run feat/x 2026-12-03T00-00-00.000Z
  plant_run feat/y 2026-12-04T00-00-00.000Z
  printf '{"pr":7}\n' >"$LOCAL/runs/feat/y/pr-review.json"
  age_tree runs/feat "$age_days"

  run bash "$MAIN/.gaia/scripts/state-reaper.sh" </dev/null
  [ "$status" -eq 0 ]
  [ ! -e "$LOCAL/runs/feat" ]
  [ "$(archived_file feat/x 2026-12-03T00-00-00.000Z calls/review.out.json)" = '{"stamp":"2026-12-03T00-00-00.000Z"}' ]
  [ "$(archived_file feat/y 2026-12-04T00-00-00.000Z calls/review.out.json)" = '{"stamp":"2026-12-04T00-00-00.000Z"}' ]
  [ "$(tar -xzOf "$LOCAL/protected/audit-runs/feat/y/pr-review-7.tar.gz" pr-review.json)" = '{"pr":7}' ]
}

@test "the backstop reaper keeps a prefix folder whose audit runs cannot be archived" {
  make_main
  local age_days
  age_days=$(($(jq -r '.entries[] | select(.id == "runs") | .retention.days' "$MAIN/.gaia/state-registry.json") + 1))
  plant_run feat/x 2026-12-03T00-00-00.000Z
  age_tree runs/feat "$age_days"
  mkdir -p "$LOCAL/protected"
  # A file where the archive folder belongs makes every write fail.
  : >"$LOCAL/protected/audit-runs"

  run bash "$MAIN/.gaia/scripts/state-reaper.sh" </dev/null
  [ "$status" -eq 0 ]
  [ -f "$LOCAL/runs/feat/x/audit/2026-12-03T00-00-00.000Z/calls/review.out.json" ]
  # The reaper runs detached with its output discarded, so its record is the
  # only place the kept folder is named.
  jq -e '.skipped | any(test("^runs/feat: its audit runs could not be archived$"))' "$LOCAL/cache/state-reaper/last-run.json" >/dev/null
}

@test "the post-merge cleanup keeps a run folder it cannot read through" {
  # A root process reads a mode-000 folder, so nothing would fail.
  [ "$(id -u)" -ne 0 ] || skip 'runs as root'
  make_main
  mkdir -p "$LOCAL/runs/feat/merged/locked"
  plant_run feat/merged/locked/inner 2026-12-03T00-00-00.000Z
  : >"$LOCAL/runs/feat/merged/STATE.md"
  chmod 000 "$LOCAL/runs/feat/merged/locked"

  run bash "$MAIN/.gaia/scripts/state-cleanup.sh" --branch feat/merged
  chmod 755 "$LOCAL/runs/feat/merged/locked"
  [ "$status" -eq 0 ]
  # Kept whole: a removal would take the readable files beside it.
  [ -f "$LOCAL/runs/feat/merged/STATE.md" ]
}

# bats test_tags=protected
@test "a run folder whose audit runs cannot be archived is kept, not removed" {
  make_main
  plant_run feat/merged 2026-12-03T00-00-00.000Z
  mkdir -p "$LOCAL/protected"
  # A file where the archive folder belongs makes every write fail.
  : >"$LOCAL/protected/audit-runs"

  run bash "$MAIN/.gaia/scripts/state-cleanup.sh" --branch feat/merged
  [ "$status" -eq 0 ]
  grep -qF 'refused runs/feat/merged: its audit runs could not be archived' <<<"$output" || return 1
  [ -f "$LOCAL/runs/feat/merged/audit/2026-12-03T00-00-00.000Z/calls/review.out.json" ]
}
