#!/usr/bin/env bats
# required-ci-checks.sh: which listed checks a project runs, and which of those
# its default branch does not require. Runs in a fixture project with a stub
# `gh`.
#
# Assertion style per .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  SCRIPT="$REPO_ROOT/.gaia/scripts/required-ci-checks.sh"
  PROJECT="$BATS_TEST_TMPDIR/project"
  mkdir -p "$PROJECT/.gaia" "$PROJECT/.github/workflows" "$BATS_TEST_TMPDIR/bin"
  printf '%s\n' '{"features":[{"id":"other"},{"id":"required-ci-checks","checks":["First job","Second job","Absent job"]}]}' \
    >"$PROJECT/.gaia/setup-features.json"
  printf '%s\n' 'jobs:' '  one:' '    name: First job' '  two:' '    name: Second job' '  three:' '    name: Unlisted job' \
    '    steps:' '      - name: Absent job' >"$PROJECT/.github/workflows/tests.yml"
  # Applies the caller's own --jq filter to a canned answer, as gh does.
  cat >"$BATS_TEST_TMPDIR/bin/gh" <<'STUB'
#!/usr/bin/env bash
[ "$1" = api ] && [ "$3" = --jq ] || exit 2
case "$2" in
  repos/acme/app) answer='{"default_branch":"trunk"}' ;;
  'repos/{owner}/{repo}/branches/trunk') [ "$GH_REPO" = acme/app ] || exit 2; answer="$PROTECTION" ;;
  'repos/{owner}/{repo}/rules/branches/trunk') [ "$GH_REPO" = acme/app ] || exit 2; answer="$RULES" ;;
  *) exit 1 ;;
esac
[ "$answer" != FAIL ] || exit 1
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
  echo "case: the other required by a ruleset"
  PROTECTION="$(protection_with '["First job"]')" \
    RULES='[{"type":"deletion"},{"type":"required_status_checks","parameters":{"required_status_checks":[{"context":"Second job"}]}}]' \
    run_script missing --owner acme --repo app
  [ "$status" -eq 0 ]
  [ -z "$output" ]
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
  local list
  for list in '{"features":[{"id":"required-ci-checks"}]}' '{"features":[{"id":"required-ci-checks","checks":[]}]}' '{"features":[]}' '{'; do
    printf '%s\n' "$list" >"$PROJECT/.gaia/setup-features.json"
    run_script jobs
    [ "$status" -eq 1 ] || { echo "$list: $status $output"; return 1; }
    grep -qF '.gaia/setup-features.json' <<<"$output" || { echo "$list: $output"; return 1; }
  done
}

@test "a usage error exits 2, and a project with no tests workflow has no job" {
  local arguments
  for arguments in '' 'other' 'missing' 'missing --owner acme' 'missing --owner acme --repo' 'jobs --bad value'; do
    # shellcheck disable=SC2086 # each word is one argument
    run_script $arguments
    [ "$status" -eq 2 ] || { echo "'$arguments': $status"; return 1; }
  done
  rm "$PROJECT/.github/workflows/tests.yml"
  run_script jobs
  [ "$status" -eq 0 ]
  [ -z "$output" ]
}

@test "every check the shipped list names is a job of the shipped tests workflow" {
  local expected
  expected="$(jq -r '.features[] | select(.id == "required-ci-checks") | .checks[]' "$REPO_ROOT/.gaia/setup-features.json")"
  [ -n "$expected" ]
  PROJECT="$REPO_ROOT"
  run_script jobs
  [ "$status" -eq 0 ]
  [ "$output" = "$expected" ]
}
