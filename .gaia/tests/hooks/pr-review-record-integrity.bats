#!/usr/bin/env bats
#
# The PR review record's findings are fixed once written, and not-run needs
# two closed no-op attempts and a stated reason. A write outside the record
# script and an unearned not-run are each driven into the guard's failing
# state, through the record script and the gate script. The merge hook
# reads this record on the out-of-scope and chore(deps) bypasses; its rows live in
# pr-review-merge-deny.bats.
#
# Records are written in the C1 layout, the digest computed from its stated
# definition.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/pr-review-record-integrity.bats < /dev/null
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
  RECORD_SCRIPT="$MGF_REPO_ROOT/.gaia/scripts/pr-review-record.sh"
  GATE_SCRIPT="$MGF_REPO_ROOT/.gaia/scripts/pr-review-gate.sh"
}

row_fixture() {
  unset GH_STUB_FAIL_BRANCHES GH_STUB_BASE_TIP
  if [ "$row_fixture_used" -eq 1 ]; then
    mkdir -p "$BATS_TEST_TMPDIR/row-$1"
    BATS_TEST_TMPDIR="$BATS_TEST_TMPDIR/row-$1" mgf_init || return 1
    write_builtin_descriptor "$REPO"
  fi
  row_fixture_used=1
}

# finding_json <id> <disposition>: one complete reviewer finding; `none` reads
# as an undecided finding.
finding_json() {
  jq -n -c --arg id "$1" --arg disposition "$2" '{
    id: $id, file: "wiki/page.md", line: 3, severity: "Major", security: false,
    summary: ("problem " + $id), failure_scenario: "it breaks", verified: true,
    disposition: (if $disposition == "none" then null else $disposition end),
    reason: (if $disposition == "dismiss" then "not a defect" else null end),
    issue: null, basis: null, fix_route: null, fix_state: null,
    dropped_by: null, fix_commits: []}'
}

# findings_digest <record-json>: the C3 digest, from its stated definition.
findings_digest() {
  jq -cS '[.findings[] | {file, line, severity, security, summary, failure_scenario, verified}]' <<<"$1" | { shasum -a 256 2>/dev/null || sha256sum; } | cut -d' ' -f1
}

# record_json <pr> <head> <outcome-or-null> <findings-json-array> [<review-fix-commits-json>]
record_json() {
  local record
  record="$(jq -n -c --argjson pr "$1" --arg head "$2" --arg outcome "$3" --argjson findings "$4" --argjson fixes "${5:-[]}" '{
    version: 1, pr: $pr, reviewed_head: $head, spec: "present",
    spec_author_not_collaborator: false, changelog_present: true, attempts: [],
    outcome: (if $outcome == "null" then null else $outcome end),
    not_run_reason: null, findings: $findings, findings_sha256: "",
    review_fix_commits: $fixes}')"
  jq -c --arg digest "$(findings_digest "$record")" '.findings_sha256 = $digest' <<<"$record"
}

# record_file [<branch-key>]: where the record lives (C1), under the sandbox root.
record_file() {
  printf '%s/.gaia/local/runs/%s/pr-review.json\n' "$REPO" "${1:-feature}"
}

write_record() {
  mkdir -p "$(dirname "$2")"
  printf '%s\n' "$1" > "$2"
}

out_of_scope_pull_request() {
  mgf_commit "wiki/page.md" "doc"
  mgf_record 12 false "docs: page" "wiki/page.md"
}

# bats test_tags=protected
@test "the record's findings are fixed once written and not-run must be earned, at the record and gate scripts" {
  local head record file folder

  # Row: a finding removed by a write outside the record script. The record
  # script refuses its next read and the gate script treats the pull request
  # as undecided.
  row_fixture tampered-findings || return 1
  out_of_scope_pull_request
  head="$(git -C "$REPO" rev-parse HEAD)"
  record="$(record_json 12 "$head" ran "[$(finding_json pr-1 dismiss),$(finding_json pr-2 dismiss)]")"
  file="$(record_file)"
  write_record "$record" "$file"
  run bash "$RECORD_SCRIPT" read --run-folder "$(dirname "$file")"
  [ "$status" -eq 0 ] || { echo "row tampered: the untouched record did not read: $output"; return 1; }
  jq -c 'del(.findings[1])' <<<"$record" > "$file.next"
  mv "$file.next" "$file"
  run bash "$RECORD_SCRIPT" read --run-folder "$(dirname "$file")"
  [ "$status" -eq 5 ] || { echo "row tampered: record read exited $status, wanted 5: $output"; return 1; }
  grep -qF "record findings changed after outcome" <<<"$output" || { echo "row tampered: record read gave: $output"; return 1; }
  run bash "$GATE_SCRIPT" check --root "$REPO" --pr 12 --out-of-scope
  [ "$status" -eq 1 ] || { echo "row tampered: gate check exited $status: $output"; return 1; }
  grep -qF "record findings changed after outcome" <<<"$output" || { echo "row tampered: gate check gave: $output"; return 1; }

  # Row: not-run is refused with no dispatch attempt recorded, and with a
  # reason outside the two stated ones; the record is left open both times.
  row_fixture not-run-unearned || return 1
  out_of_scope_pull_request
  head="$(git -C "$REPO" rev-parse HEAD)"
  file="$(record_file)"
  folder="$(dirname "$file")"
  write_record "$(record_json 12 "$head" null '[]')" "$file"
  run bash "$RECORD_SCRIPT" not-run --run-folder "$folder" --reason "reviewer silent twice"
  [ "$status" -eq 1 ] || { echo "row not-run no attempt: exited $status: $output"; return 1; }
  grep -qF "not run needs two closed no-op attempts" <<<"$output" || { echo "row not-run no attempt: gave: $output"; return 1; }
  jq -c '.attempts = [{n: 1, state: "closed", classifier_exit: 1, dispatch_failed: false, refusal: null}, {n: 2, state: "closed", classifier_exit: 1, dispatch_failed: false, refusal: null}]' "$file" > "$file.next"
  mv "$file.next" "$file"
  run bash "$RECORD_SCRIPT" not-run --run-folder "$folder" --reason "I did not feel like it"
  [ "$status" -eq 1 ] || { echo "row not-run unknown reason: exited $status: $output"; return 1; }
  grep -qF "unknown not-run reason" <<<"$output" || { echo "row not-run unknown reason: gave: $output"; return 1; }
  [ "$(jq -r '.outcome' "$file")" = null ] || { echo "row not-run: a refused call still wrote the outcome"; return 1; }
}
