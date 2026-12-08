#!/usr/bin/env bats
#
# Tests for the two knip steps of .gaia/tests/verify-harness.sh
# (.gaia/tests/helpers/verify-harness-knip-lib.sh): what fails them, what the
# merge base downgrades, and the warnings they print. The fixture is
# .gaia/tests/lib/helpers/verify-harness-fixture.sh, whose pnpm shim stands in
# for knip. The missing-tool skips of these steps live in verify-harness.bats.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/lib/verify-harness-knip.bats < /dev/null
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

# begin_case <label>: name the case and start its check log empty.
begin_case() {
  printf 'case: %s\n' "$1"
  : >"$VERIFY_FIXTURE_LOG"
}

# bats test_tags=protected
@test "a failing knip step names the step, the finding or the cause, and the reproduce command" {
  fixture

  begin_case "round mode fails an uncommitted knip finding with CI's command, run at the root"
  vhf_control knip "scratchUnusedExport  src/exit.ts:24:14"
  run_runner round
  [ "$status" -eq 1 ]
  has_line '^FAIL  knip \(\.gaia/cli\) \([0-9]+s\)$'
  has 'scratchUnusedExport  src/exit.ts:24:14'
  has '  reproduce: pnpm -C .gaia/cli knip'
  [ "$(vhf_log_entries knip | sed -n 1p)" = "$VHF_ROOT" ]
  vhf_git checkout -q -- control/knip

  begin_case "round mode fails an uncommitted web knip finding with CI's command, run at the root"
  vhf_control web-knip "unusedHelper  app/utils/helper.ts:3:14"
  run_runner round
  [ "$status" -eq 1 ]
  has_line '^FAIL  knip \(apps/web\) \([0-9]+s\)$'
  has 'unusedHelper  app/utils/helper.ts:3:14'
  has '  reproduce: pnpm -C apps/web exec react-router typegen && pnpm knip'
  [ "$(vhf_log_entries web-knip | sed -n 1p)" = "$VHF_ROOT" ]
  vhf_git checkout -q -- control/web-knip

  begin_case "a failing route typegen fails the web knip step without running knip"
  vhf_control web-typegen "Error: route config failed to load"
  run_runner round
  [ "$status" -eq 1 ]
  has_line '^FAIL  knip \(apps/web\) \([0-9]+s\)$'
  has 'Error: route config failed to load'
  has '  (no merge-base re-run: react-router typegen failed, so knip did not run)'
  lacks 'run pnpm install and re-run'
  [ -z "$(vhf_log_entries web-knip)" ]
  rm -f "$VHF_ROOT/control/web-typegen"

  begin_case "a pnpm exit 1 with no knip finding is not reported as a finding, and names the install step"
  vhf_control knip "ERR_PNPM_NO_SCRIPT  Missing script: knip"
  run_runner round
  [ "$status" -eq 1 ]
  has_line '^FAIL  knip \(\.gaia/cli\) \([0-9]+s\)$'
  has '  (no merge-base re-run: exit 1 with no knip finding in the output, so pnpm may have failed before knip ran)'
  lacks 'merge-base re-run on'
  has '  next: if a dependency manifest changed here or in a merge, run pnpm install and re-run'
}

@test "a pnpm failure main also has still fails: with no knip finding there is nothing to compare" {
  fixture --no-branch
  vhf_control knip "ERR_PNPM_NO_SCRIPT  Missing script: knip"
  vhf_commit "main cannot run knip"
  vhf_branch
  run_runner branch
  [ "$status" -eq 1 ]
  has_line '^FAIL  knip \(\.gaia/cli\) \([0-9]+s\)$'
  lacks 'PRE-EXISTING'
}

@test "a knip heading outside knip's usual issue types still reads as a finding" {
  fixture
  # The shim prints its own heading first; the control adds one no list names.
  vhf_control knip "$(printf 'Configuration hints (1)\nmkfifo  Remove from ignoreBinaries')"
  cat >"$VHF_SHIM/pnpm" <<'STUB'
#!/usr/bin/env bash
toplevel="$(git rev-parse --show-toplevel)"
[ "$*" = "-C .gaia/cli knip" ] && [ -s "$toplevel/control/knip" ] || exit 0
cat "$toplevel/control/knip"
exit 1
STUB
  run_runner round
  [ "$status" -eq 1 ]
  has 'merge-base re-run on'
  lacks 'pnpm may have failed before knip ran'
}

@test "a knip finding main already has is pre-existing, and one the branch adds beside it fails" {
  fixture --no-branch
  vhf_control knip "staleExport  src/old.ts:3:14"
  vhf_commit "main carries a knip finding"
  vhf_branch

  begin_case "only main's finding"
  run_runner branch
  [ "$status" -eq 0 ]
  has_line '^PRE-EXISTING  knip \(\.gaia/cli\): also fails on merge base '
  has '  Unused exports: staleExport src/old.ts'
  grep -qE '^FAIL  knip' <<<"$output" && return 1
  lacks 'run pnpm install and re-run'
  [ -n "$(vhf_log_entries knip | grep -Fx -- "$VHF_ROOT")" ]
  [ -f "$VHF_RECORD" ]

  begin_case "a second finding on the branch, with main's one moved down its file"
  vhf_control knip "$(printf 'staleExport  src/old.ts:9:14\nnewExport  src/new.ts:1:14')"
  vhf_commit "the branch adds a knip finding"
  run_runner branch
  [ "$status" -eq 1 ]
  has_line '^PRE-EXISTING  knip \(\.gaia/cli\): '
  has_line '^FAIL  knip \(\.gaia/cli\) \([0-9]+s\)$'
  has_line '^  Unused exports: newExport src/new\.ts$'
  has '  next: if a dependency manifest changed here or in a merge, run pnpm install and re-run'
  [ ! -e "$VHF_RECORD" ]
}

@test "a knip finding main has still fails on a branch that changes a dependency manifest" {
  fixture --no-branch
  vhf_control knip "staleExport  src/old.ts:3:14"
  vhf_commit "main carries a knip finding"
  vhf_branch
  printf '{}\n' >package.json
  vhf_commit "a manifest change"
  run_runner branch
  [ "$status" -eq 1 ]
  has_line '^FAIL  knip \(\.gaia/cli\) \([0-9]+s\)$'
  has '  (no merge-base re-run: a dependency manifest differs from the merge base'
  lacks 'PRE-EXISTING'
}

@test "branch and round mode warn that knip reads untracked app files CI will not see" {
  fixture
  printf 'scratch\n' >apps/web/app/scratch.ts
  local mode
  for mode in branch round; do
    begin_case "$mode"
    run_runner "$mode"
    [ "$status" -eq 0 ]
    has "WARN  knip also reads 1 untracked file(s) that CI will not see, so its result may differ from CI's: apps/web/app/scratch.ts"
  done
}
