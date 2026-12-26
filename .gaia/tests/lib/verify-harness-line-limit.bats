#!/usr/bin/env bats
#
# Tests for the line-limit step of .gaia/tests/verify-harness.sh in an audit's
# round, which names the pull request's base and the head the audit started on,
# for a re-run on a named base, and for a lint that cannot run. Fixtures come
# from .gaia/tests/lib/helpers/verify-harness-fixture.sh.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/lib/verify-harness-line-limit.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/lib/helpers/verify-harness-fixture.sh"
}

# run_audit_round <base> <audited head>: round mode as the audit's fix gate runs it.
run_audit_round() {
  GAIA_VERIFY_LINE_LIMIT_PULL_REQUEST_BASE="$1" GAIA_VERIFY_LINE_LIMIT_BASE="$2" \
    GAIA_VERIFY_LINE_LIMIT_AUDITED_HEAD="$2" run_runner round
}

# bats test_tags=protected
@test "a line-limit lint that stops before it prints any findings fails the check" {
  fixture
  printf '#!/usr/bin/env bash\necho could_not_run >&2\nexit 3\n' >.gaia/cli/gaia
  run_runner round
  [ "$status" -eq 1 ]
  has_line '^FAIL  line-limit \([0-9]+s\)$'
  has '  could_not_run'
}

# bats test_tags=protected
@test "a failure that reproduces on a named base is not blamed on main" {
  fixture
  vhf_control line-limit ".claude/hooks/grown-hook.sh"
  vhf_commit "a breach the named base holds too"
  GAIA_VERIFY_LINE_LIMIT_BASE="$(vhf_git rev-parse HEAD)" run_runner round
  [ "$status" -eq 0 ]
  has_line '^PRE-EXISTING  line-limit: also fails on named base [0-9a-f]+ \([0-9]+s\)$'
}

# The audit's fix gate: growth is measured from the pull request's base, as CI
# does, and only the files the author had already pushed over are excused.
# bats test_tags=protected
@test "round mode fails a fix that pushes a file over the line limit and excuses the author's own breach" {
  fixture --no-branch
  real_fitness_cli
  seq 1 260 >.gaia/scripts/grown.ts
  seq 1 260 >.gaia/scripts/doubled.ts
  vhf_commit "two short files on main"
  vhf_branch
  merge_base="$(vhf_git rev-parse HEAD)"
  seq 1 399 >.gaia/scripts/grown.ts
  seq 1 520 >.gaia/scripts/doubled.ts
  seq 1 398 >.gaia/scripts/added.ts
  vhf_commit "the pull request grows both and adds a third"
  audited_head="$(vhf_git rev-parse HEAD)"

  begin_case "a fix that leaves every file on its side of the limit passes"
  seq 1 400 >.gaia/scripts/grown.ts
  seq 1 525 >.gaia/scripts/doubled.ts
  run_audit_round "$merge_base" "$audited_head"
  [ "$status" -eq 0 ]
  has_line '^PRE-EXISTING  line-limit: also fails on audited head [0-9a-f]+ \([0-9]+s\)$'
  [ "$(block_after 'PRE-EXISTING  line-limit' | sed -n 1p)" = "  .gaia/scripts/doubled.ts" ]

  begin_case "a fix that takes a grown file and a new one past the limit fails on those two alone"
  seq 1 404 >.gaia/scripts/grown.ts
  seq 1 401 >.gaia/scripts/added.ts
  run_audit_round "$merge_base" "$audited_head"
  [ "$status" -eq 1 ]
  [ "$(block_after 'FAIL  line-limit' | sed -n 1,2p)" = "$(printf '  .gaia/scripts/added.ts\n  .gaia/scripts/grown.ts')" ]

  begin_case "a file that only warned at the audited head is not excused once the fix makes it fail"
  vhf_git checkout -q -- .gaia/scripts
  vhf_git rm -q .gaia/scripts/doubled.ts
  seq 1 400 >.gaia/scripts/grown.ts
  vhf_commit "a base with a file at the limit"
  warned_base="$(vhf_git rev-parse HEAD)"
  seq 1 450 >.gaia/scripts/grown.ts
  # A real error beside the warning: a passing audited head is never read.
  seq 1 401 >.gaia/scripts/breach.ts
  vhf_commit "the author warns on one file and breaches with another"
  warned_head="$(vhf_git rev-parse HEAD)"
  seq 1 501 >.gaia/scripts/grown.ts
  run_audit_round "$warned_base" "$warned_head"
  [ "$status" -eq 1 ]
  [ "$(block_after 'PRE-EXISTING  line-limit' | sed -n 1p)" = "  .gaia/scripts/breach.ts" ]
  [ "$(block_after 'FAIL  line-limit' | sed -n 1p)" = "  .gaia/scripts/grown.ts" ]
}

# bats test_tags=protected
@test "round mode measures a script from the pull request's base, as CI does" {
  fixture --no-branch
  real_fitness_cli
  seq 1 260 >.gaia/scripts/grown.sh
  seq 1 260 >.gaia/scripts/doubled.sh
  vhf_commit "two short scripts on main"
  vhf_branch
  merge_base="$(vhf_git rev-parse HEAD)"
  seq 1 399 >.gaia/scripts/grown.sh
  seq 1 520 >.gaia/scripts/doubled.sh
  vhf_commit "the pull request grows both"
  audited_head="$(vhf_git rev-parse HEAD)"
  seq 1 404 >.gaia/scripts/grown.sh
  run_audit_round "$merge_base" "$audited_head"
  [ "$status" -eq 1 ]
  [ "$(block_after 'FAIL  line-limit' | sed -n 1p)" = "  .gaia/scripts/grown.sh" ]
  [ "$(block_after 'PRE-EXISTING  line-limit' | sed -n 1p)" = "  .gaia/scripts/doubled.sh" ]
}

# bats test_tags=protected
@test "a failing round lists its new failures by check as JSON, right before the verdict" {
  fixture
  vhf_control line-limit ".gaia/scripts/authored.sh"
  vhf_commit "a breach the author pushed"
  vhf_control line-limit "$(printf '.gaia/scripts/authored.sh\n.gaia/scripts/fixed.sh')"
  vhf_control shell-lint ".gaia/scripts/other.sh:3: a finding"
  GAIA_VERIFY_LINE_LIMIT_BASE="$(vhf_git rev-parse HEAD)" run_runner round
  [ "$status" -eq 1 ]
  [ "$(grep -A1 '^FAILURES  ' <<<"$output" | sed -n '2s/  .*//p')" = VERDICT ]
  [ "$(sed -n 's/^FAILURES  //p' <<<"$output" | jq -S -c .)" = \
    '{"line-limit":[".gaia/scripts/fixed.sh"],"shell-lint":[".gaia/scripts/other.sh"]}' ]
}
