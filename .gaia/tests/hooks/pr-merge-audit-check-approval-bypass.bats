#!/usr/bin/env bats

# Tests for the order of the merge gate's approval step and a bypass's own
# writes: a pull request that takes no audit gets its GAIA-Audit status, and its
# draft is marked ready, only by a merge command that goes ahead or is asked about.
# Also for --admin on a pull request in another repository, which never reaches
# that step. Every case starts the whole gate.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/pr-merge-audit-check-approval-bypass.bats < /dev/null
# Assertion style: .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

APPROVAL_ON='{"project_mode":"solo","merge_approval":true}'

setup() {
  . "$BATS_TEST_DIRNAME/helpers/merge-gate-cases.sh"
  . "$BATS_TEST_DIRNAME/helpers/bypass-post-assertions.sh"
  . "$BATS_TEST_DIRNAME/helpers/merge-approval-step.sh"
}

# bats test_tags=protected
@test "a bypass refused for the missing head, or asked only to cancel a queued merge, posts no status and leaves the draft a draft (case table)" {
  local way arguments expected saved="$BATS_TEST_TMPDIR/saved"
  merge_gate_cases_setup
  set_project "$APPROVAL_ON"
  mkdir "$saved"
  cp -Rp "$REPO" "$saved/repo"
  while IFS='|' read -r way arguments expected; do
    echo "case: $way, $arguments -> $expected"
    rm -rf "$REPO" && cp -Rp "$saved/repo" "$REPO"
    : > "$MGF_GH_LOG"
    case "$way" in
      exempt)
        mgf_commit apps/web/app/x.ts '// a comment'
        mgf_record 12 false 'docs: comment' apps/web/app/x.ts
        plant_exempt_bundle "$REPO" exempt
        ;;
      out-of-scope)
        mgf_commit wiki/page.md doc
        mgf_record 12 false 'docs: page' wiki/page.md
        ;;
      manifests) manifest_only_pr ;;
    esac
    run_gate "$arguments"
    assert_decision "$expected" || return 1
    [ "$(mgf_post_count)" -eq 0 ] || { echo 'it posted a status'; return 1; }
    grep -qF 'pr ready' "$MGF_GH_LOG" && { echo 'it marked the draft ready'; return 1; }
  done <<'CASES'
exempt|12 --squash|deny
out-of-scope|12 --squash|deny
exempt|12 --disable-auto|allow
out-of-scope|12 --disable-auto|allow
manifests|12 --disable-auto|allow
CASES
  # A merge the last of them allows does post.
  run_gate '12 --squash'
  [ "$(mgf_post_count)" -eq 1 ]
}

# bats test_tags=protected
@test "--admin on a pull request in another repository is refused while the switch is live, and a headless session is asked (case table)" {
  local who expected arguments
  merge_gate_cases_setup
  unset CLAUDE_CODE_ENTRYPOINT
  mkdir -p "$REPO/.gaia/local/protected"
  git init --quiet "$BATS_TEST_TMPDIR/other"
  git -C "$BATS_TEST_TMPDIR/other" remote add origin https://github.com/someone/elsewhere.git
  while IFS='|' read -r who expected arguments; do
    echo "case: $who, $arguments -> $expected"
    rm -f "$REPO/.gaia/local/protected/autonomy.json"
    unset CLAUDE_CODE_ENTRYPOINT
    case "$who" in
      switch) echo '{"enabled":true,"expires_at":"2999-01-01T00:00:00Z","may_merge":true}' > "$REPO/.gaia/local/protected/autonomy.json" ;;
      headless) export CLAUDE_CODE_ENTRYPOINT=sdk-cli ;;
    esac
    mgf_run_merge "${arguments//OTHER/$BATS_TEST_TMPDIR/other}"
    assert_decision "$expected" || return 1
  done <<'CASES'
switch|deny|gh pr merge 7 -R someone/elsewhere --squash --admin
switch|deny|cd OTHER && gh pr merge 7 --squash --admin
switch|allow|gh pr merge 7 -R someone/elsewhere --squash
switch|allow|cd OTHER && gh pr merge 7 --squash
headless|ask|gh pr merge 7 -R someone/elsewhere --squash --admin
headless|ask|cd OTHER && gh pr merge 7 --squash --admin
headless|allow|gh pr merge 7 -R someone/elsewhere --squash
person|allow|gh pr merge 7 -R someone/elsewhere --squash --admin
CASES

  # The question never stands in for the audit.
  export CLAUDE_CODE_ENTRYPOINT=sdk-cli
  in_scope_pr
  mgf_run_merge "gh pr merge 12 --squash --admin --match-head-commit $(git -C "$REPO" rev-parse HEAD)"
  assert_decision deny
}
