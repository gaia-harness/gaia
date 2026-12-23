#!/usr/bin/env bats
#
# Tests for .gaia/tests/verify-harness.sh: argument handling, branch-mode
# preconditions, the checks each mode runs, round mode's delta, the line-limit
# step and the release-bookkeeping fast path. Most tests build a fixture
# repository and its origin under $BATS_TEST_TMPDIR with
# .gaia/tests/lib/helpers/verify-harness-fixture.sh, whose stub checks log the
# toplevel they ran from, so a passing case proves a check ran rather than a
# label printed. The missing-tool probes live in verify-harness-tools.bats,
# the merge-base comparison and push mode in verify-harness-baseline.bats, and
# the run record in verify-harness-run-record.bats.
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

missing_manifest_diagnostic() {
  printf '  - Manifest claims paths missing from staging tree:\n  -   apps/web/app/gone.ts\nFAIL  01-files-present.sh: 1 manifest path(s) missing from staging'
}

# bats test_tags=protected
@test "branch mode reports every failure" {
  fixture
  vhf_control 01-files-present "$(missing_manifest_diagnostic)"
  vhf_control 02-marker-strip "  - Source has marker block but staged counterpart missing: .claude/hooks/x.sh"
  vhf_commit "break the manifest and the marker strip"
  run_runner branch
  [ "$status" -eq 1 ]
  has_line '^FAIL  01-files-present \([0-9]+s\)$'
  has 'apps/web/app/gone.ts'
  has_line '^FAIL  02-marker-strip \([0-9]+s\)$'
  has '.claude/hooks/x.sh'
  has_line '^PASS  shell-lint \([0-9]+s\)$'
  has '  reproduce: bash .gaia/tests/distribution/01-files-present.sh'
  has 'VERDICT  fail: 2 check(s) failed and were not shown pre-existing on their base commit'
  lacks 'PRE-EXISTING'
}

# One fixture for every case: the branch case runs on the feature branch, then
# the round case on a commit of its own. Each change touches a suite and a file
# suites name, which the change selector would pick, so an empty bats log means
# no bats ran for a reason other than an empty selection.
@test "no mode runs a bats step, even with bats installed and a change touching a suite" {
  command -v bats >/dev/null || skip "bats not installed"
  fixture

  begin_case "branch mode runs every non-bats check and no bats"
  vhf_add_test suites/whole.bats two
  printf 'x two\n' >src/x-input.txt
  vhf_commit "a change to a marked suite and to a file another suite names"
  run_runner branch
  [ "$status" -eq 0 ]
  every_label_is PASS shell-lint line-limit 'release-scrub leak check' 01-files-present 02-marker-strip
  lacks 'bats'
  grep -q '^bats' "$VERIFY_FIXTURE_LOG" && { cat "$VERIFY_FIXTURE_LOG" >&2; return 1; }
  [ "$(vhf_log_entries shell-lint)" = "$VHF_ROOT" ]

  begin_case "round mode runs every non-bats check and no bats"
  printf 's2 two\n' >.claude/rules/s2-rule.md
  vhf_commit "a harness change a suite names"
  run_runner round
  [ "$status" -eq 0 ]
  has 'DELTA  the HEAD commit: 1 path(s)'
  every_label_is PASS shell-lint line-limit 'release-scrub leak check' 01-files-present 02-marker-strip
  has 'SKIP  bats whole-tree: round mode leaves bats to CI'
  has 'SKIP  bats selected: round mode leaves bats to CI'
  # Past those two lines, nothing about bats.
  output="$(grep -v '^SKIP  bats ' <<<"$output")"
  lacks 'bats'
  grep -q '^bats' "$VERIFY_FIXTURE_LOG" && { cat "$VERIFY_FIXTURE_LOG" >&2; return 1; }
  true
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

@test "round mode measures line growth from the pull request's base the audit names, not the merge base with main" {
  fixture
  mkdir -p content
  printf 'stacked\n' >content/parent.txt
  vhf_commit "a parent branch's commit"
  parent_head="$(vhf_git rev-parse HEAD)"
  printf 'child\n' >content/child.txt
  vhf_commit "the pull request's commit"
  run env GAIA_VERIFY_LINE_LIMIT_BASE="$parent_head" bash "$VHF_ROOT/.gaia/tests/verify-harness.sh" round
  [ "$status" -eq 0 ]
  [ "$(sed -n '$p' "$VERIFY_FIXTURE_LOG.line-limit-arguments")" \
    = "fitness check --json --scope all --fail-on error --only authoring.harness --config .claude/gaia-fitness.json --base $parent_head" ]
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
  has '  .claude/hooks/grown-hook.sh:1 authoring.harness.growth: over the limit'
  merge_base="$(vhf_git merge-base HEAD refs/remotes/origin/main)"
  has "  reproduce: ./.gaia/cli/gaia fitness check --json --scope all --fail-on error --only authoring.harness --config .claude/gaia-fitness.json --base $merge_base"
  [ "$(vhf_log_entries line-limit | sed -n 1p)" = "$VHF_ROOT" ]
  [ "$(sed -n 1p "$VERIFY_FIXTURE_LOG.line-limit-arguments")" \
    = "fitness check --json --scope all --fail-on error --only authoring.harness --config .claude/gaia-fitness.json --base $merge_base" ]
  vhf_git checkout -q -- control/line-limit

  begin_case "a shell-lint failure names the check, the file and the reproduce command"
  vhf_control shell-lint "$(printf 'In scripts/broken-lint.sh line 3:\necho $unquoted\n     ^-- SC2086 (info): Double quote to prevent globbing.')"
  vhf_commit "a lint finding"
  run_runner branch
  [ "$status" -eq 1 ]
  has_line '^FAIL  shell-lint \([0-9]+s\)$'
  has 'scripts/broken-lint.sh'
  has '  reproduce: bash .gaia/tests/shell-lint.sh'
}

# real_fitness_cli: swap the stub for the committed CLI and give the fixture
# what the line-limit rules read: the maintainer marker and a root CLAUDE.md.
real_fitness_cli() {
  cp "$REPO_ROOT/.gaia/cli/gaia" .gaia/cli/gaia
  mkdir -p .claude/rules/maintainers
  printf '# marker\n' >.claude/rules/maintainers/harness-triage-threshold.md
  printf '# root\n' >CLAUDE.md
}

# bats test_tags=protected
@test "the committed fitness CLI warns on a script grown past 400 lines and fails one grown by more than a quarter" {
  fixture --no-branch
  real_fitness_cli
  seq 1 400 >.gaia/scripts/grown.sh
  vhf_commit "a script at the limit on main"
  vhf_branch

  begin_case "growth that ends past 400 lines by under a quarter only warns"
  seq 1 420 >.gaia/scripts/grown.sh
  vhf_commit "the script grown to 420 lines"
  run_runner round
  [ "$status" -eq 0 ]
  every_label_is PASS line-limit

  begin_case "growth past a quarter of the merge-base size fails, naming both sizes"
  seq 1 501 >.gaia/scripts/grown.sh
  vhf_commit "the script grown to 501 lines"
  run_runner round
  [ "$status" -eq 1 ]
  has_line '^FAIL  line-limit \([0-9]+s\)$'
  has '.gaia/scripts/grown.sh:1 authoring.harness.growth: The file grew from 400 to 501 lines'
}

# The audit's fix gate: growth is measured from the pull request's base, as CI
# does, and only the files the author had already pushed over are excused.
# bats test_tags=protected
@test "round mode fails a fix that pushes a file over the line limit and excuses the author's own breach" {
  fixture --no-branch
  real_fitness_cli
  seq 1 260 >.gaia/scripts/grown.sh
  seq 1 260 >.gaia/scripts/doubled.sh
  vhf_commit "two short scripts on main"
  vhf_branch
  merge_base="$(vhf_git rev-parse HEAD)"
  seq 1 399 >.gaia/scripts/grown.sh
  seq 1 520 >.gaia/scripts/doubled.sh
  seq 1 398 >.gaia/scripts/added.sh
  vhf_commit "the pull request grows both and adds a third"
  audited_head="$(vhf_git rev-parse HEAD)"

  begin_case "a fix that leaves every file on its side of the limit passes"
  seq 1 400 >.gaia/scripts/grown.sh
  seq 1 525 >.gaia/scripts/doubled.sh
  run env GAIA_VERIFY_LINE_LIMIT_BASE="$merge_base" GAIA_VERIFY_LINE_LIMIT_AUDITED_HEAD="$audited_head" \
    bash "$VHF_ROOT/.gaia/tests/verify-harness.sh" round
  [ "$status" -eq 0 ]
  has_line '^PRE-EXISTING  line-limit: also fails on audited head [0-9a-f]+ \([0-9]+s\)$'
  [ "$(block_after 'PRE-EXISTING  line-limit' | sed -n 1p)" = "  .gaia/scripts/doubled.sh" ]

  begin_case "a fix that takes a grown file and a new one past the limit fails on those two alone"
  seq 1 404 >.gaia/scripts/grown.sh
  seq 1 401 >.gaia/scripts/added.sh
  run env GAIA_VERIFY_LINE_LIMIT_BASE="$merge_base" GAIA_VERIFY_LINE_LIMIT_AUDITED_HEAD="$audited_head" \
    bash "$VHF_ROOT/.gaia/tests/verify-harness.sh" round
  [ "$status" -eq 1 ]
  [ "$(block_after 'FAIL  line-limit' | sed -n 1,2p)" = "$(printf '  .gaia/scripts/added.sh\n  .gaia/scripts/grown.sh')" ]

  begin_case "a file that only warned at the audited head is not excused once the fix makes it fail"
  vhf_git checkout -q -- .gaia/scripts
  vhf_git rm -q .gaia/scripts/doubled.sh
  seq 1 400 >.gaia/scripts/grown.sh
  vhf_commit "a base with a script at the limit"
  warned_base="$(vhf_git rev-parse HEAD)"
  seq 1 450 >.gaia/scripts/grown.sh
  # A real error beside the warning: a passing audited head is never read.
  seq 1 401 >.gaia/scripts/breach.sh
  vhf_commit "the author warns on one script and breaches with another"
  warned_head="$(vhf_git rev-parse HEAD)"
  seq 1 501 >.gaia/scripts/grown.sh
  run env GAIA_VERIFY_LINE_LIMIT_BASE="$warned_base" GAIA_VERIFY_LINE_LIMIT_AUDITED_HEAD="$warned_head" \
    bash "$VHF_ROOT/.gaia/tests/verify-harness.sh" round
  [ "$status" -eq 1 ]
  [ "$(block_after 'PRE-EXISTING  line-limit' | sed -n 1p)" = "  .gaia/scripts/breach.sh" ]
  [ "$(block_after 'FAIL  line-limit' | sed -n 1p)" = "  .gaia/scripts/grown.sh" ]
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
  vhf_git checkout -q -- src/x-input.txt

  printf 'case: %s\n' "branch mode refuses a detached HEAD and runs nothing"
  vhf_git checkout -q --detach
  run_runner branch
  [ "$status" -eq 3 ]
  has 'REFUSED  branch mode verifies a branch, and HEAD is detached'
  [ ! -s "$VERIFY_FIXTURE_LOG" ]
}

@test "branch mode warns about untracked harness files it does not cover" {
  fixture
  printf 'draft\n' >.claude/rules/untracked-draft.md
  run_runner branch
  [ "$status" -eq 0 ]
  has 'WARN  1 untracked file(s) under harness paths are not covered by this run: .claude/rules/untracked-draft.md'
}

# bats test_tags=protected
@test "a missing origin/main warns, skips line-limit and fails a failing check" {
  fixture
  vhf_control 01-files-present "$(missing_manifest_diagnostic)"
  vhf_commit "a manifest failure"
  vhf_git update-ref -d refs/remotes/origin/main
  run_runner branch
  [ "$status" -eq 1 ]
  has 'WARN  refs/remotes/origin/main not found: run git fetch origin main'
  every_label_is SKIP line-limit
  has_line '^FAIL  01-files-present \([0-9]+s\)$'
  has '  reproduce: bash .gaia/tests/distribution/01-files-present.sh'
  lacks 'PRE-EXISTING'
}

# bats test_tags=protected
@test "no flag, operand or mode skips the run" {
  fixture
  local arguments
  for arguments in "branch --skip" "branch extra" "round --force" "delta" "-n" "bogus" "push" "push not-a-sha" ""; do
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
  local own_suite own_suites
  own_suites=("$BATS_TEST_DIRNAME/verify-harness.bats" "$BATS_TEST_DIRNAME/verify-harness-tools.bats"
    "$BATS_TEST_DIRNAME/verify-harness-baseline.bats" "$BATS_TEST_DIRNAME/verify-harness-run-record.bats"
    "$BATS_TEST_DIRNAME/verify-harness-exit-line.bats")
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/helpers/bats-mark-patterns.sh"
  for own_suite in "${own_suites[@]}"; do
    [ -f "$own_suite" ] || { printf 'missing suite %s\n' "$own_suite" >&2; return 1; }
    # shellcheck disable=SC2154 # assigned by the sourced pattern file
    grep -qE "$verify_whole_tree_mark_pattern" "$own_suite" && { printf 'marked: %s\n' "$own_suite" >&2; return 1; }
  done
  [ -f "$REPO_ROOT/.gaia/tests/whole-tree-mark-guard.sh" ] || skip "the whole-tree mark guard is not in this tree"
  # gaia-lint-ignore whole-tree-mark-guard: the operand is not the tracked tree; the guard
  # scans only the runner's own suites, and this suite names each of them
  run bash "$REPO_ROOT/.gaia/tests/whole-tree-mark-guard.sh" --root "$REPO_ROOT" "${own_suites[@]}"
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
# check log; the mixed case commits last, on top of the bookkeeping commit.
# bats test_tags=protected
@test "a release-bookkeeping branch runs only the manifest check; any other change takes the full verification" {
  command -v node >/dev/null || skip "node not installed"
  release_fixture

  printf 'case: %s\n' "a release-bookkeeping branch runs only the manifest check"
  run_runner branch
  [ "$status" -eq 0 ]
  has 'RELEASE  bookkeeping 1.0.0 -> 1.1.0'
  has_line '^PASS  release manifest --check \([0-9]+s\)$'
  every_label_is SKIP shell-lint line-limit 'distribution checks'
  [ ! -s "$VERIFY_FIXTURE_LOG" ]
  if command -v jq >/dev/null; then
    [ "$(tail -n 1 "$VHF_RUNS" | jq .changed_paths)" = \
      "$(vhf_git diff --name-only --no-renames refs/remotes/origin/main HEAD -- | wc -l | tr -d ' ')" ] || return 1
  fi

  printf 'case: %s\n' "a release-bookkeeping branch whose manifest check fails fails the run"
  MANIFEST_CHECK_FAILS=1 run_runner branch
  [ "$status" -eq 1 ]
  has_line '^FAIL  release manifest --check \([0-9]+s\)$'

  printf 'case: %s\n' "a release branch that also changes anything else takes the full verification"
  printf 'x2\n' >src/x-input.txt
  vhf_commit "a code change riding the release"
  run_runner branch
  lacks 'RELEASE  '
  has_line '^PASS  shell-lint \([0-9]+s\)$'
}
