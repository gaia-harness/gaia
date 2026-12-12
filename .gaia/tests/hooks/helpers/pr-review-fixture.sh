#!/usr/bin/env bash
# The PR review record fixtures the PR review gate suites share. Source it after
# merge-gate-fixture.sh and call mgf_init first.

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

out_of_scope_pull_request() {
  mgf_commit "wiki/page.md" "doc"
  mgf_record 12 false "docs: page" "wiki/page.md"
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
