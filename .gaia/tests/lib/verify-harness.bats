#!/usr/bin/env bats
#
# Tests for .gaia/tests/verify-harness.sh: argument handling, branch-mode
# preconditions and selection, round mode's narrower selection, and the missing-tool
# probes. Most tests build a fixture repository and its origin under $BATS_TEST_TMPDIR with
# .gaia/tests/lib/helpers/verify-harness-fixture.sh, whose stub checks log the
# toplevel they ran from, so a passing case proves a check ran rather than a
# label printed. The merge-base comparison and the pass record live in
# verify-harness-baseline.bats.
#
# VERIFY_HARNESS_SOURCE_DIRECTORY points the fixture at a scratch copy of the
# runner and its helpers, which is how a mutant runs without touching the
# working files.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/lib/verify-harness.bats < /dev/null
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

# every_label_is <SKIP|PASS> <label>...: each label's one outcome line.
every_label_is() {
  local outcome="$1" label
  shift
  for label in "$@"; do
    if [ "$outcome" = SKIP ]; then
      has_line "^SKIP  $label: " || return 1
      grep -qE -- "^PASS  $label " <<<"$output" && { printf 'skipped step printed PASS: %s\n' "$label" >&2; return 1; }
    else
      has_line "^PASS  $label \\([0-9]+s\\)$" || return 1
      grep -qE -- "^SKIP  $label: " <<<"$output" && { printf 'passing step printed SKIP: %s\n' "$label" >&2; return 1; }
    fi
  done
  true
}

missing_manifest_diagnostic() {
  printf '  - Manifest claims paths missing from staging tree:\n  -   apps/web/app/gone.ts\nFAIL  01-files-present.sh: 1 manifest path(s) missing from staging'
}

# bats test_tags=protected
@test "branch mode reports every failure and withholds the pass record" {
  fixture
  mkdir -p content
  printf 'FORBIDDEN\n' >content/new-page.txt
  vhf_control 01-files-present "$(missing_manifest_diagnostic)"
  vhf_commit "break the whole-tree suite and the manifest"
  run_runner branch
  [ "$status" -eq 1 ]
  has 'suites/whole.bats: whole content'
  has_line '^FAIL  bats whole-tree \([0-9]+s\)$'
  has_line '^FAIL  01-files-present \([0-9]+s\)$'
  has 'apps/web/app/gone.ts'
  has_line '^PASS  shell-lint \([0-9]+s\)$'
  has '  reproduce: bash .gaia/tests/distribution/01-files-present.sh'
  has '  reproduce: bash .gaia/scripts/bats5.sh --filter-tags whole-tree suites/whole.bats < /dev/null'
  lacks 'PRE-EXISTING'
  has 'No pass record written'
  [ ! -e "$VHF_RECORD" ]
}

@test "branch mode selects over the merge-base range, not only the HEAD commit" {
  fixture
  vhf_control x-input "broken"
  vhf_commit "break the x suite"
  printf 'page two\n' >apps/web/app/page.txt
  vhf_commit "an unrelated HEAD commit"
  run_runner branch
  [ "$status" -eq 1 ]
  has_line '^FAIL  bats selected \([0-9]+s\)$'
  has 'suites/x.bats: x input'
  has '  reproduce: bash .gaia/scripts/bats5.sh suites/x.bats < /dev/null'
  lacks '--filter-tags suites/x.bats'
}

# case_fixture <directory> [--no-branch]: a fresh fixture for a case of a
# table whose history the earlier cases cannot share, in its own directory
# under the test's temporary directory, with PATH reset so an earlier
# fixture's shim does not stay first.
case_fixture() {
  local case_directory="$1"
  shift
  BATS_TEST_TMPDIR="$TABLE_TMPDIR/$case_directory"
  mkdir -p "$BATS_TEST_TMPDIR"
  PATH="$TABLE_PATH"
  fixture "$@"
}

# begin_case <label>: name the case in the output and start its check log
# empty, so one case's log entries never satisfy the next case's assertions.
begin_case() {
  printf 'case: %s\n' "$1"
  : >"$VERIFY_FIXTURE_LOG"
}

# The per-test-marked cases share one fixture whose main carries the marked
# suites, and the file-marked cases share the plain fixture. The second case of
# each pair builds on the first: branch mode selects over the merge-base range,
# so the earlier unrelated commit stays in the range.
@test "the whole-tree step runs the marked tests of an unselected suite, and a marked suite the change selects runs once in full" {
  TABLE_TMPDIR="$BATS_TEST_TMPDIR"
  TABLE_PATH="$PATH"

  case_fixture per-test --no-branch
  begin_case "the whole-tree step runs only the per-test-marked tests of a suite nothing selects"
  vhf_write_suite suites/pertest.bats tests:keep keep dropone droptwo
  vhf_write_suite suites/listed.bats tests+:listed listed other
  vhf_commit "suites marking one test each"
  vhf_branch
  printf 'page two\n' >apps/web/app/page.txt
  vhf_commit "an unrelated branch change"
  run_runner branch
  [ "$status" -eq 0 ]
  every_label_is PASS 'bats whole-tree'
  [ "$(vhf_suite_runs suites/pertest.bats "$VHF_ROOT")" = "pertest keep" ]
  [ "$(vhf_suite_runs suites/listed.bats "$VHF_ROOT")" = "listed listed" ]

  begin_case "a per-test-marked suite the change selects runs every test exactly once"
  vhf_add_test suites/pertest.bats extra
  vhf_commit "the branch changes the marked suite"
  run_runner branch
  [ "$status" -eq 0 ]
  every_label_is PASS 'bats whole-tree' 'bats selected'
  [ "$(vhf_suite_runs suites/pertest.bats "$VHF_ROOT" | LC_ALL=C sort | tr '\n' ',')" = "pertest dropone,pertest droptwo,pertest extra,pertest keep," ]

  case_fixture file-marked
  begin_case "the whole-tree step runs every test of a file-marked suite nothing selects"
  printf 'page two\n' >apps/web/app/page.txt
  vhf_commit "an unrelated branch change"
  run_runner branch
  [ "$status" -eq 0 ]
  every_label_is PASS 'bats whole-tree'
  [ "$(vhf_suite_runs suites/whole.bats "$VHF_ROOT" | LC_ALL=C sort | tr '\n' ',')" = "whole content,whole one,whole zero," ]

  begin_case "a file-marked suite the change selects runs once in full and the whole-tree step says so"
  vhf_add_test suites/whole.bats two
  vhf_commit "the branch changes the file-marked suite"
  run_runner branch
  [ "$status" -eq 0 ]
  has_line '^SKIP  bats whole-tree: every marked suite runs in full under bats selected$'
  has_line '^PASS  bats selected \([0-9]+s\)$'
  [ "$(vhf_suite_runs suites/whole.bats "$VHF_ROOT" | LC_ALL=C sort | tr '\n' ',')" = "whole content,whole one,whole two,whole zero," ]
}

# One fixture for every case. Round mode reads only the HEAD commit or the
# uncommitted delta, so each case's own commit (or staged change) is its whole
# delta; the staged case commits its change after its run so it leaves the
# next case a clean tree. The parentless case runs first, on main's root commit.
@test "round mode selects over the HEAD delta, skips unreferenced deltas, leaves marked suites to branch mode" {
  fixture --no-branch

  begin_case "round mode on a parentless HEAD selects over the empty tree without error"
  run_runner round
  [ "$status" -eq 0 ]
  has 'DELTA  the root commit'
  lacks 'FAIL  bats selected'
  has "SKIP  bats whole-tree: round mode leaves the whole-tree suites to branch mode and CI"
  vhf_branch

  begin_case "round mode skips both bats steps when no suite references its delta"
  printf 'page two\n' >apps/web/app/page.txt
  vhf_commit "a frontend-only change"
  run_runner round
  [ "$status" -eq 0 ]
  has 'DELTA  the HEAD commit: 1 path(s)'
  has "SKIP  bats whole-tree: round mode leaves the whole-tree suites to branch mode and CI"
  has_line '^SKIP  bats selected: no suite references the round'"'"'s delta$'
  grep -q '^bats' "$VERIFY_FIXTURE_LOG" && { cat "$VERIFY_FIXTURE_LOG" >&2; return 1; }
  [ "$(vhf_log_entries shell-lint)" = "$VHF_ROOT" ]
  [ "$(vhf_log_entries build-staging)" = "$VHF_ROOT" ]
  [ "$(vhf_log_entries 01-files-present)" = "$VHF_ROOT" ]
  [ "$(vhf_log_entries 02-marker-strip)" = "$VHF_ROOT" ]

  begin_case "round mode runs the HEAD commit's selection and leaves the marked suites to branch mode"
  printf 's1 two\n' >src/s1-input.txt
  vhf_commit "an earlier commit touching what s1 names"
  printf 's2 two\n' >.claude/rules/s2-rule.md
  vhf_commit "a HEAD commit touching a harness rule s2 names"
  run_runner round
  [ "$status" -eq 0 ]
  has "SKIP  bats whole-tree: round mode leaves the whole-tree suites to branch mode and CI"
  has_line '^PASS  bats selected \([0-9]+s\)$'
  [ "$(vhf_suite_runs suites/s2.bats "$VHF_ROOT")" = "s2 rule" ]
  [ -z "$(vhf_suite_runs suites/whole.bats "$VHF_ROOT")" ]
  [ -z "$(vhf_suite_runs suites/s1.bats "$VHF_ROOT")" ]

  begin_case "round mode runs no marked suite for a staged harness change nothing selects"
  printf 'new rule\n' >.claude/rules/unnamed-rule.md
  vhf_git add .claude/rules/unnamed-rule.md
  run_runner round
  [ "$status" -eq 0 ]
  has 'DELTA  uncommitted tracked changes against HEAD'
  has "SKIP  bats whole-tree: round mode leaves the whole-tree suites to branch mode and CI"
  has_line '^SKIP  bats selected: '
  [ -z "$(vhf_suite_runs suites/whole.bats "$VHF_ROOT")" ]
  vhf_commit "the staged rule"

  begin_case "round mode runs a marked suite its delta selects under bats selected"
  vhf_add_test suites/whole.bats two
  vhf_commit "a HEAD commit editing the marked suite"
  run_runner round
  [ "$status" -eq 0 ]
  has "SKIP  bats whole-tree: round mode leaves the whole-tree suites to branch mode and CI"
  has_line '^PASS  bats selected \([0-9]+s\)$'
  [ "$(vhf_suite_runs suites/whole.bats "$VHF_ROOT" | LC_ALL=C sort | tr '\n' ',')" = "whole content,whole one,whole two,whole zero," ]
}

@test "round mode hands shell-lint the round's delta as its path list" {
  fixture
  cat >.gaia/tests/shell-lint.sh <<'STUB'
#!/usr/bin/env bash
# Carries the `--paths-from)` literal the runner probes for before passing it.
case "$1" in
  --paths-from) tr '\0' '\n' <"$2" | sed 's/^/shell-lint-path|/' >>"$VERIFY_FIXTURE_LOG" ;;
  *) printf 'shell-lint-path|whole tree\n' >>"$VERIFY_FIXTURE_LOG" ;;
esac
STUB
  vhf_commit "a shell-lint stub that logs its path list"
  printf 's1 two\n' >src/s1-input.txt
  vhf_commit "a HEAD commit touching one file"
  run_runner round
  [ "$status" -eq 0 ]
  [ "$(vhf_log_entries shell-lint-path)" = "src/s1-input.txt" ] || { cat "$VERIFY_FIXTURE_LOG" >&2; return 1; }
}

# A harness commit, so both bats steps would run with every tool present.
harness_commit() {
  printf 's2 two\n' >.claude/rules/s2-rule.md
  vhf_commit "a harness change s2 names"
}

@test "the tool farm skips a non-executable file that comes earlier on PATH" {
  fixture
  shadow_directory="$BATS_TEST_TMPDIR/shadow"
  mkdir -p "$shadow_directory"
  printf 'export PATH\n' >"$shadow_directory/env"
  chmod 644 "$shadow_directory/env"
  PATH="$shadow_directory:$PATH"
  farm="$(vhf_path_without)"
  run "$farm/env" true
  [ "$status" -eq 0 ]
}

@test "a missing linter still runs shell-lint's folded guards and says so" {
  fixture
  cat >.gaia/tests/shell-lint.sh <<'STUB'
#!/usr/bin/env bash
# Carries the `| guards)` literal the runner probes for before passing it.
case "$1 $2" in
  "--only guards") printf 'shell-lint-mode|guards only\n' >>"$VERIFY_FIXTURE_LOG" ;;
  *) printf 'shell-lint-mode|whole\n' >>"$VERIFY_FIXTURE_LOG" ; exit 1 ;;
esac
# '' | bash32-parse | guards) ;;
STUB
  vhf_commit "a shell-lint stub that logs its mode"
  harness_commit
  farm="$(vhf_path_without shellcheck)"
  run env PATH="$farm" bash "$VHF_ROOT/.gaia/tests/verify-harness.sh" branch
  [ "$status" -eq 0 ]
  has 'WARN  shellcheck not found: install with brew install shellcheck; CI remains the only check for the shellcheck and bash-3.2 parse passes of shell-lint'
  [ "$(vhf_log_entries shell-lint-mode)" = "guards only" ] || { cat "$VERIFY_FIXTURE_LOG" >&2; return 1; }
  every_label_is PASS shell-lint 'release-scrub leak check' 01-files-present 02-marker-strip 'bats selected'
  # The partial run shows in the summary and in the pass record, not only in
  # the WARN at the top of the run.
  every_label_is SKIP 'shell-lint shellcheck and bash-3.2 parse passes'
  jq -e '.skipped | index("shell-lint shellcheck and bash-3.2 parse passes: shellcheck not found")' "$VHF_RECORD" >/dev/null \
    || { cat "$VHF_RECORD" >&2; return 1; }
}

# A delta that changes a shell-lint input, such as the gate itself, could create
# findings in files it does not name, so the round lints the whole tree; a delta
# naming no such input still narrows.
@test "round mode lints the whole tree when its delta changes the shell-lint gate" {
  fixture
  cat >.gaia/tests/shell-lint.sh <<'STUB'
#!/usr/bin/env bash
# Carries the `--paths-from)` literal the runner probes for before passing it.
case "$1" in
  --paths-from) printf 'shell-lint-mode|narrowed\n' >>"$VERIFY_FIXTURE_LOG" ;;
  *) printf 'shell-lint-mode|whole\n' >>"$VERIFY_FIXTURE_LOG" ;;
esac
STUB
  vhf_commit "a shell-lint stub that logs its mode"
  run_runner round
  [ "$status" -eq 0 ]
  has 'NOTE  the round delta changes an input of shell-lint'
  [ "$(vhf_log_entries shell-lint-mode)" = "whole" ] || { cat "$VERIFY_FIXTURE_LOG" >&2; return 1; }

  : >"$VERIFY_FIXTURE_LOG"
  printf 's1 two\n' >src/s1-input.txt
  vhf_commit "a HEAD commit touching one ordinary file"
  run_runner round
  [ "$status" -eq 0 ]
  lacks 'NOTE  the round delta changes an input of shell-lint'
  [ "$(vhf_log_entries shell-lint-mode)" = "narrowed" ] || { cat "$VERIFY_FIXTURE_LOG" >&2; return 1; }
}

# One fixture for every case. The branch-mode jq case runs first, while the
# tree is clean; each chmod case restores the mode after its run, since the
# executable bit is tracked and a later case would otherwise see it as a change.
# bats test_tags=protected
@test "a missing tool or non-executable binary skips only its own steps, warns, and (jq in branch mode) withholds the record" {
  fixture
  harness_commit

  begin_case "a missing jq in branch mode skips 01 and writes no pass record, loudly"
  farm="$(vhf_path_without jq)"
  run env PATH="$farm" bash "$VHF_ROOT/.gaia/tests/verify-harness.sh" branch
  [ "$status" -eq 0 ]
  has 'WARN  jq not found: install with brew install jq'
  every_label_is SKIP 01-files-present
  every_label_is PASS shell-lint 'release-scrub leak check' 02-marker-strip 'bats whole-tree' 'bats selected'
  has 'WARN  no pass record written: jq not found; the audit dispatch gate will deny until jq is installed (brew install jq) and branch mode is re-run'
  lacks 'Pass record written'
  [ ! -e "$VHF_RECORD" ]

  begin_case "a missing rsync skips the three distribution checks and says so"
  farm="$(vhf_path_without rsync)"
  run env PATH="$farm" bash "$VHF_ROOT/.gaia/tests/verify-harness.sh" round
  [ "$status" -eq 0 ]
  has 'WARN  rsync not found: install with brew install rsync; CI remains the only check for release-scrub leak check, 01-files-present, 02-marker-strip'
  every_label_is SKIP 'release-scrub leak check' 01-files-present 02-marker-strip
  every_label_is PASS shell-lint 'bats selected'
  [ -z "$(vhf_log_entries build-staging)" ]

  begin_case "a missing bats skips both bats steps and says so"
  farm="$(vhf_path_without bats)"
  run env PATH="$farm" bash "$VHF_ROOT/.gaia/tests/verify-harness.sh" round
  [ "$status" -eq 0 ]
  has 'WARN  bats not found: install with brew install bats-core; CI remains the only check for bats whole-tree, bats selected'
  every_label_is SKIP 'bats whole-tree' 'bats selected'
  every_label_is PASS shell-lint 'release-scrub leak check' 01-files-present 02-marker-strip

  begin_case "a missing node skips the line-limit and knip steps and says so"
  farm="$(vhf_path_without node)"
  run env PATH="$farm" bash "$VHF_ROOT/.gaia/tests/verify-harness.sh" round
  [ "$status" -eq 0 ]
  has 'WARN  node not found: install with brew install node; CI remains the only check for line-limit, knip (.gaia/cli), knip (apps/web)'
  every_label_is SKIP line-limit 'knip \(\.gaia/cli\)' 'knip \(apps/web\)'
  every_label_is PASS shell-lint 'release-scrub leak check' 01-files-present 02-marker-strip 'bats selected'
  [ -z "$(vhf_log_entries line-limit)" ]
  [ -z "$(vhf_log_entries knip)" ]
  [ -z "$(vhf_log_entries web-knip)" ]

  begin_case "a non-executable maintainer binary skips the three distribution checks and says so"
  chmod -x .gaia/cli/gaia-maintainer
  run_runner round
  [ "$status" -eq 0 ]
  has 'WARN  .gaia/cli/gaia-maintainer not found: install with pnpm -C .gaia/cli bundle; CI remains the only check for release-scrub leak check, 01-files-present, 02-marker-strip'
  every_label_is SKIP 'release-scrub leak check' 01-files-present 02-marker-strip
  every_label_is PASS shell-lint
  chmod +x .gaia/cli/gaia-maintainer

  begin_case "a non-executable fitness CLI skips only the line-limit step and says so"
  chmod -x .gaia/cli/gaia
  run_runner round
  [ "$status" -eq 0 ]
  has 'WARN  .gaia/cli/gaia not found or not executable: build with pnpm -C .gaia/cli bundle; CI remains the only check for line-limit'
  every_label_is SKIP line-limit
  every_label_is PASS shell-lint 01-files-present
  chmod +x .gaia/cli/gaia

  begin_case "a missing pnpm skips only the two knip steps and says so"
  farm="$(vhf_path_without pnpm)"
  run env PATH="$farm" bash "$VHF_ROOT/.gaia/tests/verify-harness.sh" round
  [ "$status" -eq 0 ]
  has 'WARN  pnpm not found: install with npm install -g pnpm; CI remains the only check for knip (.gaia/cli), knip (apps/web)'
  every_label_is SKIP 'knip \(\.gaia/cli\)' 'knip \(apps/web\)'
  every_label_is PASS shell-lint line-limit 01-files-present
  [ -z "$(vhf_log_entries knip)" ]
  [ -z "$(vhf_log_entries web-knip)" ]

  begin_case "an uninstalled member skips only its own knip step and says so"
  rmdir .gaia/cli/node_modules
  run_runner round
  [ "$status" -eq 0 ]
  has 'WARN  .gaia/cli/node_modules not found: install with pnpm install; CI remains the only check for knip (.gaia/cli)'
  every_label_is SKIP 'knip \(\.gaia/cli\)'
  every_label_is PASS shell-lint line-limit 'knip \(apps/web\)'
  [ -z "$(vhf_log_entries knip)" ]
  mkdir .gaia/cli/node_modules
  rmdir apps/web/node_modules
  run_runner round
  [ "$status" -eq 0 ]
  has 'WARN  apps/web/node_modules not found: install with pnpm install; CI remains the only check for knip (apps/web)'
  every_label_is SKIP 'knip \(apps/web\)'
  every_label_is PASS 'knip \(\.gaia/cli\)'
  mkdir apps/web/node_modules
}

# A bash that reports major version 3 to bats5.sh's probe and runs the real
# bash for everything else.
write_bash_three_shim() {
  local real_bash shim_directory="$BATS_TEST_TMPDIR/bash-three"
  real_bash="$(command -v bash)"
  mkdir -p "$shim_directory"
  cat >"$shim_directory/bash" <<EOF
#!$real_bash
if [ "\${1:-}" = -c ]; then
  case "\${2:-}" in *BASH_VERSINFO*) echo 3; exit 0 ;; esac
fi
exec "$real_bash" "\$@"
EOF
  chmod +x "$shim_directory/bash"
  printf '%s\n' "$shim_directory"
}

@test "bats still runs under a degraded bash or without a parallel runner and relays the warning" {
  fixture
  vhf_empty_candidates
  harness_commit

  begin_case "bats still runs under a bash 3.2 and relays the bats5 warning"
  shim_directory="$(write_bash_three_shim)"
  run env PATH="$shim_directory:$PATH" bash "$VHF_ROOT/.gaia/tests/verify-harness.sh" round
  [ "$status" -eq 0 ]
  has 'WARNING: bats will run under bash 3'
  every_label_is PASS 'bats selected'

  begin_case "bats still runs without a parallel runner and relays the serial warning"
  farm="$(vhf_path_without parallel rush)"
  run env PATH="$farm" bash "$VHF_ROOT/.gaia/tests/verify-harness.sh" round
  [ "$status" -eq 0 ]
  has 'bats5: --jobs needs GNU parallel (brew install parallel); running serially.'
  every_label_is PASS 'bats selected'
}

# One fixture for both cases: the uncommitted line-limit breach is restored
# before the shell-lint finding is committed for the branch run.
# bats test_tags=protected
@test "a failing check names the check, the file and the reproduce command" {
  fixture

  begin_case "round mode fails an uncommitted line-limit breach, naming the file, the rule and the reproduce command"
  vhf_control line-limit ".claude/hooks/grown-hook.sh"
  run_runner round
  [ "$status" -eq 1 ]
  has_line '^FAIL  line-limit \([0-9]+s\)$'
  has '  .claude/hooks/grown-hook.sh:1 authoring.harness.max-lines: over the limit'
  has '  reproduce: ./.gaia/cli/gaia fitness check --json --scope all --fail-on error --only authoring.harness.max-lines --config .claude/gaia-fitness.json'
  [ "$(vhf_log_entries line-limit | sed -n 1p)" = "$VHF_ROOT" ]
  [ "$(cat "$VERIFY_FIXTURE_LOG.line-limit-arguments")" \
    = "fitness check --json --scope all --fail-on error --only authoring.harness.max-lines --config .claude/gaia-fitness.json" ]
  vhf_git checkout -q -- control/line-limit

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

  begin_case "a pnpm exit 1 with no knip finding is not reported as a finding"
  vhf_control knip "ERR_PNPM_NO_SCRIPT  Missing script: knip"
  run_runner round
  [ "$status" -eq 1 ]
  has_line '^FAIL  knip \(\.gaia/cli\) \([0-9]+s\)$'
  has '  (no merge-base re-run: exit 1 with no knip finding in the output, so pnpm may have failed before knip ran)'
  lacks 'knip fails on any finding'
  lacks 'run pnpm install and re-run'
  vhf_git checkout -q -- control/knip

  begin_case "a shell-lint failure names the check, the file and the reproduce command"
  vhf_control shell-lint "$(printf 'In scripts/broken-lint.sh line 3:\necho $unquoted\n     ^-- SC2086 (info): Double quote to prevent globbing.')"
  vhf_commit "a lint finding"
  run_runner branch
  [ "$status" -eq 1 ]
  has_line '^FAIL  shell-lint \([0-9]+s\)$'
  has 'scripts/broken-lint.sh'
  has '  reproduce: bash .gaia/tests/shell-lint.sh'
}

@test "a knip finding main already has still fails, as in CI, with no merge-base re-run" {
  fixture --no-branch
  vhf_control knip "staleExport  src/old.ts:3:14"
  vhf_commit "main carries a knip finding"
  vhf_branch
  run_runner branch
  [ "$status" -eq 1 ]
  has_line '^FAIL  knip \(\.gaia/cli\) \([0-9]+s\)$'
  has '  (no merge-base re-run: knip fails on any finding, as CI does)'
  has '  next: if a dependency manifest changed here or in a merge, run pnpm install and re-run'
  has 'VERDICT  fail: 1 check(s) failed, including knip, which is never compared with the merge base'
  grep -qE '^PRE-EXISTING  knip' <<<"$output" && return 1
  [ "$(vhf_log_entries knip)" = "$VHF_ROOT" ]
}

# real_fitness_cli: swap the stub for the committed CLI and give the fixture
# what the line-limit rule reads: the maintainer marker, a root CLAUDE.md, and
# ceilings for the copied scripts already over 400 lines, at their own counts.
real_fitness_cli() {
  local script_path ceilings="{}"
  cp "$REPO_ROOT/.gaia/cli/gaia" .gaia/cli/gaia
  mkdir -p .claude/rules/maintainers .claude/maintainers
  printf '# marker\n' >.claude/rules/maintainers/harness-triage-threshold.md
  printf '# root\n' >CLAUDE.md
  for script_path in .gaia/scripts/*.sh; do
    [ "$(wc -l <"$script_path" | tr -d ' ')" -gt 400 ] || continue
    ceilings="$(jq --arg path "$script_path" --argjson lines "$(wc -l <"$script_path" | tr -d ' ')" \
      '.[$path] = $lines' <<<"$ceilings")"
  done
  jq -n --argjson ceilings "$ceilings" '{ceilings: $ceilings}' >.claude/maintainers/line-limit-ceilings.json
}

@test "the committed fitness CLI fails a script grown past its ceiling and passes once the ceiling is raised" {
  fixture
  real_fitness_cli
  seq 1 405 >.gaia/scripts/grown.sh
  jq '.ceilings[".gaia/scripts/grown.sh"] = 404' .claude/maintainers/line-limit-ceilings.json >ceilings.json
  mv ceilings.json .claude/maintainers/line-limit-ceilings.json
  vhf_commit "a script one line past its ceiling"
  run_runner round
  [ "$status" -eq 1 ]
  has_line '^FAIL  line-limit \([0-9]+s\)$'
  has '.gaia/scripts/grown.sh:1 authoring.harness.max-lines: The file is 405 lines, past its grandfathered ceiling of 404.'
  jq '.ceilings[".gaia/scripts/grown.sh"] = 405' .claude/maintainers/line-limit-ceilings.json >ceilings.json
  mv ceilings.json .claude/maintainers/line-limit-ceilings.json
  vhf_commit "the ceiling raised to the file's length"
  run_runner round
  [ "$status" -eq 0 ]
  every_label_is PASS line-limit
}

# One fixture for both refusals: the dirty file is restored before HEAD is
# detached. Neither refusal runs a check, so the log stays empty throughout.
# bats test_tags=protected
@test "branch mode refuses uncommitted tracked changes and a detached HEAD and runs nothing" {
  fixture

  printf 'case: %s\n' "branch mode refuses uncommitted tracked changes and runs nothing"
  printf 'dirty\n' >src/x-input.txt
  run_runner branch
  [ "$status" -eq 3 ]
  has 'REFUSED  uncommitted tracked changes (see git status): commit first'
  [ ! -s "$VERIFY_FIXTURE_LOG" ]
  [ ! -e "$VHF_RECORD" ]
  vhf_git checkout -q -- src/x-input.txt

  printf 'case: %s\n' "branch mode refuses a detached HEAD and runs nothing"
  vhf_git checkout -q --detach
  run_runner branch
  [ "$status" -eq 3 ]
  has 'REFUSED  branch mode verifies a branch, and HEAD is detached'
  [ ! -s "$VERIFY_FIXTURE_LOG" ]
  [ ! -e "$VHF_RECORD" ]
}

@test "branch mode warns about untracked harness files it does not cover" {
  fixture
  printf 'draft\n' >.claude/rules/untracked-draft.md
  run_runner branch
  [ "$status" -eq 0 ]
  has 'WARN  1 untracked file(s) under harness paths are not covered by this run: .claude/rules/untracked-draft.md'
}

@test "branch mode warns that knip reads untracked app files CI will not see" {
  fixture
  printf 'scratch\n' >apps/web/app/scratch.ts
  run_runner branch
  [ "$status" -eq 0 ]
  has "WARN  knip also reads 1 untracked file(s) that CI will not see, so its result may differ from CI's: apps/web/app/scratch.ts"
}

# bats test_tags=protected
@test "a missing origin/main warns, skips the selection and fails a failing check" {
  fixture
  vhf_control 01-files-present "$(missing_manifest_diagnostic)"
  vhf_commit "a manifest failure"
  vhf_git update-ref -d refs/remotes/origin/main
  run_runner branch
  [ "$status" -eq 1 ]
  has 'WARN  refs/remotes/origin/main not found: run git fetch origin main'
  has 'SKIP  bats selected: no merge base with refs/remotes/origin/main (run git fetch origin main)'
  has_line '^FAIL  01-files-present \([0-9]+s\)$'
  has '  reproduce: bash .gaia/tests/distribution/01-files-present.sh'
  lacks 'PRE-EXISTING'
}

# bats test_tags=protected
@test "no flag, operand or mode skips the run" {
  fixture
  local arguments
  for arguments in "branch --skip" "branch extra" "round --force" "-n" "bogus" "push" "push not-a-sha" ""; do
    # shellcheck disable=SC2086
    run bash "$VHF_ROOT/.gaia/tests/verify-harness.sh" $arguments
    [ "$status" -eq 2 ] || { printf 'arguments [%s] exited %s\n' "$arguments" "$status" >&2; return 1; }
  done
  [ ! -s "$VERIFY_FIXTURE_LOG" ]
}

# bats test_tags=protected
@test "no environment variable skips a failing check" {
  fixture
  vhf_control 01-files-present "$(missing_manifest_diagnostic)"
  vhf_commit "a manifest failure"
  run env SKIP=1 GAIA_SKIP_PREPUSH=1 GAIA_SKIP_VERIFY=1 bash "$VHF_ROOT/.gaia/tests/verify-harness.sh" branch
  [ "$status" -eq 1 ]
  has_line '^FAIL  01-files-present \([0-9]+s\)$'
}

@test "the runner's own suites carry no whole-tree mark and pass the mark guard" {
  local own_suite
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/helpers/verify-harness-bats-lib.sh"
  for own_suite in "$BATS_TEST_DIRNAME/verify-harness.bats" "$BATS_TEST_DIRNAME/verify-harness-baseline.bats"; do
    [ -f "$own_suite" ] || { printf 'missing suite %s\n' "$own_suite" >&2; return 1; }
    # shellcheck disable=SC2154 # assigned by the sourced bats lib
    grep -qE "$verify_whole_tree_mark_pattern" "$own_suite" && { printf 'marked: %s\n' "$own_suite" >&2; return 1; }
  done
  [ -f "$REPO_ROOT/.gaia/tests/whole-tree-mark-guard.sh" ] || skip "the whole-tree mark guard is not in this tree"
  # gaia-lint-ignore whole-tree-mark-guard: the operand is not the tracked tree; the guard
  # scans only the two suites named below, and this suite names both
  run bash "$REPO_ROOT/.gaia/tests/whole-tree-mark-guard.sh" --root "$REPO_ROOT" \
    "$BATS_TEST_DIRNAME/verify-harness.bats" "$BATS_TEST_DIRNAME/verify-harness-baseline.bats"
  [ "$status" -eq 0 ]
}

# release_fixture: the fixture with the release bookkeeping files on main at
# 1.0.0, the shared predicate, and a node-runnable manifest-check stub, then a
# feature branch that graduates them to 1.1.0 the way /gaia-release does.
release_fixture() {
  local manifest=.gaia/manifest.json
  fixture --no-branch || return 1
  cp "$REPO_ROOT/.gaia/scripts/release-bookkeeping-check.sh" .gaia/scripts/release-bookkeeping-check.sh || return 1
  printf '#!/usr/bin/env node\nprocess.exit(process.env.MANIFEST_CHECK_FAILS ? 1 : 0);\n' >.gaia/cli/gaia-maintainer
  mkdir -p apps/web wiki
  printf '1.0.0\n' >.gaia/VERSION
  printf '{"files": {}, "generated": "a", "version": "1.0.0"}\n' >"$manifest"
  printf '{"name": "gaia", "version": "1.0.0"}\n' >package.json
  printf '{"name": "frontend", "version": "1.0.0"}\n' >apps/web/package.json
  printf '# Changelog\n\n## [Unreleased]\n\n- **Thing.**\n\n[Unreleased]: https://github.com/example/repo/compare/v1.0.0...HEAD\n' >CHANGELOG.md
  vhf_commit "release files" && vhf_branch || return 1
  printf '1.1.0\n' >.gaia/VERSION
  printf '{"files": {}, "generated": "b", "version": "1.1.0"}\n' >"$manifest"
  printf '{"name": "gaia", "version": "1.1.0"}\n' >package.json
  printf '{"name": "frontend", "version": "1.1.0"}\n' >apps/web/package.json
  printf '# Changelog\n\n## [Unreleased]\n\n## [1.1.0] - 2026-10-29\n\n- **Thing.**\n\n[Unreleased]: https://github.com/example/repo/compare/v1.1.0...HEAD\n[1.1.0]: https://github.com/example/repo/releases/tag/v1.1.0\n' >CHANGELOG.md
  vhf_commit "chore(release): v1.1.0"
}

# One release fixture for every case. The passing case runs first, on an empty
# check log; the failing case clears the record the passing case wrote, so
# only its own run decides whether a record exists; the mixed case commits
# last, on top of the bookkeeping commit.
# bats test_tags=protected
@test "a release-bookkeeping branch runs only the manifest check; any other change takes the full verification" {
  command -v node >/dev/null || skip "node not installed"
  release_fixture

  printf 'case: %s\n' "a release-bookkeeping branch runs only the manifest check and writes the pass record"
  run_runner branch
  [ "$status" -eq 0 ]
  has 'RELEASE  bookkeeping 1.0.0 -> 1.1.0'
  has_line '^PASS  release manifest --check \([0-9]+s\)$'
  every_label_is SKIP shell-lint 'knip \(\.gaia/cli\)' 'knip \(apps/web\)' 'distribution checks' 'bats whole-tree' 'bats selected'
  [ ! -s "$VERIFY_FIXTURE_LOG" ]
  [ -f "$VHF_RECORD" ]

  printf 'case: %s\n' "a release-bookkeeping branch whose manifest check fails withholds the pass record"
  rm -f "$VHF_RECORD"
  MANIFEST_CHECK_FAILS=1 run_runner branch
  [ "$status" -eq 1 ]
  has_line '^FAIL  release manifest --check \([0-9]+s\)$'
  [ ! -e "$VHF_RECORD" ]

  printf 'case: %s\n' "a release branch that also changes anything else takes the full verification"
  printf 'x2\n' >src/x-input.txt
  vhf_commit "a code change riding the release"
  run_runner branch
  lacks 'RELEASE  '
  has_line '^PASS  bats selected \([0-9]+s\)$'
}
