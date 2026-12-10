#!/usr/bin/env bats
# Tests for the audit roster arm of .githooks/pre-commit: a staged roster or
# machinery list runs
# .gaia/scripts/verify-audit-roster.sh, and a failing check refuses the commit.
#
# Each test commits through the real hook in a sandbox copy of the tracked tree,
# so the arm is exercised with every other arm of the hook around it.
#
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

# bats file_tags=whole-tree

setup_file() {
  local this_directory repository_root
  this_directory="$(cd "$(dirname "$BATS_TEST_FILENAME")" && pwd)"
  repository_root="$(cd "$this_directory/../../.." && pwd)"
  export BASE_SANDBOX="$BATS_FILE_TMPDIR/base"
  mkdir -p "$BASE_SANDBOX"
  git -C "$repository_root" ls-files -z | rsync -a --from0 --files-from=- "$repository_root/" "$BASE_SANDBOX/"
  git -C "$BASE_SANDBOX" init -q
  git -C "$BASE_SANDBOX" config user.email test@example.invalid
  git -C "$BASE_SANDBOX" config user.name test
  # The whole-tree commit leaves enough loose objects to start a detached
  # `git gc --auto`, and each test's `cp -R` in setup would race its repack.
  git -C "$BASE_SANDBOX" config gc.auto 0
  git -C "$BASE_SANDBOX" add -A
  git -C "$BASE_SANDBOX" -c core.hooksPath=/dev/null commit -qm "chore: base"
  # The commit-msg hook fails closed when commitlint cannot run, and the sandbox
  # has no node_modules, so a runner without a global commitlint would refuse
  # every commit before the arm under test is reached.
  rm -f "$BASE_SANDBOX/.githooks/commit-msg"
}

setup() {
  SANDBOX="$BATS_TEST_TMPDIR/sandbox"
  cp -R "$BASE_SANDBOX" "$SANDBOX"
  git -C "$SANDBOX" checkout -qb roster-arm
}

commit_through_hook() {
  run git -C "$SANDBOX" -c core.hooksPath=.githooks commit -qm "chore: roster arm"
}

# break_roster: drop the roster's grant of the CLI's TypeScript source, so every
# tracked .ts file under it dispatches no member and the check fails
# ownerless-path. Fails when the grant is not there to drop.
break_roster() {
  grep -qF -- '- ".gaia/cli/src/**/*.ts"' "$SANDBOX/.gaia/audit-ci.yml" || return 1
  grep -vF -- '- ".gaia/cli/src/**/*.ts"' "$SANDBOX/.gaia/audit-ci.yml" > "$SANDBOX/roster.tmp"
  mv "$SANDBOX/roster.tmp" "$SANDBOX/.gaia/audit-ci.yml"
}

@test "a staged roster edit that keeps the roster valid runs the check and commits" {
  printf '# a reviewed comment\n' >> "$SANDBOX/.gaia/audit-ci.yml"
  git -C "$SANDBOX" add .gaia/audit-ci.yml
  commit_through_hook
  [ "$status" -eq 0 ]
  grep -qF "roster clean" <<<"$output"
}

# bats test_tags=protected
@test "a staged roster edit that breaks an invariant refuses the commit and names the finding" {
  break_roster
  git -C "$SANDBOX" add .gaia/audit-ci.yml
  commit_through_hook
  [ "$status" -ne 0 ] || { echo "roster edit: commit succeeded"; return 1; }
  grep -qF "FAIL ownerless-path" <<<"$output" || { echo "roster edit: got '$output'"; return 1; }
  grep -qF "roster check failed" <<<"$output" || { echo "roster edit: got '$output'"; return 1; }
}

@test "a broken roster left unstaged does not run the check for an unrelated commit" {
  break_roster
  printf 'unrelated\n' > "$SANDBOX/notes.txt"
  git -C "$SANDBOX" add notes.txt
  commit_through_hook
  [ "$status" -eq 0 ]
  grep -qF "verify-audit-roster" <<<"$output" && return 1
  true
}
