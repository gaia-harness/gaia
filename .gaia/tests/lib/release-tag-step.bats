#!/usr/bin/env bats
# /gaia-release's tag step, run from its own script text against scratch clones.
#
# Assertion style per .claude/rules/bats-assertions.md: no bare mid-test
# [[ ... ]]; POSIX [ ] and grep.
#
# Maintainer-only. `.gaia/tests` is wholesale release-excluded.

setup() {
  REPO_ROOT="$(cd "$(dirname "$BATS_TEST_FILENAME")/../../.." && pwd)"
  source "$REPO_ROOT/.gaia/tests/helpers/release-step.sh"
}

# A gaia checkout on a release branch, with a main check that exits `$2`, a
# release CLI that tags HEAD, and a `gh` that names HEAD the squash commit.
make_tag_checkout() {
  git init -q --bare -b main "$1/origin.git"
  git clone -q "$1/origin.git" "$1/gaia" 2>/dev/null
  git -C "$1/gaia" commit -q --allow-empty -m squash
  git -C "$1/gaia" push -q -u origin main
  git -C "$1/gaia" checkout -q -b release/9.9.9
  mkdir -p "$1/gaia/.gaia/scripts" "$1/gaia/.gaia/cli"
  printf 'echo "$*" >> "%s/checked"\nexit %s\n' "$1" "$2" > "$1/gaia/.gaia/scripts/verify-main-green.sh"
  printf '#!/bin/sh\ngit tag v9.9.9\n' > "$1/gaia/.gaia/cli/gaia-maintainer"
  chmod +x "$1/gaia/.gaia/cli/gaia-maintainer"
  stub_squash_commit "$(git -C "$1/gaia" rev-parse HEAD)"
}

# Puts a `gh` first on PATH that answers `$1`.
stub_squash_commit() {
  mkdir -p "$BATS_TEST_TMPDIR/squash-stub"
  printf '#!/bin/sh\necho %s\n' "$1" > "$BATS_TEST_TMPDIR/squash-stub/gh"
  chmod +x "$BATS_TEST_TMPDIR/squash-stub/gh"
  PATH="$BATS_TEST_TMPDIR/squash-stub:$PATH"
}

# Runs the block that checks main, from the gaia checkout under `$1`.
run_check_block() {
  local check_block
  check_block="$(grep -l 'verify-main-green' block-*.sh)"
  [ -f "$check_block" ] || return 1
  cd "$1/gaia" || return 1
  run bash "$BATS_TEST_TMPDIR/$check_block"
  cd "$BATS_TEST_TMPDIR" || return 1
}

# bats test_tags=protected
@test "/gaia-release creates no release tag while main is not green or cannot be updated, or HEAD is not the squash commit" {
  cd "$BATS_TEST_TMPDIR" || return 1
  step_blocks 11
  [ -s block-1.sh ]
  fill_placeholders "$BATS_TEST_TMPDIR/create-gaia" 9.9.9

  make_tag_checkout "$BATS_TEST_TMPDIR/unfinished" 3
  run_check_block "$BATS_TEST_TMPDIR/unfinished"
  [ "$status" -eq 3 ]
  [ -z "$(git -C "$BATS_TEST_TMPDIR/unfinished/gaia" tag)" ]

  make_tag_checkout "$BATS_TEST_TMPDIR/offline" 0
  git -C "$BATS_TEST_TMPDIR/offline/gaia" remote set-url origin "$BATS_TEST_TMPDIR/missing.git"
  run_check_block "$BATS_TEST_TMPDIR/offline"
  [ "$status" -ne 0 ]
  [ ! -e "$BATS_TEST_TMPDIR/offline/checked" ]

  # main is held by another worktree, so the checkout fails.
  make_tag_checkout "$BATS_TEST_TMPDIR/held" 0
  git -C "$BATS_TEST_TMPDIR/held/gaia" worktree add -q "$BATS_TEST_TMPDIR/held/other" main
  run_check_block "$BATS_TEST_TMPDIR/held"
  [ "$status" -ne 0 ]
  [ ! -e "$BATS_TEST_TMPDIR/held/checked" ]

  # The tag command is its own block, which the green path runs after the check.
  make_tag_checkout "$BATS_TEST_TMPDIR/green" 0
  run_check_block "$BATS_TEST_TMPDIR/green"
  [ "$status" -eq 0 ]
  [ -z "$(git -C "$BATS_TEST_TMPDIR/green/gaia" tag)" ]
  cd "$BATS_TEST_TMPDIR/green/gaia" || return 1
  # gh names the squash commit: first one that HEAD is not.
  stub_squash_commit 0000000000000000000000000000000000000000
  run bash "$BATS_TEST_TMPDIR/block-2.sh"
  [ "$status" -ne 0 ]
  [ -z "$(git tag)" ]
  stub_squash_commit "$(git rev-parse HEAD)"
  run bash "$BATS_TEST_TMPDIR/block-2.sh"
  [ "$status" -eq 0 ]
  [ "$(git tag)" = v9.9.9 ]
}

# Merges one more commit into the origin main of the checkouts under `$1`.
move_main_on() {
  [ -d "$1/other" ] || git clone -q "$1/origin.git" "$1/other"
  git -C "$1/other" commit -q --allow-empty -m later
  git -C "$1/other" push -q origin main
}

@test "/gaia-release checks and tags the squash commit when main has moved past it, and ends on an up-to-date main" {
  cd "$BATS_TEST_TMPDIR" || return 1
  step_blocks 11
  fill_placeholders "$BATS_TEST_TMPDIR/create-gaia" 9.9.9

  local root="$BATS_TEST_TMPDIR/moved"
  make_tag_checkout "$root" 3
  local squash
  squash="$(git -C "$root/gaia" rev-parse HEAD)"
  move_main_on "$root"
  run_check_block "$root"
  [ "$status" -eq 3 ]

  # The retry, after the run finished and main moved again.
  printf 'echo "$*" >> "%s/checked"\n' "$root" > "$root/gaia/.gaia/scripts/verify-main-green.sh"
  move_main_on "$root"
  run_check_block "$root"
  [ "$status" -eq 0 ]
  [ "$(cat "$root/checked")" = "$(printf -- '--sha %s\n--sha %s' "$squash" "$squash")" ]

  cd "$root/gaia" || return 1
  run bash "$BATS_TEST_TMPDIR/block-2.sh"
  [ "$status" -eq 0 ]
  [ "$(git rev-parse 'v9.9.9^{commit}')" = "$squash" ]
  [ "$(git branch --show-current)" = main ]
  [ "$(git rev-parse HEAD)" = "$(git -C "$root/origin.git" rev-parse main)" ]
}

# bats test_tags=protected
@test "/gaia-release stops after a failed tag command, although main can still be updated" {
  cd "$BATS_TEST_TMPDIR" || return 1
  step_blocks 11
  fill_placeholders "$BATS_TEST_TMPDIR/create-gaia" 9.9.9
  make_tag_checkout "$BATS_TEST_TMPDIR/refused" 0
  printf '#!/bin/sh\nexit 1\n' > "$BATS_TEST_TMPDIR/refused/gaia/.gaia/cli/gaia-maintainer"
  run_check_block "$BATS_TEST_TMPDIR/refused"
  [ "$status" -eq 0 ]
  cd "$BATS_TEST_TMPDIR/refused/gaia" || return 1
  run bash "$BATS_TEST_TMPDIR/block-2.sh"
  [ "$status" -ne 0 ]
}
