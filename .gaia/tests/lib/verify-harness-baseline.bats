#!/usr/bin/env bats
#
# Tests for .gaia/tests/verify-harness.sh's merge-base comparison and push
# mode. Fixtures come from
# .gaia/tests/lib/helpers/verify-harness-fixture.sh; its stubs log the
# toplevel each run happened in, which is how a case tells a
# merge-base re-run in a temporary worktree from a run in the fixture itself.
#
# VERIFY_HARNESS_SOURCE_DIRECTORY points the fixture at a scratch copy of the
# runner and its helpers, which is how a mutant runs without touching the
# working files.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/lib/verify-harness-baseline.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/lib/helpers/verify-harness-fixture.sh"
}

no_fail_line() {
  grep -qE '^FAIL  ' <<<"$output" || return 0
  printf 'expected no FAIL line\n--- output ---\n%s\n' "$output" >&2
  return 1
}

# block_after <line prefix>: the indented lines following the first output
# line that starts with the prefix.
block_after() {
  awk -v prefix="$1" '
    found && /^  / { print; next }
    found { exit }
    index($0, prefix) == 1 { found = 1 }
  ' <<<"$output"
}

worktree_count() {
  vhf_git worktree list --porcelain | grep -c '^worktree '
}

@test "a clean branch run prints a line per check and creates no base worktree" {
  fixture
  printf 'x two\n' >src/x-input.txt
  vhf_commit "a change"
  vhf_main_change upstream.txt "upstream" "a commit on main after the branch point"
  run_runner branch
  [ "$status" -eq 0 ]
  every_label_is PASS shell-lint line-limit 'release-scrub leak check' 01-files-present 02-marker-strip
  has_line '^TOTAL [0-9]+s$'
  [ "$(vhf_log_entries shell-lint)" = "$VHF_ROOT" ]
  [ "$(vhf_log_entries line-limit)" = "$VHF_ROOT" ]
  [ "$(vhf_log_entries build-staging)" = "$VHF_ROOT" ]
  [ "$(vhf_log_entries 01-files-present)" = "$VHF_ROOT" ]
  [ "$(vhf_log_entries 02-marker-strip)" = "$VHF_ROOT" ]
  lacks 'PRE-EXISTING'
  [ "$(worktree_count)" -eq 1 ]
}

@test "the staleness line names the merge base and how far origin/main is ahead of it" {
  fixture
  vhf_main_change upstream.txt "upstream" "a commit on main after the branch point"
  run_runner branch
  [ "$status" -eq 0 ]
  local merge_base behind
  merge_base="$(vhf_git merge-base refs/remotes/origin/main HEAD)"
  behind="$(vhf_git rev-list --count "$merge_base..refs/remotes/origin/main")"
  [ "$behind" -eq 1 ]
  has "BASE  merge base $(vhf_git rev-parse --short "$merge_base") ($(vhf_git log -1 --format=%cs "$merge_base")), $behind commit(s) behind refs/remotes/origin/main"
}

# case_fixture <directory> [--no-branch]: a fresh fixture for one case of a
# table, in its own directory under the test's temporary directory, with PATH
# reset so an earlier case's shim does not stay first. Each case needs its own
# main and branch history, so the cases cannot share one fixture.
case_fixture() {
  local case_directory="$1"
  shift
  BATS_TEST_TMPDIR="$TABLE_TMPDIR/$case_directory"
  mkdir -p "$BATS_TEST_TMPDIR"
  PATH="$TABLE_PATH"
  fixture "$@"
}

# bats test_tags=protected
@test "a failure main already has is pre-existing and a new one fails, per check kind and run mode" {
  TABLE_TMPDIR="$BATS_TEST_TMPDIR"
  TABLE_PATH="$PATH"

  echo "case: line-limit: main's breach is pre-existing, the branch's fails, the fix passes"
  case_fixture line-limit --no-branch
  vhf_control line-limit ".gaia/scripts/old-breach.sh"
  vhf_commit "main breaches the line limit"
  vhf_branch
  vhf_control line-limit "$(printf '.gaia/scripts/old-breach.sh\n.claude/hooks/new-breach.sh')"
  vhf_commit "the branch adds a breach"
  run_runner branch
  [ "$status" -eq 1 ]
  has_line '^PRE-EXISTING  line-limit: also fails on merge base [0-9a-f]+; main is red \([0-9]+s\)$'
  [ "$(block_after 'PRE-EXISTING  line-limit' | sed -n 1p)" = "  .gaia/scripts/old-breach.sh" ]
  has_line '^FAIL  line-limit \([0-9]+s\)$'
  [ "$(block_after 'FAIL  line-limit' | sed -n 1p)" = "  .claude/hooks/new-breach.sh" ]

  vhf_control line-limit ".gaia/scripts/old-breach.sh"
  vhf_commit "the branch removes its own breach"
  run_runner branch
  [ "$status" -eq 0 ]
  has_line '^PRE-EXISTING  line-limit: also fails on merge base [0-9a-f]+; main is red'
  no_fail_line

  echo "case: distribution: a failure only HEAD has fails, its base re-run in a worktree"
  case_fixture distribution
  vhf_control 02-marker-strip "$(printf '  - Source has marker block but staged counterpart missing: .claude/hooks/x.sh\nFAIL  02-marker-strip.sh: 1 marker-bearing file(s) not stripped')"
  vhf_commit "a marker failure on the branch only"
  run_runner branch
  [ "$status" -eq 1 ]
  has_line '^FAIL  02-marker-strip \([0-9]+s\)$'
  has '.claude/hooks/x.sh'
  has '  reproduce: bash .gaia/tests/distribution/02-marker-strip.sh'
  lacks 'PRE-EXISTING'
  local base_root
  base_root="$(vhf_log_entries 02-marker-strip | grep -vxF "$VHF_ROOT")"
  [ -n "$base_root" ]
  [ ! -e "$base_root" ]
  [ "$(worktree_count)" -eq 1 ]

  echo "case: push mode: main's failure is pre-existing and the push goes through"
  case_fixture push --no-branch
  vhf_control 01-files-present "$(printf '  - Manifest claims paths missing from staging tree:\n  -   apps/web/app/gone.ts\nFAIL  01-files-present.sh: 1 manifest path(s) missing from staging')"
  vhf_commit "main breaks 01"
  vhf_branch
  printf 'page two\n' >apps/web/app/page.txt
  vhf_commit "an unrelated branch change"
  run_runner push "$(vhf_git rev-parse HEAD)"
  [ "$status" -eq 0 ]
  has_line '^PRE-EXISTING  01-files-present: also fails on merge base [0-9a-f]+; main is red \([0-9]+s\)$'
  no_fail_line
  lacks 'shell-lint'
}

# bats test_tags=protected
@test "a protected-test removal is not absorbed as pre-existing when main's shell-lint is red" {
  fixture --no-branch
  vhf_control shell-lint "In scripts/a.sh line 3:"
  vhf_commit "main breaks shell-lint"
  vhf_branch
  vhf_control shell-lint "$(printf 'In scripts/a.sh line 3:\nREMOVED suites/x.bats :: denies a forged token')"
  vhf_commit "the branch removes a protected test"
  run_runner branch
  [ "$status" -eq 1 ]
  has_line '^FAIL  shell-lint '
  block_after 'FAIL  shell-lint' | grep -qF 'REMOVED suites/x.bats :: denies a forged token'
}

# bats test_tags=protected
@test "push mode verifies the pushed commit in a worktree, not the dirty tree" {
  fixture
  vhf_control 02-marker-strip "  - broken in the older commit"
  vhf_commit "an older commit failing 03"
  local older_sha
  older_sha="$(vhf_git rev-parse HEAD)"
  vhf_control 02-marker-strip ""
  vhf_commit "the fix"
  vhf_control 01-files-present "  - an uncommitted edit that would fail 01"

  run_runner push "$(vhf_git rev-parse HEAD)"
  [ "$status" -eq 0 ]
  [ -n "$(vhf_log_entries 01-files-present)" ]
  vhf_log_entries 01-files-present | grep -qxF "$VHF_ROOT" && return 1
  [ "$(worktree_count)" -eq 1 ]

  : >"$VERIFY_FIXTURE_LOG"
  run_runner push "$older_sha"
  [ "$status" -eq 1 ]
  has_line '^FAIL  02-marker-strip \([0-9]+s\)$'
  has "  reproduce: git checkout --detach $older_sha && bash .gaia/tests/distribution/02-marker-strip.sh"
  vhf_log_entries 02-marker-strip | grep -qxF "$VHF_ROOT" && return 1
  [ "$(worktree_count)" -eq 1 ]
}

# bats test_tags=protected
@test "push mode runs the knip check after the distribution checks, and its failure fails the push" {
  fixture
  printf 'x two\n' >src/x-input.txt
  vhf_commit "a change"
  run_runner push "$(vhf_git rev-parse HEAD)"
  [ "$status" -eq 0 ]
  [ "$(vhf_log_entries push-knip)" = "$VHF_ROOT" ]

  vhf_control push-knip "FAIL  knip apps/web: an unused export"
  vhf_commit "an unused export"
  run_runner push "$(vhf_git rev-parse HEAD)"
  [ "$status" -eq 1 ]
  has "FAIL  knip apps/web: an unused export"
  has "  reproduce: bash .gaia/scripts/push-knip.sh \"\$(git rev-parse --show-toplevel)\" $(vhf_git rev-parse HEAD)"
}

# bats test_tags=protected
@test "push mode names the next step for a new runtime-dependency leak, not for one main already has" {
  local leak_report
  leak_report='runtime-dependency leaks (1):
  .claude/hooks/old.sh:3  .claude/hooks/lib/old.sh'
  fixture --no-branch
  vhf_control build-staging "$leak_report"
  vhf_commit "main leaks old.sh"
  vhf_branch
  printf 'page two\n' >apps/web/app/page.txt
  vhf_commit "an unrelated branch change"
  run_runner push "$(vhf_git rev-parse HEAD)"
  [ "$status" -eq 0 ]
  has_line '^PRE-EXISTING  release-scrub leak check: '
  lacks '  next: '

  vhf_control build-staging "$leak_report
  .claude/hooks/new.sh:5  .claude/hooks/lib/new.sh"
  vhf_commit "a hook gains an unregistered dependency"
  run_runner push "$(vhf_git rev-parse HEAD)"
  [ "$status" -eq 1 ]
  has_line '^FAIL  release-scrub leak check \([0-9]+s\)$'
  has '  next: register each referenced path that should ship with /distribution-vet, or keep these commits local and push once the commit adding it and its manifest answer lands; stop referencing a path that does not ship'
  lacks '--no-verify'
}

@test "push mode labels each check with its short sha when several commits are pushed" {
  fixture
  local first_sha second_sha
  first_sha="$(vhf_git rev-parse HEAD)"
  printf 'page two\n' >apps/web/app/page.txt
  vhf_commit "a second commit"
  second_sha="$(vhf_git rev-parse HEAD)"
  run_runner push "$first_sha" "$second_sha" "$second_sha"
  [ "$status" -eq 0 ]
  has_line "^PASS  01-files-present @$(vhf_git rev-parse --short "$first_sha") \\([0-9]+s\\)$"
  has_line "^PASS  01-files-present @$(vhf_git rev-parse --short "$second_sha") \\([0-9]+s\\)$"
  [ "$(grep -c '^PASS  01-files-present' <<<"$output")" -eq 2 ]
}
