#!/usr/bin/env bats
#
# The merge gate (.claude/hooks/pr-merge-audit-check.sh) denies a bypassed
# `gh pr merge` (out of audit scope, or a manifest-only chore(deps) bump) while
# the pull request's PR review record is missing, undecided, unfixed, not run
# or stale, and posts no bypass stamp for a pull request it denied. An audited
# pull request owes no review record here: the audit driver runs its own.
#
# Every case drives the real hook with the logging gh stub
# (helpers/merge-gate-fixture.sh); the record is written the way the record
# script lays it out, and the body section is rendered by the verdict library.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/pr-review-merge-deny.bats < /dev/null
# Assertion style: .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  . "$BATS_TEST_DIRNAME/helpers/run-hook.sh"
  . "$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)/.gaia/tests/helpers/audit-path-classes.sh"
  . "$BATS_TEST_DIRNAME/helpers/merge-gate-fixture.sh"
  . "$BATS_TEST_DIRNAME/helpers/package-fixture.sh"
  mgf_init
  write_builtin_descriptor "$REPO"
  row_fixture_used=0
}

# row_fixture <label>: a case-table row gets its own sandbox; the first row
# takes the one setup() built.
row_fixture() {
  unset GH_STUB_FAIL_BRANCHES GH_STUB_BASE_TIP
  if [ "$row_fixture_used" -eq 1 ]; then
    mkdir -p "$BATS_TEST_TMPDIR/row-$1"
    BATS_TEST_TMPDIR="$BATS_TEST_TMPDIR/row-$1" mgf_init || return 1
    write_builtin_descriptor "$REPO"
  fi
  row_fixture_used=1
}

# finding_json <disposition> <fix_state>: one complete reviewer finding;
# `none` for either argument reads as null.
finding_json() {
  jq -n -c --arg disposition "$1" --arg fix_state "$2" '{
    id: "pr-1", file: "wiki/page.md", line: 3, severity: "Major", security: false,
    summary: "a problem", failure_scenario: "it breaks", verified: true,
    disposition: (if $disposition == "none" then null else $disposition end),
    reason: null, issue: null, basis: null, fix_route: null,
    fix_state: (if $fix_state == "none" then null else $fix_state end),
    dropped_by: null, fix_commits: []}'
}

# plant_review <outcome> <findings-json-array> [<body-section-from-another-record>]:
# write the record for pull request 12 at the sandbox HEAD, and give the pull
# request a body carrying the section rendered from the record (or, when a
# third argument is given, from that other findings array).
plant_review() {
  local outcome="$1" findings="$2" section_findings="${3:-$2}" head record record_file section body
  head="$(git -C "$REPO" rev-parse HEAD)"
  record="$(jq -n -c --arg head "$head" --arg outcome "$outcome" --argjson findings "$findings" '{
    version: 1, pr: 12, reviewed_head: $head, spec: "present",
    spec_author_not_collaborator: false, changelog_present: true, attempts: [],
    outcome: $outcome,
    not_run_reason: (if $outcome == "not-run" then "reviewer silent twice" else null end),
    findings: $findings, findings_sha256: "", review_fix_commits: []}')"
  record="$(bash -c '. "$1"; jq -c --arg digest "$(pr_review_findings_digest "$2")" ".findings_sha256 = \$digest" <<<"$2"' _ "$MGF_LIBRARY_DIRECTORY/pr-review-verdict.sh" "$record")"
  record_file="$(bash -c '. "$1"; pr_review_record_path "$2" feature' _ "$MGF_LIBRARY_DIRECTORY/pr-review-verdict.sh" "$REPO")"
  mkdir -p "$(dirname "$record_file")"
  printf '%s\n' "$record" > "$record_file"
  section="$(bash -c '. "$1"; pr_review_render_section "$(jq -c --argjson findings "$3" ".findings = \$findings" <<<"$2")"' _ "$MGF_LIBRARY_DIRECTORY/pr-review-verdict.sh" "$record" "$section_findings")"
  body="Summary.

${section}"
  jq -c --arg body "$body" '.body = $body' "$MGF_STUB_DIRECTORY/record.json" > "$MGF_STUB_DIRECTORY/record.next"
  mv "$MGF_STUB_DIRECTORY/record.next" "$MGF_STUB_DIRECTORY/record.json"
}

# strip_review_section: the pull request body with no PR review section.
strip_review_section() {
  jq -c '.body = "Summary."' "$MGF_STUB_DIRECTORY/record.json" > "$MGF_STUB_DIRECTORY/record.next"
  mv "$MGF_STUB_DIRECTORY/record.next" "$MGF_STUB_DIRECTORY/record.json"
}

out_of_scope_pull_request() {
  mgf_commit "wiki/page.md" "doc"
  mgf_record 12 false "docs: page" "wiki/page.md"
}

chore_deps_pull_request() {
  cp "$MGF_REPO_ROOT/.gaia/scripts/chore-deps-skip.sh" "$REPO/.gaia/scripts/chore-deps-skip.sh"
  mkdir -p "$REPO/.claude/hooks/lib"
  cp "$MGF_REPO_ROOT/.claude/hooks/lib/gaia-packages.sh" "$REPO/.claude/hooks/lib/gaia-packages.sh"
  cp "$MGF_REPO_ROOT/.claude/hooks/lib/safe-read.sh" "$REPO/.claude/hooks/lib/safe-read.sh"
  mgf_commit "package.json" '{"name":"x","version":"1.0.1"}'
  mgf_record 12 false "chore(deps): bump x from 1.0.0 to 1.0.1" "package.json"
}

# assert_review_denied <text>: the merge is denied with <text> as the PR review
# reason, and no GAIA-Audit status was posted.
assert_review_denied() {
  assert_denied_by_json || return 1
  grep -qF -- "$1" <<<"$output" || { printf 'expected the reason [%s], got: %s\n' "$1" "$output" >&2; return 1; }
  [ "$(mgf_post_count)" -eq 0 ] || { printf 'a status was posted on a denied merge:\n%s\n' "$(mgf_post_lines)" >&2; return 1; }
}

# bats test_tags=protected
@test "a bypassed merge is denied while the review record is missing, undecided, unfixed, not run or stale" {
  local missing_text="BLOCKED: PR review: no review record for PR #12."
  local label

  # Row: an audited pull request with a clean record and no review record is
  # allowed; the bypass rows below are what owe the review here.
  row_fixture in-scope-audited || return 1
  mgf_commit "apps/web/app/x.ts" "export const x = 1"
  mgf_record 12 false "feat: x" "apps/web/app/x.ts"
  mgf_audit_record 12 clean >/dev/null
  strip_review_section
  mgf_run_merge "gh pr merge 12 --squash"
  [ "$status" -eq 0 ] && [ -z "$output" ] || { echo "row audited: not allowed: $output"; return 1; }

  # Row: an out-of-scope pull request with no review record is denied; with a
  # complete record and section it is allowed and stamped.
  row_fixture out-of-scope-missing || return 1
  out_of_scope_pull_request
  strip_review_section
  mgf_run_merge "gh pr merge 12 --squash"
  assert_review_denied "$missing_text" || { echo "row out-of-scope missing: wrong decision"; return 1; }
  plant_review ran '[]'
  mgf_run_merge "gh pr merge 12 --squash"
  [ "$status" -eq 0 ] && [ -z "$output" ] || { echo "row out-of-scope complete: not allowed: $output"; return 1; }
  [ "$(mgf_post_count)" -eq 1 ] || { echo "row out-of-scope complete: no stamp"; return 1; }

  # Row: an out-of-scope pull request with one undecided finding is denied and
  # posts no stamp.
  row_fixture out-of-scope-undecided || return 1
  out_of_scope_pull_request
  plant_review ran "[$(finding_json none none)]"
  mgf_run_merge "gh pr merge 12 --squash"
  assert_review_denied "BLOCKED: PR review: 1 finding has no disposition on PR #12." || { echo "row undecided: wrong decision"; return 1; }

  # Row: an out-of-scope pull request whose head already carries a GAIA-Audit
  # success and has no record is still denied for the missing record.
  row_fixture out-of-scope-status-no-record || return 1
  out_of_scope_pull_request
  strip_review_section
  mgf_status_success
  mgf_run_merge "gh pr merge 12 --squash"
  assert_review_denied "$missing_text" || { echo "row status without record: wrong decision"; return 1; }

  # Row: a fix finding not yet fixed is denied.
  row_fixture out-of-scope-unfixed || return 1
  out_of_scope_pull_request
  plant_review ran "[$(finding_json fix routed)]"
  mgf_run_merge "gh pr merge 12 --squash"
  assert_review_denied "BLOCKED: PR review: 1 fix finding not yet fixed on PR #12." || { echo "row unfixed: wrong decision"; return 1; }

  # Row: a record saying not run is denied for a human to decide.
  row_fixture out-of-scope-not-run || return 1
  out_of_scope_pull_request
  plant_review not-run '[]'
  mgf_run_merge "gh pr merge 12 --squash"
  assert_review_denied "BLOCKED: PR review: not run on PR #12 (reviewer silent twice); a human decides." || { echo "row not run: wrong decision"; return 1; }

  # Row: a body section that differs from the record's is stale.
  row_fixture out-of-scope-stale-section || return 1
  out_of_scope_pull_request
  plant_review ran "[$(finding_json dismiss none)]" '[]'
  mgf_run_merge "gh pr merge 12 --squash"
  assert_review_denied "BLOCKED: PR review: PR body section missing or stale on PR #12; re-render it by running \`.gaia/scripts/pr-review-gate.sh publish --root . --pr 12\` with bash." || { echo "row stale section: wrong decision"; return 1; }

  # Row: a chore(deps) manifest-only pull request with no record is denied
  # and stamped with nothing.
  row_fixture chore-deps-missing || return 1
  chore_deps_pull_request
  strip_review_section
  mgf_run_merge "gh pr merge 12 --squash"
  assert_review_denied "$missing_text" || { echo "row chore(deps) missing: wrong decision"; return 1; }

  # Row: a chore(deps) pull request with a complete record and a commit after
  # the reviewed head the review did not make is denied for that commit.
  row_fixture chore-deps-commit-after-review || return 1
  chore_deps_pull_request
  plant_review ran '[]'
  mgf_commit "package.json" '{"name":"x","version":"1.0.2"}'
  mgf_record 12 false "chore(deps): bump x from 1.0.0 to 1.0.2" "package.json"
  # Keep the review's own section (for the earlier head) in the new record.
  label="$(git -C "$REPO" rev-parse --short=7 HEAD)"
  jq -c --arg body "Summary.

$(bash -c '. "$1"; pr_review_render_section "$(cat "$2")"' _ "$MGF_LIBRARY_DIRECTORY/pr-review-verdict.sh" "$(bash -c '. "$1"; pr_review_record_path "$2" feature' _ "$MGF_LIBRARY_DIRECTORY/pr-review-verdict.sh" "$REPO")")" '.body = $body' "$MGF_STUB_DIRECTORY/record.json" > "$MGF_STUB_DIRECTORY/record.next"
  mv "$MGF_STUB_DIRECTORY/record.next" "$MGF_STUB_DIRECTORY/record.json"
  mgf_run_merge "gh pr merge 12 --squash"
  assert_review_denied "BLOCKED: PR review: commits after the review on PR #12: ${label}" || { echo "row commit after review: wrong decision"; return 1; }
}

# commit_after_review <path> <content> <title>: a commit after the reviewed
# head, the pull request record moved to it, and the body keeping the review's
# own section for the earlier head. Prints the new head's short label.
commit_after_review() {
  mgf_commit "$1" "$2"
  mgf_record 12 false "$3" "$1"
  jq -c --arg body "Summary.

$(bash -c '. "$1"; pr_review_render_section "$(cat "$2")"' _ "$MGF_LIBRARY_DIRECTORY/pr-review-verdict.sh" "$(bash -c '. "$1"; pr_review_record_path "$2" feature' _ "$MGF_LIBRARY_DIRECTORY/pr-review-verdict.sh" "$REPO")")" '.body = $body' "$MGF_STUB_DIRECTORY/record.json" > "$MGF_STUB_DIRECTORY/record.next"
  mv "$MGF_STUB_DIRECTORY/record.next" "$MGF_STUB_DIRECTORY/record.json"
  git -C "$REPO" rev-parse --short=7 HEAD
}

# bats test_tags=protected
@test "a commit after the PR review on a bypassed pull request is cleared by the driver's clean record for the new head, and not by a record another driver wrote" {
  local label record_file
  local audit_hint='Run the audit on this head, `<main checkout>/.gaia/cli/gaia audit run --pr 12`'

  # Row: out of scope, an ordinary commit after the review. With no audit it is
  # denied and the refusal names the audit; with the driver's clean record for
  # the new head it is allowed, and the gate posts no stamp of its own.
  row_fixture out-of-scope-audited-fold || return 1
  out_of_scope_pull_request
  plant_review ran '[]'
  label="$(commit_after_review "wiki/page.md" "doc, folded" "docs: page")"
  mgf_run_merge "gh pr merge 12 --squash"
  assert_review_denied "commits after the review on PR #12: ${label}" || { echo "row out-of-scope fold: wrong decision"; return 1; }
  assert_review_denied "$audit_hint" || { echo "row out-of-scope fold: refusal names no audit"; return 1; }
  mgf_audit_record 12 clean >/dev/null
  mgf_run_merge "gh pr merge 12 --squash"
  [ "$status" -eq 0 ] && [ -z "$output" ] || { echo "row out-of-scope audited: not allowed: $output"; return 1; }
  [ "$(mgf_post_count)" -eq 0 ] || { echo "row out-of-scope audited: the gate stamped over the driver's status"; return 1; }

  # Row: a clean record for the new head that the main checkout's driver did
  # not write is refused, as on any audited merge.
  row_fixture out-of-scope-forged-record || return 1
  out_of_scope_pull_request
  plant_review ran '[]'
  commit_after_review "wiki/page.md" "doc, folded" "docs: page" >/dev/null
  record_file="$(mgf_audit_record 12 clean)"
  jq -c '.driver = "/elsewhere/.gaia/cli/gaia"' "$record_file" > "$record_file.next" && mv "$record_file.next" "$record_file"
  mgf_run_merge "gh pr merge 12 --squash"
  assert_review_denied "was written by '/elsewhere/.gaia/cli/gaia', not the main checkout's own driver" || { echo "row forged record: wrong decision"; return 1; }

  # Row: chore(deps), a commit after the review, cleared the same way.
  row_fixture chore-deps-audited-fold || return 1
  chore_deps_pull_request
  plant_review ran '[]'
  label="$(commit_after_review "package.json" '{"name":"x","version":"1.0.2"}' "chore(deps): bump x from 1.0.0 to 1.0.2")"
  mgf_run_merge "gh pr merge 12 --squash"
  assert_review_denied "commits after the review on PR #12: ${label}" || { echo "row chore(deps) fold: wrong decision"; return 1; }
  mgf_audit_record 12 clean >/dev/null
  mgf_run_merge "gh pr merge 12 --squash"
  [ "$status" -eq 0 ] && [ -z "$output" ] || { echo "row chore(deps) audited: not allowed: $output"; return 1; }
  [ "$(mgf_post_count)" -eq 0 ] || { echo "row chore(deps) audited: the gate stamped over the driver's status"; return 1; }

  # Row: chore(deps) in its usual flow, a complete review and no audit, is
  # still allowed and stamped.
  row_fixture chore-deps-usual || return 1
  chore_deps_pull_request
  plant_review ran '[]'
  mgf_run_merge "gh pr merge 12 --squash"
  [ "$status" -eq 0 ] && [ -z "$output" ] || { echo "row chore(deps) usual: not allowed: $output"; return 1; }
  [ "$(mgf_post_count)" -eq 1 ] || { echo "row chore(deps) usual: no stamp"; return 1; }
}

# run_review_check: the review procedure's confirm call on pull request 12.
run_review_check() {
  run bash "$MGF_REPO_ROOT/.gaia/scripts/pr-review-gate.sh" check --root "$REPO" --pr 12 --out-of-scope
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
}

# review_record_json <pr> <reviewed-head> <outcome> <findings-json-array> [<review-fix-commits-json>]:
# a record in the record script's layout, its digest from the verdict library.
review_record_json() {
  local record
  record="$(jq -n -c --argjson pr "$1" --arg head "$2" --arg outcome "$3" --argjson findings "$4" --argjson fixes "${5:-[]}" '{
    version: 1, pr: $pr, reviewed_head: $head, spec: "present",
    spec_author_not_collaborator: false, changelog_present: true, attempts: [],
    outcome: $outcome, not_run_reason: null,
    findings: $findings, findings_sha256: "", review_fix_commits: $fixes}')"
  bash -c '. "$1"; jq -c --arg digest "$(pr_review_findings_digest "$2")" ".findings_sha256 = \$digest" <<<"$2"' _ "$MGF_LIBRARY_DIRECTORY/pr-review-verdict.sh" "$record"
}

# review_record_file [<head-ref-name>]: where the record for that branch lives.
review_record_file() {
  bash -c '. "$1"; pr_review_record_path "$2" "$3"' _ "$MGF_LIBRARY_DIRECTORY/pr-review-verdict.sh" "$REPO" "${1:-feature}"
}

# write_review <record-json> [<head-ref-name>]: the record, on disk.
write_review() {
  local record_file
  record_file="$(review_record_file "${2:-feature}")"
  mkdir -p "$(dirname "$record_file")"
  printf '%s\n' "$1" > "$record_file"
}

# set_review_section <record-json>: the pull request body carries the section
# rendered from <record-json>.
set_review_section() {
  local section
  section="$(bash -c '. "$1"; pr_review_render_section "$2"' _ "$MGF_LIBRARY_DIRECTORY/pr-review-verdict.sh" "$1")"
  jq -c --arg body "Summary.

${section}" '.body = $body' "$MGF_STUB_DIRECTORY/record.json" > "$MGF_STUB_DIRECTORY/record.next"
  mv "$MGF_STUB_DIRECTORY/record.next" "$MGF_STUB_DIRECTORY/record.json"
}

# fresh_merge: the merge with an empty gh log, so a stamp an earlier allow in
# the same sandbox posted never reads as this one's.
fresh_merge() {
  : > "$MGF_GH_LOG"
  mgf_run_merge "gh pr merge 12 --squash"
}

assert_review_allowed() {
  [ "$status" -eq 0 ] && [ -z "$output" ] || { printf 'expected an allow, got status %s: %s\n' "$status" "$output" >&2; return 1; }
  [ "$(mgf_post_count)" -eq 1 ] || { printf 'expected one bypass stamp, got:\n%s\n' "$(mgf_post_lines)" >&2; return 1; }
}

# The bypass reads the local review record, found by the pull request's own
# number and head branch, and never the PR body section in its place.
# bats test_tags=protected
@test "a bypassed merge reads the local review record for this pull request and branch, never the body section" {
  local missing_text="BLOCKED: PR review: no review record for PR #12."
  local head second_head label record

  # Row: no local record, and the body carries a complete section claiming no
  # findings at the real head; the section never stands in for the record.
  row_fixture forged-section || return 1
  out_of_scope_pull_request
  grep -qF -- "No findings." "$MGF_STUB_DIRECTORY/record.json" || { echo "row forged: the complete section is not in the stubbed body"; return 1; }
  [ ! -e "$(review_record_file)" ] || { echo "row forged: a record exists"; return 1; }
  fresh_merge
  assert_review_denied "$missing_text" || { echo "row forged: a body section stood in for the record"; return 1; }

  # Row: the branch's record is keyed to pull request 49, not 12.
  row_fixture other-pr-record || return 1
  out_of_scope_pull_request
  record="$(review_record_json 49 "$(git -C "$REPO" rev-parse HEAD)" ran '[]')"
  write_review "$record"
  set_review_section "$record"
  fresh_merge
  assert_review_denied "$missing_text" || { echo "row other pr: wrong decision"; return 1; }

  # Row: a finding removed by a write outside the record script. The untouched
  # record allows; the tampered one denies.
  row_fixture tampered-findings || return 1
  out_of_scope_pull_request
  record="$(review_record_json 12 "$(git -C "$REPO" rev-parse HEAD)" ran "[$(finding_json dismiss none),$(finding_json dismiss none)]")"
  write_review "$record"
  set_review_section "$record"
  fresh_merge
  assert_review_allowed || { echo "row tampered: the untouched record was not allowed"; return 1; }
  write_review "$(jq -c 'del(.findings[1])' <<<"$record")"
  fresh_merge
  assert_review_denied "BLOCKED: PR review: record findings changed after outcome on PR #12." || { echo "row tampered: wrong decision"; return 1; }

  # Row: the merge runs from a local branch whose name differs from the pull
  # request's head branch. The real gh resolves a numberless `pr view` through
  # the branch's upstream, so the local branch tracks feat/x the way such a
  # checkout does; the stub answers PR 12 whatever it is asked, so this row
  # pins only that the record is keyed by headRefName, never the local branch
  # name. Without the record there it denies.
  row_fixture other-branch-checkout || return 1
  out_of_scope_pull_request
  jq -c '.headRefName = "feat/x"' "$MGF_STUB_DIRECTORY/record.json" > "$MGF_STUB_DIRECTORY/record.next"
  mv "$MGF_STUB_DIRECTORY/record.next" "$MGF_STUB_DIRECTORY/record.json"
  record="$(review_record_json 12 "$(git -C "$REPO" rev-parse HEAD)" ran "[$(finding_json dismiss none)]")"
  write_review "$record" feat/x
  set_review_section "$record"
  git -C "$REPO" checkout -q -b local-name
  git -C "$REPO" config branch.local-name.remote origin
  git -C "$REPO" config branch.local-name.merge refs/heads/feat/x
  fresh_merge
  assert_review_allowed || { echo "row other branch: the record under feat/x was not found"; return 1; }
  rm -f "$(review_record_file feat/x)"
  fresh_merge
  assert_review_denied "$missing_text" || { echo "row other branch: the missing record was not denied"; return 1; }

  # Row: a commit after the reviewed head the review did not make denies;
  # listed as a review fix commit it allows.
  row_fixture commit-after-review || return 1
  out_of_scope_pull_request
  head="$(git -C "$REPO" rev-parse HEAD)"
  mgf_commit "wiki/page.md" "doc two"
  second_head="$(git -C "$REPO" rev-parse HEAD)"
  label="${second_head:0:7}"
  mgf_record 12 false "docs: page" "wiki/page.md"
  record="$(review_record_json 12 "$head" ran '[]')"
  write_review "$record"
  set_review_section "$record"
  fresh_merge
  assert_review_denied "BLOCKED: PR review: commits after the review on PR #12: ${label}" || { echo "row commit after review: wrong decision"; return 1; }
  record="$(review_record_json 12 "$head" ran '[]' "[\"$second_head\"]")"
  write_review "$record"
  set_review_section "$record"
  fresh_merge
  assert_review_allowed || { echo "row commit after review: a listed review fix commit was denied"; return 1; }

  # Row: the record and the body section disagree; the record wins. It holds
  # an undecided finding while the section shows none, so a read of the body
  # would allow.
  row_fixture local-record-wins || return 1
  out_of_scope_pull_request
  head="$(git -C "$REPO" rev-parse HEAD)"
  write_review "$(review_record_json 12 "$head" ran "[$(finding_json none none)]")"
  set_review_section "$(review_record_json 12 "$head" ran '[]')"
  fresh_merge
  assert_review_denied "BLOCKED: PR review: 1 finding has no disposition on PR #12." || { echo "row local wins: wrong decision"; return 1; }

  # Row: a finding disposed fix and recorded fixed, published, allows.
  row_fixture fix-fixed || return 1
  out_of_scope_pull_request
  record="$(review_record_json 12 "$(git -C "$REPO" rev-parse HEAD)" ran "[$(finding_json fix fixed)]")"
  write_review "$record"
  set_review_section "$record"
  fresh_merge
  assert_review_allowed || { echo "row fix fixed: not allowed"; return 1; }
}

# release_pull_request [<extra-path>]: a release commit on the feature branch
# over a base that already holds the bookkeeping files, with the real
# bookkeeping predicate installed beside them.
release_pull_request() {
  . "$MGF_REPO_ROOT/.gaia/tests/helpers/release-bookkeeping-fixture.sh"
  git -C "$REPO" checkout -q main
  release_bookkeeping_seed_base "$REPO"
  git -C "$REPO" push -q origin main
  git -C "$REPO" fetch -q origin
  git -C "$REPO" checkout -q feature
  git -C "$REPO" merge -q --ff-only main
  release_bookkeeping_install_predicate "$REPO"
  cp "$MGF_LIBRARY_DIRECTORY/audit-scope-release.sh" "$REPO/.claude/hooks/lib/audit-scope-release.sh"
  release_bookkeeping_apply "$REPO"
  mgf_record 12 false "chore(release): v9.9.9" .gaia/VERSION .gaia/manifest.json package.json apps/web/package.json CHANGELOG.md
}

# bats test_tags=protected
@test "a release pull request needs no review record, but the title alone waives nothing" {
  # Row: the title on a pure bookkeeping change, with no review record, is allowed.
  row_fixture release-bookkeeping || return 1
  release_pull_request
  strip_review_section
  mgf_run_merge "gh pr merge 12 --squash"
  [ "$status" -eq 0 ] && [ -z "$output" ] || { echo "row release bookkeeping: not allowed: $output"; return 1; }

  # Row: the same title on a wiki-only change, which the out-of-scope bypass
  # clears but which is no release, with no review record, is denied for the
  # missing record.
  row_fixture release-title-only || return 1
  mgf_commit "wiki/page.md" "doc"
  mgf_record 12 false "chore(release): v9.9.9" "wiki/page.md"
  strip_review_section
  mgf_run_merge "gh pr merge 12 --squash"
  assert_review_denied "BLOCKED: PR review: no review record for PR #12." || { echo "row release title only: wrong decision"; return 1; }

  # Row: a pure bookkeeping change under another title is denied the same way.
  row_fixture bookkeeping-other-title || return 1
  release_pull_request
  mgf_record 12 false "chore: bump versions" .gaia/VERSION .gaia/manifest.json package.json apps/web/package.json CHANGELOG.md
  strip_review_section
  mgf_run_merge "gh pr merge 12 --squash"
  assert_review_denied "BLOCKED: PR review: no review record for PR #12." || { echo "row other title: wrong decision"; return 1; }
}
