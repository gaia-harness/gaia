#!/usr/bin/env bats

# Tests for the order of the merge gate's approval step and a bypass's own
# writes: a pull request that takes no audit gets its GAIA-Audit status, and its
# draft is marked ready, only by a merge command that goes ahead or is asked about.
# Every case starts the whole gate.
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
