#!/usr/bin/env bats
# required-ci-checks.sh: which listed checks a project runs, and which of those
# its default branch does not require. Runs in a fixture project with a stub
# `gh`.
#
# Assertion style per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  SCRIPT="$REPO_ROOT/.gaia/scripts/required-ci-checks.sh"
  PROJECT="$BATS_TEST_TMPDIR/project"
  mkdir -p "$PROJECT/.gaia" "$PROJECT/.github/workflows" "$BATS_TEST_TMPDIR/bin"
  printf '%s\n' '{"features":[{"id":"other"},{"id":"required-ci-checks","checks":["First job","Second job","Absent job"]}]}' \
    >"$PROJECT/.gaia/setup-features.json"
  printf '%s\n' 'on: pull_request' 'jobs:' '  one:' '    name: First job' '  two:' '    name: Second job' '  three:' '    name: Unlisted job' \
    '    steps:' '      - name: Absent job' >"$BATS_TEST_TMPDIR/remote-tests.yml"
  export REMOTE_WORKFLOW="$BATS_TEST_TMPDIR/remote-tests.yml"
  cp "$REMOTE_WORKFLOW" "$PROJECT/.github/workflows/tests.yml"
  # Applies the caller's own --jq filter to a canned answer, as gh does.
  cat >"$BATS_TEST_TMPDIR/bin/gh" <<'STUB'
#!/usr/bin/env bash
if [ "$1 $2 $3" = 'api -H Accept: application/vnd.github.raw' ]; then
  [ "$4" = 'repos/acme/app/contents/.github/workflows/tests.yml' ] || exit 2
  [ -z "${WORKFLOW_FAILURE:-}" ] || { echo "gh: $WORKFLOW_FAILURE" >&2; exit 1; }
  cat "$REMOTE_WORKFLOW"
  exit 0
fi
[ "$1" = api ] && [ "$3" = --jq ] || exit 2
case "$2" in
  repos/acme/app) answer='{"default_branch":"trunk"}' ;;
  'repos/{owner}/{repo}/branches/trunk') [ "$GH_REPO" = acme/app ] || exit 2; answer="$PROTECTION" ;;
  'repos/{owner}/{repo}/rules/branches/trunk?per_page=100') [ "$GH_REPO" = acme/app ] || exit 2; answer="$RULES" ;;
  *) exit 1 ;;
esac
[ "$answer" != FAIL ] || exit 1
[ "$answer" != PLAN ] || { printf '%s' '{"message":"Upgrade to GitHub Pro or make this repository public to enable this feature.","status":"403"}'; exit 1; }
[ "$answer" != DENIED ] || { printf '%s' '{"message":"Resource not accessible by personal access token","status":"403"}'; exit 1; }
jq -r "$4" <<<"$answer"
STUB
  chmod +x "$BATS_TEST_TMPDIR/bin/gh"
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH"
  export PROTECTION='{"protection":{"enabled":false}}' RULES='[]'
}

run_script() {
  run bash -c 'cd "$1" || exit 99; shift; exec bash "$@"' _ "$PROJECT" "$SCRIPT" "$@"
}

# protection_with <JSON array>: a branch answer requiring those contexts.
protection_with() {
  printf '{"protection":{"required_status_checks":{"contexts":%s}}}' "$1"
}

@test "missing names the listed jobs neither protection nor a ruleset requires" {
  echo "case: nothing required"
  run_script missing --owner acme --repo app
  [ "$status" -eq 0 ]
  [ "$output" = $'First job\nSecond job' ]
  echo "case: one required by protection"
  PROTECTION="$(protection_with '["GAIA-Audit","First job"]')" run_script missing --owner acme --repo app
  [ "$status" -eq 0 ]
  [ "$output" = 'Second job' ]
  echo "case: a plan with no rulesets requires nothing"
  RULES=PLAN run_script missing --owner acme --repo app
  [ "$status" -eq 0 ]
  [ "$output" = $'First job\nSecond job' ]
  echo "case: the other required by a ruleset"
  PROTECTION="$(protection_with '["First job"]')" \
    RULES='[{"type":"deletion"},{"type":"required_status_checks","parameters":{"required_status_checks":[{"context":"Second job"}]}}]' \
    run_script missing --owner acme --repo app
  [ "$status" -eq 0 ]
  [ -z "$output" ]
}

@test "offered says no only for the plan's own refusal, and any other refusal is unread" {
  run_script offered --owner acme --repo app
  [ "$status" -eq 0 ]
  [ "$output" = yes ]
  RULES=PLAN run_script offered --owner acme --repo app
  [ "$status" -eq 0 ]
  [ "$output" = no ]
  local answer
  for answer in DENIED FAIL; do
    RULES="$answer" run_script offered --owner acme --repo app
    [ "$status" -eq 1 ] || { echo "$answer: $status $output"; return 1; }
    [ "$output" = 'could not read whether GitHub offers acme/app required checks' ] || { echo "$answer: $output"; return 1; }
  done
}

@test "a job only the checkout has is reported with --local-jobs and stops the run otherwise" {
  printf '%s\n' '  four:' '    name: Absent job' >>"$PROJECT/.github/workflows/tests.yml"
  run_script missing --owner acme --repo app --local-jobs
  [ "$status" -eq 0 ]
  [ "$output" = $'First job\nSecond job\nAbsent job' ]
  local mode
  for mode in jobs missing; do
    run_script "$mode" --owner acme --repo app
    [ "$status" -eq 1 ] || { echo "$mode: $status $output"; return 1; }
    grep -qF 'that trunk on GitHub lacks (Absent job): push or merge a job that is new, or update this checkout' <<<"$output" || { echo "$mode: $output"; return 1; }
  done
  # The option ignores the job this checkout adds, and reads the list of the
  # script's own checkout.
  printf '%s\n' '  five:' '    name: Vitest and Playwright' >>"$PROJECT/.github/workflows/tests.yml"
  run_script jobs --owner acme --repo app --pull-requests-into trunk
  [ "$status" -eq 0 ]
  [ -z "$output" ] || { echo "the checkout's own job was listed: $output"; return 1; }
  printf '%s\n' '  five:' '    name: Vitest and Playwright' >>"$REMOTE_WORKFLOW"
  run_script jobs --owner acme --repo app --pull-requests-into trunk
  [ "$status" -eq 0 ]
  [ "$output" = 'Vitest and Playwright' ]
  cp "$REMOTE_WORKFLOW" "$PROJECT/.github/workflows/tests.yml"
  run_script jobs --owner acme --repo app
  [ "$status" -eq 0 ]
  [ "$output" = $'First job\nSecond job' ]
}

@test "no job is wanted when the workflow does not run for pull requests into the default branch, and a trigger it cannot read stops the run (case table)" {
  local mode jobs_text
  jobs_text="$(sed 1d "$REMOTE_WORKFLOW")"
  for mode in jobs missing 'missing --local-jobs'; do
    printf '%s\n' 'on:' '  pull_request:' '    branches: [main]' "$jobs_text" | tee "$REMOTE_WORKFLOW" >"$PROJECT/.github/workflows/tests.yml"
    # shellcheck disable=SC2086 # each word is one argument
    run --separate-stderr bash -c 'cd "$1" || exit 99; shift; exec bash "$@"' _ "$PROJECT" "$SCRIPT" ${mode%% *} --owner acme --repo app ${mode#"${mode%% *}"}
    [ "$status" -eq 0 ] || { echo "$mode: $status $stderr"; return 1; }
    [ -z "$output" ] || { echo "$mode: $output"; return 1; }
    grep -qF 'does not run for pull requests into trunk' <<<"$stderr" || { echo "$mode: $stderr"; return 1; }
    grep -qF 'branches: [trunk]' <<<"$stderr" || { echo "$mode: $stderr"; return 1; }
    grep -qF 'add trunk to the `branches:` list, or remove the pattern that matches it from `branches-ignore:`; with no `pull_request:` trigger' <<<"$stderr" || { echo "$mode: $stderr"; return 1; }
    printf '%s\n' 'on:' '  pull_request:' '    branches: {a: b}' "$jobs_text" | tee "$REMOTE_WORKFLOW" >"$PROJECT/.github/workflows/tests.yml"
    # shellcheck disable=SC2086
    run_script ${mode%% *} --owner acme --repo app ${mode#"${mode%% *}"}
    [ "$status" -eq 1 ] || { echo "$mode: $status $output"; return 1; }
    grep -qF 'could not tell whether .github/workflows/tests.yml on trunk runs for pull requests into it: its' <<<"$output" || { echo "$mode: $output"; return 1; }
  done
}

@test "a CLI that cannot run stops the run with its own error" {
  local copy="$BATS_TEST_TMPDIR/copy"
  mkdir -p "$copy/scripts"
  cp "$REPO_ROOT"/.gaia/scripts/required-ci-checks.sh "$REPO_ROOT"/.gaia/scripts/pr-wait-merge-*lib.sh "$copy/scripts/"
  SCRIPT="$copy/scripts/required-ci-checks.sh"
  run_script jobs --owner acme --repo app
  [ "$status" -eq 1 ]
  grep -qF '.gaia/cli/gaia could not run: ' <<<"$output" || { echo "$output"; return 1; }
  grep -qF 'No such file or directory' <<<"$output" || { echo "$output"; return 1; }
}

@test "an unreadable list or GitHub answer exits 1 with a reason, never an empty answer" {
  local case_name
  for case_name in PROTECTION RULES; do
    run env "$case_name=FAIL" bash -c 'cd "$1" && exec bash "$2" missing --owner acme --repo app' _ "$PROJECT" "$SCRIPT"
    [ "$status" -eq 1 ] || { echo "$case_name: $status"; return 1; }
    grep -qF 'could not be read' <<<"$output" || { echo "$case_name: $output"; return 1; }
  done
  run_script missing --owner acme --repo gone
  [ "$status" -eq 1 ]
  grep -qF 'could not read the default branch of acme/gone' <<<"$output"
  WORKFLOW_FAILURE='Server Error (HTTP 500)' run_script jobs --owner acme --repo app
  [ "$status" -eq 1 ]
  grep -qF 'could not read .github/workflows/tests.yml on trunk' <<<"$output"
  local list
  for list in '{"features":[{"id":"required-ci-checks"}]}' '{"features":[{"id":"required-ci-checks","checks":[]}]}' '{"features":[]}' '{'; do
    printf '%s\n' "$list" >"$PROJECT/.gaia/setup-features.json"
    run_script jobs --owner acme --repo app
    [ "$status" -eq 1 ] || { echo "$list: $status $output"; return 1; }
    grep -qF '.gaia/setup-features.json' <<<"$output" || { echo "$list: $output"; return 1; }
  done
}

@test "a usage error exits 2, and a missing workflow on GitHub is no job only when the checkout has none either" {
  local arguments
  for arguments in '' 'other' 'missing' 'missing --owner acme' 'missing --owner acme --repo' 'jobs' 'jobs --owner acme --repo app --bad value' 'jobs --owner acme --repo app --local-jobs' 'missing --owner acme --repo app --pull-requests-into trunk' 'jobs --owner acme --repo app --pull-requests-into' 'offered --owner acme' 'offered --owner acme --repo app --local-jobs'; do
    # shellcheck disable=SC2086 # each word is one argument
    run_script $arguments
    [ "$status" -eq 2 ] || { echo "'$arguments': $status"; return 1; }
  done
  WORKFLOW_FAILURE='Not Found (HTTP 404)' run_script jobs --owner acme --repo app
  [ "$status" -eq 1 ]
  grep -qF 'that trunk on GitHub lacks (First job, Second job)' <<<"$output"
  rm "$PROJECT/.github/workflows/tests.yml"
  WORKFLOW_FAILURE='Not Found (HTTP 404)' run_script jobs --owner acme --repo app
  [ "$status" -eq 0 ]
  [ -z "$output" ]
}

@test "every check the shipped list names is a job of the shipped tests workflow" {
  local expected
  expected="$(jq -r '.features[] | select(.id == "required-ci-checks") | .checks[]' "$REPO_ROOT/.gaia/setup-features.json")"
  [ -n "$expected" ]
  PROJECT="$REPO_ROOT"
  # The stub project's default branch is `trunk`; the shipped workflow names `main`.
  sed 's/branches: \[main\]/branches: [trunk]/' "$REPO_ROOT/.github/workflows/tests.yml" >"$REMOTE_WORKFLOW"
  run_script jobs --owner acme --repo app
  [ "$status" -eq 0 ]
  [ "$output" = "$expected" ]
}
