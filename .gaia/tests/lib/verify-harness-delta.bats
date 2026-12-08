#!/usr/bin/env bats
#
# Tests for .gaia/tests/verify-harness.sh delta mode: what it runs over the
# commits since the branch's last pass record, the chained record it writes,
# and each fallback to branch mode. The fixture is
# .gaia/tests/lib/helpers/verify-harness-fixture.sh, whose stub checks and
# fixture suites log where they ran, so a case proves what ran rather than a
# label printed. The dispatch gate's reading of a delta record is in
# .gaia/tests/hooks/audit-loop-verify-gate.bats.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/lib/verify-harness-delta.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/lib/helpers/verify-harness-fixture.sh"
  vhf_init || return 1
  PATH="$VHF_SHIM:$PATH"
  cd "$VHF_ROOT" || return 1
  CHAIN_DIRECTORY="${VHF_RECORD%.json}.chain"
}

run_runner() {
  run bash "$VHF_ROOT/.gaia/tests/verify-harness.sh" "$@"
}

has() {
  grep -qF -- "$1" <<<"$output" && return 0
  printf 'expected output to contain: %s\n--- output ---\n%s\n' "$1" "$output" >&2
  return 1
}

# change <path> <text> [message]: write a file and commit it.
change() {
  mkdir -p "$(dirname "$VHF_ROOT/$1")"
  printf '%s\n' "$2" >"$VHF_ROOT/$1"
  vhf_commit "${3:-change}"
}

# branch_pass: one passing branch run on the current HEAD; prints nothing.
branch_pass() {
  run_runner branch
  [ "$status" -eq 0 ] || { printf 'branch run failed:\n%s\n' "$output" >&2; return 1; }
  [ -f "$VHF_RECORD" ]
}

record_field() {
  jq -r ".$1" "$VHF_RECORD"
}

@test "delta mode after a branch pass runs the delta's suites and the marked set, and writes a record chained to the pass" {
  change src/x-input.txt 'x changed' 'an earlier change the branch pass covered'
  branch_pass
  local passed_head
  passed_head="$(vhf_git rev-parse HEAD)"
  : >"$VERIFY_FIXTURE_LOG"
  change src/s1-input.txt 's1 changed' 'a commit after the pass'
  run_runner delta
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
  has "EXTENDS  the pass recorded for"
  grep -qF FALLBACK <<<"$output" && { printf 'unexpected fallback:\n%s\n' "$output" >&2; return 1; }
  # The delta's own suite ran; the suite only the earlier commit selects did not.
  [ -n "$(vhf_suite_runs suites/s1.bats "$VHF_ROOT")" ]
  [ -z "$(vhf_suite_runs suites/x.bats "$VHF_ROOT")" ]
  # Every whole-tree-marked test still ran, as in a change-scoped CI leg.
  [ -n "$(vhf_suite_runs suites/whole.bats "$VHF_ROOT")" ]
  # The cheap whole-tree steps run too: line-limit, the release-scrub leak
  # check and the distribution checks, each at the checkout root.
  [ "$(vhf_log_entries line-limit)" = "$VHF_ROOT" ]
  [ "$(vhf_log_entries build-staging)" = "$VHF_ROOT" ]
  [ "$(vhf_log_entries 01-files-present)" = "$VHF_ROOT" ]
  [ "$(vhf_log_entries 02-marker-strip)" = "$VHF_ROOT" ]
  [ "$(record_field mode)" = delta ]
  [ "$(record_field extends)" = "$passed_head" ]
  [ "$(record_field head)" = "$(vhf_git rev-parse HEAD)" ]
  [ "$(record_field merge_base)" = "$(vhf_git merge-base HEAD refs/remotes/origin/main)" ]
  [ "$(jq -r .head "$CHAIN_DIRECTORY/$passed_head.json")" = "$passed_head" ]
  [ "$(jq -r .mode "$CHAIN_DIRECTORY/$passed_head.json")" = branch ]
}

# bats test_tags=protected
@test "delta mode leaves out a marked suite whose declared read scope misses the delta, and runs it when the delta meets it" {
  vhf_write_suite suites/scoped.bats yes one
  awk -v scope_line="$(printf '# %s content/' 'whole-tree-reads:')" 'NR == 2 { print scope_line } { print }' \
    "$VHF_ROOT/suites/scoped.bats" >"$VHF_ROOT/suites/scoped.bats.edit"
  mv "$VHF_ROOT/suites/scoped.bats.edit" "$VHF_ROOT/suites/scoped.bats"
  vhf_commit 'a marked suite that declares its read scope'
  branch_pass
  : >"$VERIFY_FIXTURE_LOG"
  change notes/outside.md 'outside the scope'
  run_runner delta
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
  has 'NOTE  bats whole-tree: 1 marked suite(s) not run: each declared read scope misses the delta'
  jq -e '.skipped | any(. == "bats whole-tree (read scope): not run, each declared read scope misses the delta: suites/scoped.bats")' \
    "$VHF_RECORD" >/dev/null || { jq . "$VHF_RECORD" >&2; return 1; }
  [ -z "$(vhf_suite_runs suites/scoped.bats "$VHF_ROOT")" ]
  [ -n "$(vhf_suite_runs suites/whole.bats "$VHF_ROOT")" ]
  : >"$VERIFY_FIXTURE_LOG"
  change content/inside.txt 'inside the scope'
  run_runner delta
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
  [ -n "$(vhf_suite_runs suites/scoped.bats "$VHF_ROOT")" ]
  grep -qF 'NOTE  bats whole-tree' <<<"$output" && { printf 'unexpected skip:\n%s\n' "$output" >&2; return 1; }
  true
}

@test "a delta over a pass that never ran the whole-tree step runs a scoped suite its own paths miss" {
  vhf_write_suite suites/scoped.bats yes one
  awk -v scope_line="$(printf '# %s content/' 'whole-tree-reads:')" 'NR == 2 { print scope_line } { print }' \
    "$VHF_ROOT/suites/scoped.bats" >"$VHF_ROOT/suites/scoped.bats.edit"
  mv "$VHF_ROOT/suites/scoped.bats.edit" "$VHF_ROOT/suites/scoped.bats"
  vhf_commit 'a marked suite that declares its read scope'
  branch_pass
  # The in-scope change is recorded by a delta that had no bats to run.
  change content/inside.txt 'inside the scope'
  run env PATH="$(vhf_path_without bats)" bash "$VHF_ROOT/.gaia/tests/verify-harness.sh" delta
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
  jq -e '.skipped | any(. == "bats whole-tree: bats not found")' "$VHF_RECORD" >/dev/null \
    || { jq . "$VHF_RECORD" >&2; return 1; }
  : >"$VERIFY_FIXTURE_LOG"
  change notes/outside.md 'outside the scope'
  run_runner delta
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
  has 'NOTE  bats whole-tree: a pass this delta extends did not run the whole-tree step, so every marked suite runs'
  [ -n "$(vhf_suite_runs suites/scoped.bats "$VHF_ROOT")" ]
}

@test "a failing delta writes no record and keeps the pass it would have extended" {
  branch_pass
  local passed_head
  passed_head="$(vhf_git rev-parse HEAD)"
  printf 'broken\n' >"$VHF_ROOT/control/s1-input"
  change src/s1-input.txt 's1 changed' 'a commit that turns a suite red'
  run_runner delta
  [ "$status" -eq 1 ]
  has 'No pass record written'
  [ "$(record_field head)" = "$passed_head" ]
  [ ! -e "$CHAIN_DIRECTORY/$passed_head.json" ]
}

@test "a failing delta that fell back keeps the pass, so the fix's re-check extends it" {
  branch_pass
  local passed_head
  passed_head="$(vhf_git rev-parse HEAD)"
  # Y: a harness path forces the fallback, and a red suite fails it.
  printf 'broken\n' >"$VHF_ROOT/control/s1-input"
  change tools/transient-lib.sh '# a shared library'
  change src/s1-input.txt 's1 changed' 'a commit that turns a suite red'
  run_runner delta
  [ "$status" -eq 1 ] || { printf '%s\n' "$output" >&2; return 1; }
  has 'FALLBACK  the delta touches harness scope'
  [ "$(record_field head)" = "$passed_head" ]
  # Z: the fix drops the harness path and turns the suite green.
  rm -f "$VHF_ROOT/control/s1-input"
  vhf_git rm -q tools/transient-lib.sh
  vhf_commit 'the fix'
  run_runner delta
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
  has "EXTENDS  the pass recorded for $(vhf_git rev-parse --short "$passed_head")"
  grep -qF FALLBACK <<<"$output" && { printf 'unexpected fallback:\n%s\n' "$output" >&2; return 1; }
  [ "$(record_field extends)" = "$passed_head" ]
}

@test "each condition the earlier pass cannot speak for falls back to branch mode" {
  local row passed_head
  for row in no-record schema-one bookkeeping-pass rebased main-merged harness-library runner-itself refused-record dependency-scope bats-runner classifier-failure; do
    echo "case: $row"
    rm -rf "$VHF_RECORD" "$CHAIN_DIRECTORY"
    case "$row" in
      no-record)
        change "notes/$row.md" "$row"
        run_runner delta
        has 'FALLBACK  the branch has no pass record: running branch mode'
        ;;
      schema-one)
        branch_pass
        jq -c '{schema: 1, branch, head, written_at, skipped, preexisting}' "$VHF_RECORD" >"$VHF_RECORD.edit"
        mv "$VHF_RECORD.edit" "$VHF_RECORD"
        change "notes/$row.md" "$row"
        run_runner delta
        has 'FALLBACK  the pass record carries no merge base'
        ;;
      bookkeeping-pass)
        branch_pass
        jq -c '.skipped += ["shell-lint: release bookkeeping only"]' "$VHF_RECORD" >"$VHF_RECORD.edit"
        mv "$VHF_RECORD.edit" "$VHF_RECORD"
        change "notes/$row.md" "$row"
        run_runner delta
        has 'FALLBACK  the recorded pass ran only the release consistency check'
        ;;
      rebased)
        change "notes/$row-a.md" a
        branch_pass
        vhf_git reset -q --hard HEAD~1
        change "notes/$row-b.md" b
        run_runner delta
        has 'is not an ancestor of HEAD'
        ;;
      main-merged)
        branch_pass
        vhf_main_change "main/$row.md" "main moved"
        vhf_git merge -q --no-edit refs/remotes/origin/main
        run_runner delta
        has 'FALLBACK  the merge base moved since the pass'
        ;;
      harness-library)
        branch_pass
        change "tools/$row-lib.sh" '# a shared library'
        run_runner delta
        has 'FALLBACK  the delta touches harness scope, tools/harness-library-lib.sh'
        ;;
      runner-itself)
        branch_pass
        printf '# an edit\n' >>"$VHF_ROOT/.gaia/tests/verify-harness.sh"
        vhf_commit "edit the runner"
        run_runner delta
        has 'FALLBACK  the delta touches .gaia/tests/verify-harness.sh'
        ;;
      refused-record)
        branch_pass
        change "notes/$row-a.md" a
        run_runner delta
        [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
        [ "$(record_field mode)" = delta ]
        # A delta record whose chain link is gone is refused, not extended.
        rm -rf "$CHAIN_DIRECTORY"
        change "notes/$row-b.md" b
        run_runner delta
        has 'FALLBACK  the pass record is refused'
        ;;
      dependency-scope)
        branch_pass
        change package.json '{}'
        run_runner delta
        has 'FALLBACK  the delta touches dependency scope, package.json'
        ;;
      bats-runner)
        branch_pass
        change .gaia/scripts/bats5.sh '# an edit'
        run_runner delta
        has 'FALLBACK  the delta touches'
        ;;
      classifier-failure)
        branch_pass
        printf '#!/usr/bin/env bash\nexit 3\n' >"$VHF_ROOT/.gaia/tests/bats-change-scope.sh"
        vhf_commit "a classifier that cannot read the delta"
        run_runner delta
        has 'FALLBACK  the CI change classifier could not read the delta'
        ;;
    esac
    [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
    # The fallback is a real branch run: its record is a branch record.
    [ "$(record_field mode)" = branch ]
    [ "$(record_field head)" = "$(vhf_git rev-parse HEAD)" ]
    [ ! -e "$CHAIN_DIRECTORY" ]
  done
}

@test "a delta on a HEAD that already has a pass record runs nothing" {
  branch_pass
  : >"$VERIFY_FIXTURE_LOG"
  run_runner delta
  [ "$status" -eq 0 ]
  has 'VERIFIED  feat/verify already has a pass record for HEAD'
  [ ! -s "$VERIFY_FIXTURE_LOG" ]
}

@test "a delta extends an earlier delta, and the chain keeps every link" {
  branch_pass
  local first_head second_head
  first_head="$(vhf_git rev-parse HEAD)"
  change notes/one.md one
  run_runner delta
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
  second_head="$(vhf_git rev-parse HEAD)"
  change notes/two.md two
  run_runner delta
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
  [ "$(record_field extends)" = "$second_head" ]
  [ "$(jq -r .extends "$CHAIN_DIRECTORY/$second_head.json")" = "$first_head" ]
  [ "$(jq -r .mode "$CHAIN_DIRECTORY/$first_head.json")" = branch ]
  # A branch run starts the chain over.
  run_runner branch
  [ "$status" -eq 0 ]
  [ ! -e "$CHAIN_DIRECTORY" ]
}

@test "a delta whose extended record is replaced mid-run writes no record and leaves the replacement" {
  # No Homebrew bash ahead on PATH, so the bats on PATH below is the one run.
  vhf_empty_candidates
  vhf_commit 'bats5.sh without the Homebrew candidates'
  branch_pass
  local passed_head replacement_head=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
  passed_head="$(vhf_git rev-parse HEAD)"
  change src/s1-input.txt 's1 changed' 'a commit after the pass'
  # Stands in for a branch run on another head landing while the delta's bats
  # steps run: after the runner chose what the delta extends, before it writes.
  local replacing_shim="$BATS_TEST_TMPDIR/replacing-shim"
  mkdir -p "$replacing_shim"
  cat >"$replacing_shim/bats" <<EOF
#!/usr/bin/env bash
jq '.head = "$replacement_head"' "$VHF_RECORD" >"$VHF_RECORD.replacement" && mv -f "$VHF_RECORD.replacement" "$VHF_RECORD"
exec "$VHF_SHIM/bats" "\$@"
EOF
  chmod +x "$replacing_shim/bats"
  PATH="$replacing_shim:$PATH" run_runner delta
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
  has 'EXTENDS  the pass recorded for'
  has 'WARN  no pass record written: the record this delta extends changed'
  [ "$(record_field head)" = "$replacement_head" ]
  [ "$(record_field mode)" = branch ]
  [ ! -e "$CHAIN_DIRECTORY/$passed_head.json" ]
}
