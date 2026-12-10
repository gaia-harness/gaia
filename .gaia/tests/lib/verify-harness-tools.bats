#!/usr/bin/env bats
#
# Tests for .gaia/tests/verify-harness.sh's missing-tool probes: a missing tool
# or a non-executable binary skips only the steps that need it, with a WARN,
# and a skipped step never prints PASS. Fixtures come from
# .gaia/tests/lib/helpers/verify-harness-fixture.sh; vhf_path_without builds a
# PATH that lacks the named tools.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/lib/verify-harness-tools.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/lib/helpers/verify-harness-fixture.sh"
}

# A harness commit, so branch mode has a change to verify.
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
  every_label_is PASS shell-lint 'release-scrub leak check' 01-files-present 02-marker-strip
  # The partial run shows in the summary, not only in the WARN at the top.
  every_label_is SKIP 'shell-lint shellcheck and bash-3.2 parse passes'
}

# One fixture for every case. The branch-mode jq case runs first, while the
# tree is clean; each chmod case restores the mode after its run, since the
# executable bit is tracked and a later case would otherwise see it as a change.
# bats test_tags=protected
@test "a missing tool or non-executable binary skips only its own steps and warns" {
  fixture
  harness_commit

  begin_case "a missing jq skips 01 and the run record, loudly"
  farm="$(vhf_path_without jq)"
  run env PATH="$farm" bash "$VHF_ROOT/.gaia/tests/verify-harness.sh" branch
  [ "$status" -eq 0 ]
  has 'WARN  jq not found: install with brew install jq'
  every_label_is SKIP 01-files-present
  every_label_is PASS shell-lint 'release-scrub leak check' 02-marker-strip
  has 'WARN  run record not written: jq not found'

  begin_case "a missing rsync skips the three distribution checks and says so"
  farm="$(vhf_path_without rsync)"
  run env PATH="$farm" bash "$VHF_ROOT/.gaia/tests/verify-harness.sh" round
  [ "$status" -eq 0 ]
  has 'WARN  rsync not found: install with brew install rsync; CI remains the only check for release-scrub leak check, 01-files-present, 02-marker-strip'
  every_label_is SKIP 'release-scrub leak check' 01-files-present 02-marker-strip
  every_label_is PASS shell-lint
  [ -z "$(vhf_log_entries build-staging)" ]

  begin_case "a missing node skips only the line-limit step and says so"
  farm="$(vhf_path_without node)"
  run env PATH="$farm" bash "$VHF_ROOT/.gaia/tests/verify-harness.sh" round
  [ "$status" -eq 0 ]
  has 'WARN  node not found: install with brew install node; CI remains the only check for line-limit'
  every_label_is SKIP line-limit
  every_label_is PASS shell-lint 'release-scrub leak check' 01-files-present 02-marker-strip
  [ -z "$(vhf_log_entries line-limit)" ]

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
}
