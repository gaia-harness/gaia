# shellcheck shell=bash
# The fixture the pr-review-record.sh suites share: a repository with one
# feature commit, the reviewer bundle over it, and the calls that drive the
# record. Source it in setup, then call prr_setup.
#
# Maintainer-only. `.gaia/tests` is release-excluded.

prr_setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  SCRIPTS="$REPO_ROOT/.gaia/scripts"
  RECORD="$SCRIPTS/pr-review-record.sh"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/helpers/audit-loop-fixture.sh"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.claude/hooks/lib/pr-review-verdict.sh"
  alf_init
  alf_branch feat/review
  mkdir -p "$ALF_ROOT/.gaia/audit"
  printf '{"schema": 1, "outOfScope": ["wiki/**", "*.md"], "app": ["src/**"]}\n' >"$ALF_ROOT/.gaia/audit/path-classes.json"
  alf_fill src/a.sh 6 feature
  alf_commit "feature"
  HEAD_SHA="$ALF_COMMIT"
  BUNDLE="$BATS_TEST_TMPDIR/bundle"
  mkdir -p "$BUNDLE"
  printf 'src/a.sh\nREADME.md\nwiki/Foo.md\n' >"$BUNDLE/changed-files.txt"
  write_meta true
  FINDINGS="$BATS_TEST_TMPDIR/findings.json"
}

# write_meta <changelog-present>: the bundle's meta.json.
write_meta() {
  jq -n -c --arg head "$HEAD_SHA" --argjson changelog "$1" '{pr: 7, reviewed_head: $head, base: "main", spec: "present",
    spec_author_not_collaborator: false, changelog_present: $changelog, template_present: false}' >"$BUNDLE/meta.json"
}

# review_folder <name>: the run folder of a branch called <name>.
review_folder() {
  RUN_FOLDER="$ALF_ROOT/.gaia/local/runs/$1"
}

# open_review: open the record for PR 7 on RUN_FOLDER.
open_review() {
  run bash "$RECORD" open --root "$ALF_ROOT" --run-folder "$RUN_FOLDER" --pr 7 --head "$HEAD_SHA" --bundle "$BUNDLE"
  [ "$status" -eq 0 ] || return 1
  [ "$output" = opened ] || return 1
}

# entry <file> <line> <severity> [security-json]: one reviewer entry; an empty
# fourth argument leaves the `security` key out.
entry() {
  jq -n -c --arg file "$1" --argjson line "$2" --arg severity "$3" --arg security "${4-false}" \
    '{file: $file, line: $line, severity: $severity, summary: "summary of \($file)", failure_scenario: "the failing input", verified: true}
      + (if $security == "" then {} else {security: ($security | fromjson)} end)'
}

# write_findings <entry>...: the reviewer's output file, one array.
write_findings() {
  printf '%s\n' "$@" | jq -s -c '.' >"$FINDINGS"
}

# record <subcommand> [args...]: the record script on RUN_FOLDER.
record() {
  run bash "$RECORD" "$@" --run-folder "$RUN_FOLDER"
}

# recorded_findings <jq-expression>: the expression over the record, as text.
recorded() {
  jq -r "$1" "$RUN_FOLDER/pr-review.json"
}

# ran_review <entry>...: open a review, one attempt, and an accepted outcome.
ran_review() {
  open_review || return 1
  record attempt-open
  [ "$status" -eq 0 ] || return 1
  write_findings "$@"
  record outcome --findings "$FINDINGS"
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
}
