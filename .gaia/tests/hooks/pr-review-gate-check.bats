#!/usr/bin/env bats
#
# `.gaia/scripts/pr-review-gate.sh check`, the review gate `gaia wiki chain
# finish` and the review procedure call: it passes and refuses where the merge
# gate's bypass would, reading the audit driver's record for the PR's head.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/pr-review-gate-check.bats < /dev/null
# Assertion style: .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  . "$BATS_TEST_DIRNAME/helpers/run-hook.sh"
  . "$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)/.gaia/tests/helpers/audit-path-classes.sh"
  . "$BATS_TEST_DIRNAME/helpers/merge-gate-fixture.sh"
  . "$BATS_TEST_DIRNAME/helpers/package-fixture.sh"
  . "$BATS_TEST_DIRNAME/helpers/pr-review-fixture.sh"
  mgf_init
  write_builtin_descriptor "$REPO"
}

# run_review_check: the review procedure's confirm call on pull request 12.
run_review_check() {
  run bash "$MGF_REPO_ROOT/.gaia/scripts/pr-review-gate.sh" check --root "$REPO" --pr 12 --out-of-scope
}

# run_review_check_without_record_check: the same call from a copy of the
# install that lacks the merge hook's record check.
run_review_check_without_record_check() {
  local install_directory="$BATS_TEST_TMPDIR/install"

  mkdir -p "$install_directory/.claude" "$install_directory/.gaia"
  cp -R "$MGF_REPO_ROOT/.claude/hooks" "$install_directory/.claude/hooks"
  cp -R "$MGF_REPO_ROOT/.gaia/scripts" "$install_directory/.gaia/scripts"
  rm "$install_directory/.claude/hooks/pr-merge-audit-check-binding.sh"

  run bash "$install_directory/.gaia/scripts/pr-review-gate.sh" check --root "$REPO" --pr 12 --out-of-scope
}

# assert_review_check_refused <case> <label>: the check exits 1 for the commit
# after the review.
assert_review_check_refused() {
  [ "$status" -eq 1 ] || { echo "$1: expected a refusal, got $status: $output"; return 1; }
  grep -qF -- "commits after the review on PR #12: $2" <<<"$output" || { echo "$1: wrong reason: $output"; return 1; }
}

# bats test_tags=protected
@test "the review gate check refuses a commit after the review, names the audit, and passes only on the driver's own clean record for the head" {
  local label reviewed_head head record_file orphan_commit

  out_of_scope_pull_request
  reviewed_head="$(git -C "$REPO" rev-parse HEAD)"
  plant_review ran '[]'
  label="$(commit_after_review "wiki/page.md" "doc, folded" "docs: page")"
  head="$(git -C "$REPO" rev-parse HEAD)"

  run_review_check
  [ "$status" -eq 1 ] || { echo "no record: expected a refusal, got $status: $output"; return 1; }
  grep -qF -- "commits after the review on PR #12: ${label}" <<<"$output" || { echo "no record: wrong reason: $output"; return 1; }
  grep -qF -- 'gaia audit run --pr 12' <<<"$output" || { echo "no record: refusal names no audit: $output"; return 1; }

  mgf_audit_record 12 clean "$reviewed_head" >/dev/null
  run_review_check
  assert_review_check_refused "clean record for the earlier head only" "$label" || return 1

  record_file="$(mgf_audit_record 12 clean)"
  cp "$record_file" "$record_file.good"

  jq -c '.driver = "/elsewhere/.gaia/cli/gaia"' "$record_file.good" > "$record_file"
  run_review_check
  [ "$status" -eq 1 ] || { echo "another driver: expected a refusal, got $status: $output"; return 1; }
  assert_review_check_refused "driver /elsewhere/.gaia/cli/gaia" "$label" || return 1

  jq -c '.pr = 13' "$record_file.good" > "$record_file"
  run_review_check
  [ "$status" -eq 1 ] || { echo "another pull request: expected a refusal, got $status: $output"; return 1; }
  assert_review_check_refused "pull request 13" "$label" || return 1

  jq -c --arg head "$reviewed_head" '.head = $head' "$record_file.good" > "$record_file"
  run_review_check
  assert_review_check_refused "record naming the earlier head" "$label" || return 1

  jq -c '.verdict = "parked"' "$record_file.good" > "$record_file"
  run_review_check
  [ "$status" -eq 1 ] || { echo "parked verdict: expected a refusal, got $status: $output"; return 1; }
  assert_review_check_refused "verdict parked" "$label" || return 1

  jq -c --arg base "$head" '.base = $base' "$record_file.good" > "$record_file"
  run_review_check
  assert_review_check_refused "merge base not on main" "$label" || return 1

  # The pull request is retargeted after the audit, to a branch that shares no
  # history with the recorded merge base.
  cp "$record_file.good" "$record_file"
  orphan_commit="$(git -C "$REPO" commit-tree "HEAD^{tree}" -m orphan)"
  git -C "$REPO" update-ref refs/remotes/origin/retargeted "$orphan_commit"
  cp "$MGF_STUB_DIRECTORY/record.json" "$MGF_STUB_DIRECTORY/record.good"
  jq -c '.baseRefName = "retargeted"' "$MGF_STUB_DIRECTORY/record.good" > "$MGF_STUB_DIRECTORY/record.json"
  run_review_check
  assert_review_check_refused "retargeted base branch" "$label" || return 1
  cp "$MGF_STUB_DIRECTORY/record.good" "$MGF_STUB_DIRECTORY/record.json"

  run_review_check
  [ "$status" -eq 0 ] && [ -z "$output" ] || { echo "clean record: expected a pass, got $status: $output"; return 1; }

  # The merge hook's check of the head's path classes applies here too.
  commit_after_review .gaia/audit/path-classes.json '{"schema": 1, "specalist": []}' "chore: classes" >/dev/null
  mgf_audit_record 12 clean >/dev/null
  run_review_check
  [ "$status" -eq 1 ] || { echo "unreadable path classes: expected a refusal, got $status: $output"; return 1; }
}

# bats test_tags=protected
@test "the review gate check refuses a complete review while the driver's record for the head fails the merge hook's record check" {
  local record_file case_name earlier_head expected_line

  out_of_scope_pull_request
  plant_review ran '[]'

  run_review_check
  [ "$status" -eq 0 ] || { echo "complete review, no record: expected a pass, got $status: $output"; return 1; }

  record_file="$(mgf_audit_record 12 clean)"
  cp "$record_file" "$record_file.good"

  earlier_head="$(git -C "$REPO" rev-parse refs/remotes/origin/main)"
  for case_name in parked interrupted truncated empty not-an-object no-verdict \
    clean-another-pull-request clean-another-head clean-another-base clean-another-driver clean-loop-route; do
    case "$case_name" in
      parked | interrupted) mgf_audit_record 12 "$case_name" >/dev/null ;;
      truncated) printf '{"verdict":"clean"' > "$record_file" ;;
      empty) : > "$record_file" ;;
      not-an-object) printf '["clean"]\n' > "$record_file" ;;
      no-verdict) jq -c 'del(.verdict)' "$record_file.good" > "$record_file" ;;
      clean-another-pull-request) jq -c '.pr = 13' "$record_file.good" > "$record_file" ;;
      clean-another-head) jq -c --arg head "$earlier_head" '.head = $head' "$record_file.good" > "$record_file" ;;
      # The branch's own commit is not on the base branch.
      clean-another-base) jq -c '.base = .head' "$record_file.good" > "$record_file" ;;
      clean-another-driver) jq -c '.driver = "/elsewhere/.gaia/cli/gaia"' "$record_file.good" > "$record_file" ;;
      clean-loop-route) jq -c '.route = "loop"' "$record_file.good" > "$record_file" ;;
    esac
    run_review_check
    [ "$status" -eq 1 ] || { echo "$case_name: expected a refusal, got $status: $output"; return 1; }
    case "$case_name" in
      clean-*) expected_line="does not pass the merge hook's record check" ;;
      parked | interrupted) expected_line="ended $case_name" ;;
      *) expected_line="ended with a record that does not parse" ;;
    esac
    grep -qF -- "$expected_line" <<<"$output" || { echo "$case_name: wrong reason: $output"; return 1; }
    # The hook's own reason is relayed, with the command that may clear it.
    if [ "$case_name" = clean-another-base ]; then
      grep -qF -- 'git fetch origin main' <<<"$output" || { echo "$case_name: no next step: $output"; return 1; }
    fi
  done

  cp "$record_file.good" "$record_file"
  run_review_check
  [ "$status" -eq 0 ] || { echo "clean record: expected a pass, got $status: $output"; return 1; }
}

@test "the review gate check exits 2, not a refusal, when the merge hook's record check cannot be loaded" {
  out_of_scope_pull_request
  plant_review ran '[]'
  mgf_audit_record 12 clean >/dev/null

  run_review_check_without_record_check
  [ "$status" -eq 2 ] || { echo "expected exit 2, got $status: $output"; return 1; }
  grep -qF -- 'cannot load .claude/hooks/pr-merge-audit-check-binding.sh' <<<"$output" || { echo "wrong message: $output"; return 1; }
}

@test "an unloadable record check leaves a refusal that needs no record check as it is" {
  local label

  out_of_scope_pull_request
  plant_review ran '[]'
  label="$(commit_after_review "wiki/page.md" "doc, folded" "docs: page")"

  run_review_check_without_record_check
  [ "$status" -eq 1 ] || { echo "expected a refusal, got $status: $output"; return 1; }
  grep -qF -- "commits after the review on PR #12: ${label}" <<<"$output" || { echo "wrong reason: $output"; return 1; }
  grep -qF -- 'gaia audit run --pr 12' <<<"$output" || { echo "refusal names no audit: $output"; return 1; }
}

@test "the review gate check still prints a PR review line when the verdict dies without a reason" {
  local fault_directory="$BATS_TEST_TMPDIR/jq-fault"

  out_of_scope_pull_request
  plant_review ran '[]'

  # This jq kills its parent, the verdict's own subshell, on the verdict's
  # pull-request match, so the verdict fails having printed nothing.
  mkdir -p "$fault_directory"
  cat >"$fault_directory/jq" <<EOF
#!/bin/sh
case "\$*" in *'.pr == \$pr'*) kill -KILL "\$PPID" ;; esac
exec "$(command -v jq)" "\$@"
EOF
  chmod +x "$fault_directory/jq"

  PATH="$fault_directory:$PATH" run_review_check
  [ "$status" -eq 1 ] || { echo "expected a refusal, got $status: $output"; return 1; }
  grep -q '^PR review: ' <<<"$output" || { echo "refusal prints no line: $output"; return 1; }
}

@test "publish makes its work folder under TMPDIR, so a killed run leaves it in the audit's temp root" {
  local log="$BATS_TEST_TMPDIR/mktemp.log"
  # shellcheck source=.gaia/tests/helpers/mktemp-log.sh
  . "$MGF_REPO_ROOT/.gaia/tests/helpers/mktemp-log.sh"
  out_of_scope_pull_request
  plant_review ran '[]'
  printf 'Body\n' >"$BATS_TEST_TMPDIR/body.md"
  export TMPDIR="$BATS_TEST_TMPDIR/root"
  mkdir -p "$TMPDIR"
  install_mktemp_log "$BATS_TEST_TMPDIR/mktemp-bin" "$log"

  PATH="$BATS_TEST_TMPDIR/mktemp-bin:$PATH" run bash "$MGF_REPO_ROOT/.gaia/scripts/pr-review-gate.sh" publish --root "$REPO" --pr 12 \
    --body-in "$BATS_TEST_TMPDIR/body.md" --body-out "$BATS_TEST_TMPDIR/body.out"
  [ "$status" -eq 0 ] || { echo "publish: $status: $output"; return 1; }
  assert_mktemp_under_tmpdir "$log"
  grep -qF -- "$TMPDIR/pr-review-gate." "$log" || { cat "$log"; return 1; }
}
