#!/usr/bin/env bats
#
# Suite for .gaia/scripts/worktree-ports-lib.sh: the slot ledger, lock, reclaim
# predicate, stale-marker retirement, port file and SITE_URL derivation.
# Fixtures are throwaway git repositories with real linked worktrees under
# $BATS_TEST_TMPDIR; GAIA_PORTS_STATE_DIRECTORY keeps state out of this repository.
#
# Run: bash .gaia/scripts/bats5.sh .gaia/scripts/tests/worktree-ports-lib.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/scripts/worktree-ports-lib.sh"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/helpers/non-exclusive-mkdir.sh"
  STATE="$BATS_TEST_TMPDIR/state"
  export GAIA_PORTS_STATE_DIRECTORY="$STATE"
  unset GAIA_PORTS_DEV_BASE_PORT GAIA_PORTS_STORYBOOK_BASE_PORT SITE_URL
  mkdir -p "$BATS_TEST_TMPDIR/main/apps/web" "$BATS_TEST_TMPDIR/trees"
  git init -q -b main "$BATS_TEST_TMPDIR/main"
  FIXTURE_MAIN="$(cd "$BATS_TEST_TMPDIR/main" && pwd -P)"
  : >"$FIXTURE_MAIN/apps/web/react-router.config.ts"
  fixture_git add -A
  fixture_git commit -q -m base
}

fixture_git() {
  git -C "$FIXTURE_MAIN" -c user.email=gaia-test@example.com -c user.name="GAIA Test" -c commit.gpgsign=false "$@"
}

# add_worktree <name>: a linked worktree; prints its physical path.
add_worktree() {
  fixture_git worktree add -q -b "$1" "$BATS_TEST_TMPDIR/trees/$1" >/dev/null 2>&1 || return 1
  ( cd "$BATS_TEST_TMPDIR/trees/$1" && pwd -P )
}

ledger_line_count_for_slot() {
  grep -c -- "^$1"$'\t' "$STATE/slots.tsv"
}

# use_state <name>: points the ledger, and the machine claims derived from it, at a fresh directory.
use_state() {
  STATE="$BATS_TEST_TMPDIR/$1"
  export GAIA_PORTS_STATE_DIRECTORY="$STATE"
}

@test "slot assignment: first and second, byte-identical re-assign, lowest free reused, foreign listener skips, exhaustion" {
  echo "case: first and second, re-assigning the first is byte-identical"
  tree_one="$(add_worktree one)"
  tree_two="$(add_worktree two)"
  run gaia_ports_assign_slot "$STATE" "$tree_one"
  [ "$status" -eq 0 ]
  [ "$output" = "1" ]
  run gaia_ports_assign_slot "$STATE" "$tree_two"
  [ "$status" -eq 0 ]
  [ "$output" = "2" ]
  cp "$STATE/slots.tsv" "$BATS_TEST_TMPDIR/before.tsv"
  run gaia_ports_assign_slot "$STATE" "$tree_one"
  [ "$status" -eq 0 ]
  [ "$output" = "1" ]
  cmp -s "$STATE/slots.tsv" "$BATS_TEST_TMPDIR/before.tsv"

  echo "case: the lowest free slot is reused after reclaim and appears once"
  use_state state-reuse
  tree_one="$(add_worktree reuse-one)"
  tree_two="$(add_worktree reuse-two)"
  gaia_ports_assign_slot "$STATE" "$tree_one" >/dev/null
  gaia_ports_assign_slot "$STATE" "$tree_two" >/dev/null
  rm -rf "$tree_one"
  gaia_ports_reclaim "$STATE" "$FIXTURE_MAIN" >/dev/null
  tree_three="$(add_worktree reuse-three)"
  run gaia_ports_assign_slot "$STATE" "$tree_three"
  [ "$status" -eq 0 ]
  [ "$output" = "1" ]
  [ "$(ledger_line_count_for_slot 1)" -eq 1 ]
  [ "$(ledger_line_count_for_slot 2)" -eq 1 ]

  echo "case: exhaustion is rc 1 and appends nothing"
  use_state state-exhaustion
  mkdir -p "$STATE"
  slot=1
  : >"$STATE/slots.tsv"
  while [ "$slot" -le 99 ]; do
    printf '%s\t/fake/tree-%s\tmarker\n' "$slot" "$slot" >>"$STATE/slots.tsv"
    slot=$((slot + 1))
  done
  [ "$(wc -l <"$STATE/slots.tsv" | tr -d ' ')" -eq 99 ]
  cp "$STATE/slots.tsv" "$BATS_TEST_TMPDIR/before.tsv"
  tree_one="$(add_worktree exhaustion-one)"
  run gaia_ports_assign_slot "$STATE" "$tree_one"
  [ "$status" -eq 1 ]
  cmp -s "$STATE/slots.tsv" "$BATS_TEST_TMPDIR/before.tsv"

  echo "case: a foreign listener on a dev or Storybook port skips the slot for a new tree"
  use_state state-foreign
  gaia_server_listener_owner() {
    printf '%s\n' "$*" >>"$BATS_TEST_TMPDIR/probe.log"
    if [ "$1" = "$FOREIGN_PORT" ]; then
      printf 'foreign 123 /elsewhere\n'
    else
      printf 'free\n'
    fi
  }
  tree_one="$(add_worktree foreign-one)"
  tree_two="$(add_worktree foreign-two)"
  tree_three="$(add_worktree foreign-three)"

  FOREIGN_PORT=5174
  run gaia_ports_assign_slot "$STATE" "$tree_one"
  [ "$status" -eq 0 ]
  [ "$output" = "2" ]

  FOREIGN_PORT=none
  run gaia_ports_assign_slot "$STATE" "$tree_two"
  [ "$status" -eq 0 ]
  [ "$output" = "1" ]

  # An existing holder keeps its slot with no probe even while the port reads foreign.
  FOREIGN_PORT=5174
  rm -f "$BATS_TEST_TMPDIR/probe.log"
  run gaia_ports_assign_slot "$STATE" "$tree_two"
  [ "$status" -eq 0 ]
  [ "$output" = "1" ]
  [ -e "$BATS_TEST_TMPDIR/probe.log" ] && return 1

  # A Storybook port held by a foreign listener skips the slot as well.
  FOREIGN_PORT=6009
  run gaia_ports_assign_slot "$STATE" "$tree_three"
  [ "$status" -eq 0 ]
  [ "$output" = "4" ]
}

@test "reclaim: removed or unlisted entries retired with tombstones, git failure changes nothing" {
  echo "case: removed directories are retired with tombstones, locked or not"
  tree_a="$(add_worktree a)"
  tree_b="$(add_worktree b)"
  tree_c="$(add_worktree c)"
  tree_d="$(add_worktree d)"
  for tree in "$tree_a" "$tree_b" "$tree_c" "$tree_d"; do
    gaia_ports_assign_slot "$STATE" "$tree" >/dev/null
  done
  fixture_git worktree lock "$tree_b"
  fixture_git worktree lock "$tree_c"
  rm -rf "$tree_a" "$tree_b"

  run gaia_ports_reclaim "$STATE" "$FIXTURE_MAIN"
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf '1\t%s\n2\t%s' "$tree_a" "$tree_b")" ]

  # The locked tree with an existing directory and the plain registered tree survive.
  grep -qF -- "$tree_c" "$STATE/slots.tsv"
  grep -qF -- "$tree_d" "$STATE/slots.tsv"
  grep -qF -- "$tree_a" "$STATE/slots.tsv" && return 1
  grep -qF -- "$tree_b" "$STATE/slots.tsv" && return 1

  now="$(date +%s)"
  for expected in "1 $tree_a" "2 $tree_b"; do
    slot="${expected%% *}"
    root="${expected#* }"
    tombstone="$(ls "$STATE"/tombstones/"$slot".*.tsv)"
    [ -f "$tombstone" ]
    IFS=$'\t' read -r recorded_slot recorded_root recorded_epoch <"$tombstone"
    [ "$recorded_slot" = "$slot" ]
    [ "$recorded_root" = "$root" ]
    [ "$tombstone" = "$STATE/tombstones/$slot.$recorded_epoch.tsv" ]
    [ "$((now - recorded_epoch))" -le 10 ]
    [ "$((now - recorded_epoch))" -ge -2 ]
  done

  echo "case: an entry for a path git does not list is removed though its directory exists"
  use_state state-unlisted
  tree_one="$(add_worktree unlisted-one)"
  gaia_ports_assign_slot "$STATE" "$tree_one" >/dev/null
  mkdir -p "$BATS_TEST_TMPDIR/stranger"
  stranger="$(cd "$BATS_TEST_TMPDIR/stranger" && pwd -P)"
  printf '7\t%s\tmarker\n' "$stranger" >>"$STATE/slots.tsv"

  run gaia_ports_reclaim "$STATE" "$FIXTURE_MAIN"
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf '7\t%s' "$stranger")" ]
  [ -d "$stranger" ]
  grep -qF -- "$stranger" "$STATE/slots.tsv" && return 1
  grep -qF -- "$tree_one" "$STATE/slots.tsv"

  echo "case: git failing to list worktrees changes nothing"
  use_state state-git-failure
  tree_one="$(add_worktree git-failure-one)"
  gaia_ports_assign_slot "$STATE" "$tree_one" >/dev/null
  cp "$STATE/slots.tsv" "$BATS_TEST_TMPDIR/before.tsv"
  run gaia_ports_reclaim "$STATE" "$BATS_TEST_TMPDIR/not-a-repository"
  [ "$status" -eq 1 ]
  cmp -s "$STATE/slots.tsv" "$BATS_TEST_TMPDIR/before.tsv"
}

# add_other_project_tree <name>: a linked worktree of a second GAIA project
# with its own ledger; prints its physical path.
add_other_project_tree() {
  local other_main="$BATS_TEST_TMPDIR/other-main"
  if [ ! -d "$other_main/.git" ]; then
    git init -q -b main "$other_main"
    git -C "$other_main" -c user.email=gaia-test@example.com -c user.name="GAIA Test" -c commit.gpgsign=false commit -q --allow-empty -m base
  fi
  git -C "$other_main" worktree add -q -b "$1" "$BATS_TEST_TMPDIR/other-trees/$1" >/dev/null 2>&1 || return 1
  ( cd "$BATS_TEST_TMPDIR/other-trees/$1" && pwd -P )
}

@test "machine claim: another project's live claim is skipped, stale or missing claims are reused or taken, reclaim releases" {
  export GAIA_PORTS_MACHINE_DIRECTORY="$BATS_TEST_TMPDIR/machine"

  echo "case: a slot another project's live tree holds is skipped for a new tree"
  other_tree="$(add_other_project_tree elsewhere)"
  run gaia_ports_assign_slot "$BATS_TEST_TMPDIR/other-state" "$other_tree"
  [ "$status" -eq 0 ]
  [ "$output" = "1" ]

  tree_one="$(add_worktree one)"
  run gaia_ports_assign_slot "$STATE" "$tree_one"
  [ "$status" -eq 0 ]
  [ "$output" = "2" ]
  [ "$(cut -f1 "$GAIA_PORTS_MACHINE_DIRECTORY/slot-1")" = "$other_tree" ]
  [ "$(cut -f1 "$GAIA_PORTS_MACHINE_DIRECTORY/slot-2")" = "$tree_one" ]

  echo "case: an existing entry whose slot another project claims moves to the next free slot"
  use_state state-collision
  export GAIA_PORTS_MACHINE_DIRECTORY="$BATS_TEST_TMPDIR/machine-collision"
  tree_one="$(add_worktree collision-one)"
  gaia_ports_assign_slot "$STATE" "$tree_one" >/dev/null
  # A collision written before machine claims existed: the other project's
  # tree took slot 1 without a claim from this one on record.
  rm -f "$GAIA_PORTS_MACHINE_DIRECTORY/slot-1"
  other_tree="$(add_other_project_tree collision-elsewhere)"
  [ "$(gaia_ports_assign_slot "$BATS_TEST_TMPDIR/other-state-collision" "$other_tree")" = "1" ]

  run gaia_ports_assign_slot "$STATE" "$tree_one"
  [ "$status" -eq 0 ]
  [ "$output" = "2" ]
  [ "$(grep -c -- "$tree_one" "$STATE/slots.tsv")" -eq 1 ]
  [ "$(ledger_line_count_for_slot 2)" -eq 1 ]
  [ "$(cut -f1 "$GAIA_PORTS_MACHINE_DIRECTORY/slot-1")" = "$other_tree" ]

  # The holder of the claim keeps its slot on re-entry.
  run gaia_ports_assign_slot "$BATS_TEST_TMPDIR/other-state-collision" "$other_tree"
  [ "$output" = "1" ]

  echo "case: an existing entry with no claim on record takes one and keeps its slot"
  use_state state-unclaimed
  export GAIA_PORTS_MACHINE_DIRECTORY="$BATS_TEST_TMPDIR/machine-unclaimed"
  tree_one="$(add_worktree unclaimed-one)"
  gaia_ports_assign_slot "$STATE" "$tree_one" >/dev/null
  rm -rf "$GAIA_PORTS_MACHINE_DIRECTORY"
  run gaia_ports_assign_slot "$STATE" "$tree_one"
  [ "$output" = "1" ]
  [ "$(cut -f1 "$GAIA_PORTS_MACHINE_DIRECTORY/slot-1")" = "$tree_one" ]

  echo "case: a claim naming a removed tree is stale and the slot is reused"
  use_state state-stale-claim
  export GAIA_PORTS_MACHINE_DIRECTORY="$BATS_TEST_TMPDIR/machine-stale-claim"
  mkdir -p "$GAIA_PORTS_MACHINE_DIRECTORY"
  printf '%s\tmarker\n' "$BATS_TEST_TMPDIR/removed-tree" >"$GAIA_PORTS_MACHINE_DIRECTORY/slot-1"
  tree_one="$(add_worktree stale-claim-one)"
  run gaia_ports_assign_slot "$STATE" "$tree_one"
  [ "$output" = "1" ]
  [ "$(cut -f1 "$GAIA_PORTS_MACHINE_DIRECTORY/slot-1")" = "$tree_one" ]

  echo "case: reclaim and stale-marker retirement release the tree's claim"
  use_state state-release
  export GAIA_PORTS_MACHINE_DIRECTORY="$BATS_TEST_TMPDIR/machine-release"
  tree_one="$(add_worktree release-one)"
  tree_two="$(add_worktree release-two)"
  gaia_ports_assign_slot "$STATE" "$tree_one" >/dev/null
  gaia_ports_assign_slot "$STATE" "$tree_two" >/dev/null
  [ -f "$GAIA_PORTS_MACHINE_DIRECTORY/slot-1" ]
  [ -f "$GAIA_PORTS_MACHINE_DIRECTORY/slot-2" ]

  rm -rf "$tree_one"
  gaia_ports_reclaim "$STATE" "$FIXTURE_MAIN" >/dev/null
  [ -e "$GAIA_PORTS_MACHINE_DIRECTORY/slot-1" ] && return 1

  fixture_git worktree remove --force "$tree_two"
  sleep 1.1
  fixture_git worktree add -q -b recreated-release "$tree_two" >/dev/null 2>&1
  gaia_ports_retire_stale_entry "$STATE" "$tree_two"
  [ -e "$GAIA_PORTS_MACHINE_DIRECTORY/slot-2" ] && return 1
  true
}

@test "state and machine directory resolution precedence" {
  echo "case: machine directory, the seam wins, then the state seam, then XDG_STATE_HOME, then HOME"
  export GAIA_PORTS_MACHINE_DIRECTORY=/machine-seam
  [ "$(gaia_ports_machine_directory)" = "/machine-seam" ]
  unset GAIA_PORTS_MACHINE_DIRECTORY
  [ "$(gaia_ports_machine_directory)" = "$STATE/machine" ]
  unset GAIA_PORTS_STATE_DIRECTORY
  [ "$(XDG_STATE_HOME=/xdg gaia_ports_machine_directory)" = "/xdg/gaia/ports" ]
  [ "$(XDG_STATE_HOME='' HOME=/home-directory gaia_ports_machine_directory)" = "/home-directory/.local/state/gaia/ports" ]

  echo "case: state directory, the seam wins and otherwise the main root's ports folder is named"
  export GAIA_PORTS_STATE_DIRECTORY="$STATE"
  run gaia_ports_state_directory "$FIXTURE_MAIN"
  [ "$output" = "$STATE" ]
  unset GAIA_PORTS_STATE_DIRECTORY
  tree_one="$(add_worktree one)"
  run gaia_ports_state_directory "$tree_one"
  [ "$status" -eq 0 ]
  [ "$output" = "$FIXTURE_MAIN/.gaia/local/ports" ]
  run gaia_ports_state_directory "$BATS_TEST_TMPDIR/not-a-repository"
  [ "$status" -eq 1 ]
}

@test "stale marker: a recreated worktree is retired, a matching marker retires nothing" {
  echo "case: a recreated worktree is retired by its marker and assigned afresh"
  tree_one="$(add_worktree one)"
  gaia_ports_assign_slot "$STATE" "$tree_one" >/dev/null
  marker_before="$(gaia_ports_tree_marker "$tree_one")"
  fixture_git worktree remove --force "$tree_one"
  sleep 1.1
  fixture_git worktree add -q -b recreated "$tree_one" >/dev/null 2>&1
  marker_after="$(gaia_ports_tree_marker "$tree_one")"
  [ -n "$marker_before" ]
  [ -n "$marker_after" ]
  [ "$marker_before" != "$marker_after" ]

  run gaia_ports_retire_stale_entry "$STATE" "$tree_one"
  [ "$status" -eq 0 ]
  grep -qF -- "$tree_one" "$STATE/slots.tsv" && return 1
  tombstone="$(ls "$STATE"/tombstones/1.*.tsv)"
  IFS=$'\t' read -r recorded_slot recorded_root recorded_epoch <"$tombstone"
  [ "$recorded_slot" = "1" ]
  [ "$recorded_root" = "$tree_one" ]
  now="$(date +%s)"
  [ "$((now - recorded_epoch))" -le 5 ]
  [ "$((now - recorded_epoch))" -ge -2 ]

  run gaia_ports_assign_slot "$STATE" "$tree_one"
  [ "$status" -eq 0 ]
  [ "$output" = "1" ]
  IFS=$'\t' read -r _ _ recorded_marker <"$STATE/slots.tsv"
  [ "$recorded_marker" = "$marker_after" ]

  echo "case: a matching marker retires nothing and writes no tombstone"
  use_state state-matching-marker
  tree_two="$(add_worktree two)"
  gaia_ports_assign_slot "$STATE" "$tree_two" >/dev/null
  mkdir -p "$STATE/tombstones"
  before="$(ls "$STATE/tombstones" | wc -l | tr -d ' ')"
  run gaia_ports_retire_stale_entry "$STATE" "$tree_two"
  [ "$status" -eq 1 ]
  [ "$(ls "$STATE/tombstones" | wc -l | tr -d ' ')" = "$before" ]
  grep -qF -- "$tree_two" "$STATE/slots.tsv"
}

@test "lock: held lock times out or stops a second taker, a stale lock is broken" {
  export GAIA_PORTS_LOCK_DEADLINE_SECONDS=1

  echo "case: a held lock times out near the deadline"
  use_state state-lock-timeout
  mkdir -p "$STATE/slots.lock"
  start="$(date +%s)"
  run gaia_ports_lock "$STATE"
  [ "$status" -eq 1 ]
  [ "$(($(date +%s) - start))" -le 3 ]
  [ -d "$STATE/slots.lock" ]

  echo "case: a lock past a minute old is broken and taken, and unlock releases it"
  use_state state-lock-stale
  mkdir -p "$STATE/slots.lock"
  touch -t 200001010000 "$STATE/slots.lock"
  run gaia_ports_lock "$STATE"
  [ "$status" -eq 0 ]
  [ -d "$STATE/slots.lock" ]
  [ -z "$(find "$STATE/slots.lock" -maxdepth 0 -mmin +1)" ]
  gaia_ports_unlock "$STATE"
  [ -d "$STATE/slots.lock" ] && return 1
  run gaia_ports_lock "$STATE"
  [ "$status" -eq 0 ]

  echo "case: a held lock stops a second taker, with a non-exclusive mkdir first on PATH"
  use_state state-lock-second
  PATH="$(non_exclusive_mkdir_path)"
  gaia_ports_lock "$STATE"
  run gaia_ports_lock "$STATE"
  [ "$status" -eq 1 ]
  gaia_ports_unlock "$STATE"
  [ -d "$STATE/slots.lock" ] && return 1
  true
}

@test "port file: written in the exact format and read back" {
  run gaia_ports_write_file "$FIXTURE_MAIN" 3
  [ "$status" -eq 0 ]
  file="$FIXTURE_MAIN/apps/web/.gaia-ports"
  expected="$(printf '%s\n' \
    '# GAIA per-worktree ports, written by worktree provisioning on every entry. Edits are overwritten.' \
    'GAIA_PORT_SLOT=3' \
    'DEV_PORT=5176' \
    'STORYBOOK_PORT=6009' \
    'SITE_URL=http://localhost:5176')"
  [ "$(cat "$file")" = "$expected" ]
  run gaia_ports_read_file "$file"
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf '3\t5176\t6009\thttp://localhost:5176')" ]
  run gaia_ports_file_path "$FIXTURE_MAIN"
  [ "$output" = "$file" ]
}

@test "port file read: absent is rc 1, malformed shapes rc 2, valid rc 0" {
  echo "case: absent is rc 1"
  run gaia_ports_read_file "$BATS_TEST_TMPDIR/missing-file"
  [ "$status" -eq 1 ]

  echo "case: every malformed shape is rc 2 and the valid shape is rc 0"
  file="$BATS_TEST_TMPDIR/ports-file"
  valid=$'GAIA_PORT_SLOT=1\nDEV_PORT=5174\nSTORYBOOK_PORT=6007\nSITE_URL=http://localhost:5174\n'
  printf '%s' "$valid" >"$file"
  run gaia_ports_read_file "$file"
  [ "$status" -eq 0 ]

  printf '%s' $'GAIA_PORT_SLOT=1\nDEV_PORT=5174\nSITE_URL=http://localhost:5174\n' >"$file"
  run gaia_ports_read_file "$file"
  [ "$status" -eq 2 ]

  printf '%s%s' "$valid" $'DEV_PORT=5175\n' >"$file"
  run gaia_ports_read_file "$file"
  [ "$status" -eq 2 ]

  printf '%s' $'GAIA_PORT_SLOT=1\nDEV_PORT=abc\nSTORYBOOK_PORT=6007\nSITE_URL=http://localhost:5174\n' >"$file"
  run gaia_ports_read_file "$file"
  [ "$status" -eq 2 ]

  printf '%s' $'GAIA_PORT_SLOT=1\nDEV_PORT=0\nSTORYBOOK_PORT=6007\nSITE_URL=http://localhost:5174\n' >"$file"
  run gaia_ports_read_file "$file"
  [ "$status" -eq 2 ]

  printf '%s' $'GAIA_PORT_SLOT=1\nDEV_PORT=5174\nSTORYBOOK_PORT=70000\nSITE_URL=http://localhost:5174\n' >"$file"
  run gaia_ports_read_file "$file"
  [ "$status" -eq 2 ]

  printf '%s' $'GAIA_PORT_SLOT=x\nDEV_PORT=5174\nSTORYBOOK_PORT=6007\nSITE_URL=http://localhost:5174\n' >"$file"
  run gaia_ports_read_file "$file"
  [ "$status" -eq 2 ]
}

@test "site url: the port is replaced for every URL shape" {
  env_file="$FIXTURE_MAIN/apps/web/.env"
  check_site_url() {
    printf '%s\n' "$1" >"$env_file"
    run gaia_ports_site_url "$FIXTURE_MAIN" 5175
    [ "$status" -eq 0 ]
    [ "$output" = "$2" ]
  }
  check_site_url 'SITE_URL=http://localhost:5173' 'http://localhost:5175'
  check_site_url 'SITE_URL=https://app.local.test:5173' 'https://app.local.test:5175'
  check_site_url 'SITE_URL=http://example.test/base' 'http://example.test:5175/base'
  check_site_url 'SITE_URL=http://example.test:1234/path' 'http://example.test:5175/path'
  check_site_url 'SITE_URL=http://[::1]:5173' 'http://[::1]:5175'
  check_site_url 'SITE_URL="http://localhost:5173"' 'http://localhost:5175'
  check_site_url "SITE_URL='https://quoted.test:5173/x'" 'https://quoted.test:5175/x'
  check_site_url 'OTHER=1' 'http://localhost:5175'
  rm -f "$env_file"
  run gaia_ports_site_url "$FIXTURE_MAIN" 5175
  [ "$output" = "http://localhost:5175" ]
}

@test "site url: the env file is read with sed and never sourced" {
  printf '%s\n' 'SECRET=$(touch "'"$BATS_TEST_TMPDIR"'/sourced")' 'SITE_URL=http://localhost:5173' >"$FIXTURE_MAIN/apps/web/.env"
  run gaia_ports_site_url "$FIXTURE_MAIN" 5175
  [ "$output" = "http://localhost:5175" ]
  [ -e "$BATS_TEST_TMPDIR/sourced" ] && return 1
  true
}

@test "package directory: without jq the first top-level directory with a router config is used" {
  stub="$BATS_TEST_TMPDIR/no-jq-bin"
  mkdir -p "$stub"
  for tool in git env find sort sed tr tail date mkdir rm mv cat stat sleep dirname rmdir touch awk grep; do
    ln -s "$(command -v "$tool")" "$stub/$tool"
  done
  [ -z "$(PATH="$stub" command -v jq)" ]
  load_status="$(PATH="$stub"; gaia_packages_load "$FIXTURE_MAIN" >/dev/null 2>&1; printf '%s' "$?")"
  [ "$load_status" = "4" ]

  result="$(PATH="$stub"; gaia_ports_package_directory "$FIXTURE_MAIN")"
  [ "$result" = "$FIXTURE_MAIN/apps/web" ]

  bare="$BATS_TEST_TMPDIR/bare-tree"
  mkdir -p "$bare/apps/web"
  git init -q -b main "$bare"
  bare="$(cd "$bare" && pwd -P)"
  code=0
  result="$(PATH="$stub"; gaia_ports_package_directory "$bare")" || code=$?
  [ "$code" -eq 3 ]
  [ -z "$result" ]
}

# React Router treats its config file as optional, so the port plugin in the
# Vite config is the other sign that a package uses GAIA's ports.
@test "package directory: a Vite config with the port plugin counts, one without it does not" {
  rm "$FIXTURE_MAIN/apps/web/react-router.config.ts"
  printf 'export default {plugins: []};\n' >"$FIXTURE_MAIN/apps/web/vite.config.ts"
  code=0
  result="$(gaia_ports_package_directory "$FIXTURE_MAIN")" || code=$?
  [ "$code" -eq 3 ]
  [ -z "$result" ]

  printf 'export default {\n  plugins: [\n    // devPortsPlugin(directory),\n  ],\n};\n' >"$FIXTURE_MAIN/apps/web/vite.config.ts"
  code=0
  gaia_ports_package_directory "$FIXTURE_MAIN" || code=$?
  [ "$code" -eq 3 ]

  printf 'export default {plugins: [devPortsPlugin(directory)]};\n' >"$FIXTURE_MAIN/apps/web/vite.config.ts"
  result="$(gaia_ports_package_directory "$FIXTURE_MAIN")"
  [ "$result" = "$FIXTURE_MAIN/apps/web" ]

  # A call inside a multi-line block comment is not wired.
  printf 'export default {\n  plugins: [\n    /*\n    devPortsPlugin(directory),\n    */\n  ],\n};\n' >"$FIXTURE_MAIN/apps/web/vite.config.ts"
  code=0
  gaia_ports_package_directory "$FIXTURE_MAIN" || code=$?
  [ "$code" -eq 3 ]

  # A live call after a closed comment, a URL or a glob is wired.
  for before in '/* ports */ ' "base: 'http://localhost', plugins: " "include: ['app/**/*.ts'], plugins: "; do
    printf 'export default {%s[devPortsPlugin(directory)]};\n' "$before" >"$FIXTURE_MAIN/apps/web/vite.config.ts"
    result="$(gaia_ports_package_directory "$FIXTURE_MAIN")"
    [ "$result" = "$FIXTURE_MAIN/apps/web" ]
  done
}

# add_registered_package <name>: a package under apps/ with a valid descriptor.
add_registered_package() {
  mkdir -p "$FIXTURE_MAIN/apps/$1"
  jq --arg name "$1" '.name = $name' "$REPO_ROOT/apps/web/gaia.package.json" >"$FIXTURE_MAIN/apps/$1/gaia.package.json"
}

@test "package directory: in a loaded registry a router config wins over an earlier package's port plugin" {
  add_registered_package admin
  add_registered_package web
  mkdir -p "$FIXTURE_MAIN/.gaia"
  printf '[{"name":"admin","path":"apps/admin"},{"name":"web","path":"apps/web"}]\n' >"$FIXTURE_MAIN/.gaia/packages.json"
  printf 'export default {plugins: [devPortsPlugin(directory)]};\n' >"$FIXTURE_MAIN/apps/admin/vite.config.ts"
  gaia_packages_load "$FIXTURE_MAIN"
  result="$(gaia_ports_package_directory "$FIXTURE_MAIN")"
  [ "$result" = "$FIXTURE_MAIN/apps/web" ]
}

@test "package directory: with an unreadable registry only a sole port plugin match is taken" {
  rm "$FIXTURE_MAIN/apps/web/react-router.config.ts"
  mkdir -p "$FIXTURE_MAIN/apps/admin" "$FIXTURE_MAIN/.gaia"
  printf 'not json\n' >"$FIXTURE_MAIN/.gaia/packages.json"
  printf 'export default {plugins: [devPortsPlugin(directory)]};\n' >"$FIXTURE_MAIN/apps/web/vite.config.ts"
  result="$(gaia_ports_package_directory "$FIXTURE_MAIN")"
  [ "$result" = "$FIXTURE_MAIN/apps/web" ]

  cp "$FIXTURE_MAIN/apps/web/vite.config.ts" "$FIXTURE_MAIN/apps/admin/vite.config.ts"
  code=0
  result="$(gaia_ports_package_directory "$FIXTURE_MAIN")" || code=$?
  [ "$code" -eq 4 ]
  [ -z "$result" ]

  # The writer keeps status 4, so provisioning can name the registry.
  run gaia_ports_write_file "$FIXTURE_MAIN" 3
  [ "$status" -eq 4 ]
}

@test "package directory: a router config wins over another app that only wires the port plugin" {
  mkdir -p "$FIXTURE_MAIN/apps/admin"
  printf 'export default {plugins: [devPortsPlugin(directory)]};\n' >"$FIXTURE_MAIN/apps/admin/vite.config.ts"
  result="$(gaia_ports_package_directory "$FIXTURE_MAIN")"
  [ "$result" = "$FIXTURE_MAIN/apps/web" ]
}

@test "linker: running it from a worktree leaves the port file a regular file" {
  tree_one="$(add_worktree one)"
  mkdir -p "$FIXTURE_MAIN/apps/web"
  printf 'GAIA_PORT_SLOT=0\n' >"$FIXTURE_MAIN/apps/web/.gaia-ports"
  gaia_ports_write_file "$tree_one" 1

  is_regular_file() { [ -f "$1" ] && [ ! -L "$1" ]; }

  # Control: the assertion goes red when the file is a symlink to main's.
  control="$BATS_TEST_TMPDIR/control-link"
  ln -s "$FIXTURE_MAIN/apps/web/.gaia-ports" "$control"
  run is_regular_file "$control"
  [ "$status" -ne 0 ]

  is_regular_file "$tree_one/apps/web/.gaia-ports"
  ( cd "$tree_one" && bash "$REPO_ROOT/.gaia/scripts/link-worktree.sh" ) >/dev/null 2>&1
  is_regular_file "$tree_one/apps/web/.gaia-ports"
  [ "$(grep -c '^GAIA_PORT_SLOT=1$' "$tree_one/apps/web/.gaia-ports")" -eq 1 ]
}
