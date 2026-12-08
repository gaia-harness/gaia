#!/usr/bin/env bats
#
# Tests for .gaia/tests/verify-harness.sh's merge-base comparison, push mode
# and pass record, and for the read-only pass-record helper
# .gaia/tests/helpers/verify-pass-record.sh. Fixtures come from
# .gaia/tests/lib/helpers/verify-harness-fixture.sh; its stubs and fixture
# suites log the toplevel each run happened in, which is how a case tells a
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

fixture() {
  vhf_init "$@" || return 1
  PATH="$VHF_SHIM:$PATH"
  cd "$VHF_ROOT" || return 1
}

run_runner() {
  run bash "$VHF_ROOT/.gaia/tests/verify-harness.sh" "$@"
}

has() {
  grep -qF -- "$1" <<<"$output" && return 0
  printf 'expected output to contain: %s\n--- output ---\n%s\n' "$1" "$output" >&2
  return 1
}

lacks() {
  grep -qF -- "$1" <<<"$output" || return 0
  printf 'expected output not to contain: %s\n--- output ---\n%s\n' "$1" "$output" >&2
  return 1
}

has_line() {
  grep -qE -- "$1" <<<"$output" && return 0
  printf 'expected a line matching: %s\n--- output ---\n%s\n' "$1" "$output" >&2
  return 1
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

source_pass_record_helper() {
  # shellcheck source=/dev/null
  . "$VHF_ROOT/.gaia/tests/helpers/verify-pass-record.sh"
}

@test "a clean branch run prints a line per check, writes the record and creates no base worktree" {
  fixture
  # A Linux host's shape on every host: no Homebrew bash, so the logging bats
  # shim runs and its lines reach the log.
  vhf_empty_candidates
  printf 'x two\n' >src/x-input.txt
  vhf_commit "a change the x suite names"
  vhf_main_change upstream.txt "upstream" "a commit on main after the branch point"
  run_runner branch
  [ "$status" -eq 0 ]
  local label
  for label in shell-lint line-limit 'knip \(\.gaia/cli\)' 'knip \(apps/web\)' 'release-scrub leak check' 01-files-present 02-marker-strip 'bats whole-tree' 'bats selected'; do
    has_line "^PASS  $label \\([0-9]+s\\)$"
  done
  has_line '^TOTAL [0-9]+s$'
  [ "$(vhf_log_entries shell-lint)" = "$VHF_ROOT" ]
  [ "$(vhf_log_entries line-limit)" = "$VHF_ROOT" ]
  [ "$(vhf_log_entries knip)" = "$VHF_ROOT" ]
  [ "$(vhf_log_entries web-knip)" = "$VHF_ROOT" ]
  # The route typegen runs at the root right before the web knip, as CI's
  # Typecheck step does before its Knip step.
  [ "$(vhf_log_entries web-typegen)" = "$VHF_ROOT" ]
  [ "$(awk -F'|' '$1 == "web-typegen" || $1 == "web-knip" { printf "%s ", $1 }' "$VERIFY_FIXTURE_LOG")" = "web-typegen web-knip " ]
  [ "$(vhf_log_entries build-staging)" = "$VHF_ROOT" ]
  [ "$(vhf_log_entries 01-files-present)" = "$VHF_ROOT" ]
  [ "$(vhf_log_entries 02-marker-strip)" = "$VHF_ROOT" ]
  [ -f "$VHF_RECORD" ]
  [ "$(jq -r .head "$VHF_RECORD")" = "$(vhf_git rev-parse HEAD)" ]
  source_pass_record_helper
  run gaia_verify_pass_record_check "$VHF_ROOT" feat/verify "$(vhf_git rev-parse HEAD)"
  [ "$status" -eq 0 ]
  lacks 'PRE-EXISTING'
  [ "$(worktree_count)" -eq 1 ]
  # Every check and fixture test ran in the fixture itself. The logging bats
  # shim's own "bats-process|<arguments>" lines carry no root: bats5.sh puts a
  # Homebrew bash first on PATH and so bypasses the shim on macOS, but on a
  # host without Homebrew the shim runs and logs.
  local elsewhere
  grep -q '^bats-process|' "$VERIFY_FIXTURE_LOG"
  elsewhere="$(awk -F'|' -v root="$VHF_ROOT" '$1 != "bats-process" && $NF != root' "$VERIFY_FIXTURE_LOG")"
  [ -z "$elsewhere" ] || {
    printf 'entries logged outside %s:\n%s\n--- full log ---\n' "$VHF_ROOT" "$elsewhere" >&2
    cat "$VERIFY_FIXTURE_LOG" >&2
    return 1
  }
  [ -n "$(awk -F'|' -v root="$VHF_ROOT" '$1 != "bats-process" && $NF == root' "$VERIFY_FIXTURE_LOG")" ]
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

  echo "case: whole-tree bats: main's failure is pre-existing, the branch's fails, the fix writes the record"
  case_fixture whole-tree --no-branch
  vhf_control whole-one "broken on main"
  vhf_commit "main breaks the whole-tree suite"
  vhf_branch
  vhf_control x-input "broken on the branch"
  vhf_commit "the branch breaks the x suite"
  run_runner branch
  [ "$status" -eq 1 ]
  has_line '^PRE-EXISTING  bats whole-tree: also fails on merge base [0-9a-f]+; main is red \([0-9]+s\)$'
  block_after 'PRE-EXISTING  bats whole-tree' | grep -qF 'suites/whole.bats: whole one'
  has_line '^FAIL  bats selected \([0-9]+s\)$'
  block_after 'FAIL  bats selected' | grep -qF 'suites/x.bats: x input'
  has '  reproduce: bash .gaia/scripts/bats5.sh suites/x.bats < /dev/null'
  # Both fail again when re-run alone at HEAD, so neither is flaky.
  lacks 'FLAKY'
  [ ! -e "$VHF_RECORD" ]

  vhf_control x-input ""
  vhf_commit "the branch fixes the x suite"
  run_runner branch
  [ "$status" -eq 0 ]
  has_line '^PRE-EXISTING  bats whole-tree: also fails on merge base [0-9a-f]+; main is red'
  no_fail_line
  [ "$(jq -r .head "$VHF_RECORD")" = "$(vhf_git rev-parse HEAD)" ]
  [ "$(jq -c .preexisting "$VHF_RECORD")" = '["bats whole-tree"]' ]

  echo "case: selected bats: a new failing test in a suite main already fails is reported"
  case_fixture selected --no-branch
  vhf_control whole-one "broken on main"
  vhf_commit "main breaks one whole-tree test"
  vhf_branch
  vhf_add_test suites/whole.bats two
  vhf_control whole-two "broken on the branch"
  vhf_commit "the branch adds a second failing test to the same suite"
  run_runner branch
  [ "$status" -eq 1 ]
  block_after 'PRE-EXISTING  bats selected' | grep -qxF '  suites/whole.bats: whole one'
  block_after 'PRE-EXISTING  bats selected' | grep -qF 'whole two' && return 1
  lacks 'FLAKY'
  has_line '^FAIL  bats selected \([0-9]+s\)$'
  block_after 'FAIL  bats selected' | grep -qxF '  suites/whole.bats: whole two'
  # The base re-run ran only the failing names, in the base worktree.
  [ "$(vhf_suite_runs_elsewhere suites/whole.bats "$VHF_ROOT")" = "whole one" ]
  [ ! -e "$VHF_RECORD" ]

  echo "case: line-limit: main's breach is pre-existing, the branch's fails"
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
  [ ! -f "$VHF_RECORD" ]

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
  lacks 'bats'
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

# write_flaky_suite: a suite whose one test, marked for the whole-tree step,
# fails on its first attempt in a run and passes on any later one, the shape of
# a wall-clock budget test that fails under parallel load and passes alone.
write_flaky_suite() {
  {
    printf '#!/usr/bin/env bats\n'
    printf '# bats %s\n' 'test_tags=whole-tree'
    printf '@test "flaky budget" {\n'
    printf '  attempts="${VERIFY_FIXTURE_LOG%%/*}/flaky-attempts"\n'
    printf '  if [ ! -e "$attempts" ]; then : >"$attempts"; return 1; fi\n'
    printf '}\n'
  } >"$VHF_ROOT/suites/flaky.bats"
}

@test "a test that fails under load and passes alone is flaky, recorded, and does not fail the run" {
  fixture --no-branch
  write_flaky_suite
  vhf_commit "a load-sensitive whole-tree suite"
  vhf_branch
  printf 'page two\n' >apps/web/app/page.txt
  vhf_commit "an unrelated branch change"
  run_runner branch
  [ "$status" -eq 0 ]
  local pass_line flaky_line
  pass_line="$(grep -n '^PASS  bats whole-tree ([0-9]*s)$' <<<"$output" | cut -d: -f1)"
  flaky_line="$(grep -nxF 'FLAKY  bats whole-tree: suites/flaky.bats: flaky budget failed under parallel load and passed when re-run alone' <<<"$output" | cut -d: -f1)"
  [ -n "$pass_line" ] && [ -n "$flaky_line" ]
  [ "$flaky_line" -eq $((pass_line + 1)) ]
  no_fail_line
  lacks 'PRE-EXISTING'
  [ "$(jq -c .flaky "$VHF_RECORD")" = '["suites/flaky.bats: flaky budget"]' ]
  [ "$(jq -r .head "$VHF_RECORD")" = "$(vhf_git rev-parse HEAD)" ]

  # Round mode, where the suite is selected by the HEAD commit that edits it.
  rm -f "$BATS_TEST_TMPDIR/flaky-attempts"
  printf '# edited\n' >>suites/flaky.bats
  vhf_commit "edit the load-sensitive suite"
  run_runner round
  [ "$status" -eq 0 ]
  has 'FLAKY  bats selected: suites/flaky.bats: flaky budget failed under parallel load and passed when re-run alone'
  has_line '^PASS  bats selected \([0-9]+s\)$'
  no_fail_line
}

# write_load_gated_suite: a per-test-marked suite that fails to load while the
# tracked control file holds text. It reads that file without naming it by
# basename, so the change selector never picks it.
write_load_gated_suite() {
  {
    printf '#!/usr/bin/env bats\n'
    printf '# bats %s\n' 'test_tags=whole-tree'
    printf 'gate_name="load""gate"\n'
    printf 'if [ -s "$BATS_TEST_DIRNAME/../control/$gate_name" ]; then echo "load gate closed" >&2; exit 1; fi\n'
    printf '@test "gated" {\n  true\n}\n'
  } >"$VHF_ROOT/suites/gated.bats"
}

# bats test_tags=protected
@test "a load failure's base re-run carries the same tag filter as the HEAD run" {
  fixture --no-branch
  vhf_empty_candidates
  write_load_gated_suite
  vhf_commit "a per-test-marked suite that loads on main"
  vhf_branch
  vhf_control loadgate "closed on the branch"
  vhf_commit "the branch breaks the suite's load"
  run_runner branch
  [ "$status" -eq 1 ]
  has_line '^FAIL  bats whole-tree \([0-9]+s\)$'
  has '  reproduce: bash .gaia/scripts/bats5.sh --filter-tags whole-tree suites/gated.bats suites/whole.bats < /dev/null'
  local base_runs
  base_runs="$(grep -c '^bats-process|.*--filter-tags whole-tree.*suites/gated.bats' "$VERIFY_FIXTURE_LOG")"
  [ "$base_runs" -ge 2 ]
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

# bats test_tags=protected
@test "a branch run removes a stale pass record before it runs" {
  fixture
  mkdir -p "${VHF_RECORD%/*}"
  printf '{"schema":1,"branch":"feat/verify","head":"%s","written_at":"x","skipped":[],"preexisting":[]}\n' \
    "$(vhf_git rev-parse HEAD)" >"$VHF_RECORD"
  vhf_control 01-files-present "  - a new failure"
  vhf_commit "a failing commit"
  run_runner branch
  [ "$status" -eq 1 ]
  [ ! -e "$VHF_RECORD" ]
}

@test "a delta record checked with no checkout root is refused" {
  fixture
  source_pass_record_helper
  local head_sha record
  head_sha="$(vhf_git rev-parse HEAD)"
  record="$(gaia_verify_pass_record_path "$VHF_ROOT" feat/verify)"
  mkdir -p "${record%/*}"
  jq -n -c --arg head "$head_sha" \
    '{schema: 2, branch: "feat/verify", head: $head, mode: "delta", extends: $head, merge_base: $head,
      written_at: "2026-01-01T00:00:00Z", skipped: [], preexisting: [], flaky: []}' >"$record"
  run gaia_verify_pass_record_check "$VHF_ROOT" feat/verify "$head_sha"
  [ "$status" -eq 7 ]
  [[ "$output" == *'needs a checkout'* ]]
}

# bats test_tags=protected
@test "the read-only helper answers match, absence, another head, corruption and a missing jq" {
  fixture
  source_pass_record_helper
  local head_sha other_sha record farm
  head_sha="$(vhf_git rev-parse HEAD)"
  other_sha="0123456789abcdef0123456789abcdef01234567"
  record="$(gaia_verify_pass_record_path "$VHF_ROOT" feat/verify)"
  [ "$record" = "$VHF_RECORD" ]

  run gaia_verify_pass_record_check "$VHF_ROOT" feat/verify "$head_sha"
  [ "$status" -eq 1 ]

  mkdir -p "${record%/*}"
  printf '{"schema":1,"branch":"feat/verify","head":"%s","written_at":"x","skipped":[],"preexisting":[]}\n' "$head_sha" >"$record"
  run gaia_verify_pass_record_check "$VHF_ROOT" feat/verify "$head_sha"
  [ "$status" -eq 0 ]

  run gaia_verify_pass_record_check "$VHF_ROOT" feat/verify "$other_sha"
  [ "$status" -eq 2 ]
  [ "$output" = "$head_sha" ]

  farm="$(vhf_path_without jq)"
  PATH="$farm" run gaia_verify_pass_record_check "$VHF_ROOT" feat/verify "$head_sha"
  [ "$status" -eq 6 ]

  local corrupt
  for corrupt in 'not json' \
    '{"schema":2,"head":"'"$head_sha"'"}' \
    '{"schema":1,"head":"not-a-sha"}' \
    '{"schema":1}' \
    '[1,2]' \
    '{"schema":1,"head":"'"$head_sha"'"} {"schema":1,"head":"'"$head_sha"'"}'; do
    printf '%s\n' "$corrupt" >"$record"
    run gaia_verify_pass_record_check "$VHF_ROOT" feat/verify "$head_sha"
    [ "$status" -eq 5 ] || { printf 'record [%s] returned %s\n' "$corrupt" "$status" >&2; return 1; }
  done
}

@test "sourcing the read-only helper defines no writer and runs nothing" {
  run env PATH=/nonexistent /bin/bash -c '. "$1" && declare -F' _ "$REPO_ROOT/.gaia/tests/helpers/verify-pass-record.sh"
  [ "$status" -eq 0 ]
  grep -qx 'declare -f gaia_verify_pass_record_check' <<<"$output"
  grep -qx 'declare -f gaia_verify_pass_record_path' <<<"$output"
  grep -qx 'declare -f gaia_verify_pass_record_fields' <<<"$output"
  grep -qiE 'write|remove' <<<"$output" && return 1
  [ "$(grep -c '^declare -f ' <<<"$output")" -eq 3 ]
}
