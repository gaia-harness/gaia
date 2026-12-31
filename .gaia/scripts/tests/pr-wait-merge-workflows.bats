#!/usr/bin/env bats
# Tests for the workflows a ruleset requires, as .gaia/scripts/pr-wait-merge.sh
# reads them. The `gh` stub runs the filters for checks, rules, protection and
# runs through real jq over JSON in the shape GitHub answers. The rule and the runs
# are cut from GitHub's answers for a public pull request whose ruleset requires
# a workflow of another repository.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  WAIT="$REPO_ROOT/.gaia/scripts/pr-wait-merge.sh"
  STUB_DIRECTORY="$BATS_TEST_TMPDIR"
  export STUB_DIRECTORY
  mkdir -p "$STUB_DIRECTORY/bin"
  cat >"$STUB_DIRECTORY/bin/gh" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$STUB_DIRECTORY/argv.log"
arguments="$*"
filter=.
while [ "$#" -gt 0 ]; do
  [ "$1" = --jq ] && filter="$2"
  shift
done
# A missing file is an answer gh could not read.
# One named `.error` holds the body gh prints when GitHub answers an error.
answer() {
  [ -f "$STUB_DIRECTORY/$1.error" ] && { cat "$STUB_DIRECTORY/$1.error"; return 1; }
  [ -f "$STUB_DIRECTORY/$1" ] && jq -rc "$filter" "$STUB_DIRECTORY/$1"
}
case "$arguments" in
  'pr view '*) printf 'OPEN\t%s\t%s\n' "${MERGEABLE:-MERGEABLE}" "${BASE_BRANCH:-main}" ;;
  # gh lists no required check on a branch that requires none.
  'pr checks '*' --required '*)
    [ ! -f "$STUB_DIRECTORY/none-required" ] || { echo "no required checks reported on the 'x' branch" >&2; exit 1; }
    answer checks.json
    ;;
  'pr checks '*) answer checks.json ;;
  'api repos/{owner}/{repo} '*) jq -rn "{full_name: \"acme/app\", default_branch: \"${BASE_BRANCH:-main}\"} | $filter" ;;
  'api repos/acme/app '*) printf 'main\n' ;;
  *'repos/acme/app/contents/.github/workflows/tests.yml'*)
    cat "$STUB_DIRECTORY/tests.yml" 2>/dev/null || { echo "gh: ${WORKFLOW_FAILURE:-Not Found (HTTP 404)}" >&2; exit 1; }
    ;;
  'api graphql '*) answer runs.json ;;
  'api repositories/499279390 '*) answer host.json ;;
  *'/rules/branches/'*'?per_page=100 '*) answer rules.json ;;
  *'/branches/'*) answer protection.json ;;
  *) exit 1 ;;
esac
STUB
  chmod +x "$STUB_DIRECTORY/bin/gh"
  PATH="$STUB_DIRECTORY/bin:$PATH"

  HOST=grafana/security-github-actions
  WORKFLOW=.github/workflows/org-required-trufflehog.yml
  printf '%s\n' '[{"name":"build","bucket":"pass"}]' >"$STUB_DIRECTORY/checks.json"
  printf '%s\n' '{"protection":{"required_status_checks":{"contexts":["build"]}}}' >"$STUB_DIRECTORY/protection.json"
  printf '{"full_name":"%s"}\n' "$HOST" >"$STUB_DIRECTORY/host.json"
  printf '%s\n' '[{"type":"deletion"},{"type":"workflows","parameters":{"do_not_enforce_on_create":true,"workflows":[{"repository_id":499279390,"path":".github/workflows/org-required-trufflehog.yml","ref":"refs/heads/main"}]},"ruleset_source_type":"Enterprise","ruleset_source":"grafana","ruleset_id":25708071}]' >"$STUB_DIRECTORY/rules.json"
  runs
}

# suite <id> <host repository> <conclusion, or - while it runs> [event]
suite() {
  jq -nc --argjson id "$1" --arg host "$2" --arg conclusion "$3" --arg event "${4:-pull_request}" --arg path "$WORKFLOW" '
    {conclusion: (if $conclusion == "-" then null else $conclusion end),
     status: (if $conclusion == "-" then "IN_PROGRESS" else "COMPLETED" end),
     workflowRun: {createdAt: "2026-12-28T04:13:28Z", databaseId: $id, event: $event, updatedAt: "2026-12-28T04:14:14Z",
       url: "https://github.com/grafana/grafana/actions/runs/\($id)", file: {path: $path, repositoryName: $host}}}'
}

# runs [suite...]: the check suites on the head, beside one no workflow made.
runs() {
  printf '%s\n' '{"conclusion":"SUCCESS","status":"COMPLETED","workflowRun":null}' "$@" |
    jq -sc '{data: {repository: {nameWithOwner: "grafana/grafana", object: {checkSuites: {pageInfo: {hasNextPage: false, endCursor: null}, nodes: .}}}}}' \
      >"$STUB_DIRECTORY/runs.json"
}

# expect <case> <exit code> <token> <text the output holds> [wait flag...]
expect() {
  local label="$1" code="$2" token="$3" text="$4"
  shift 4
  run bash "$WAIT" --pr 7 --attempts 2 --interval 0 "$@"
  [ "$status" -eq "$code" ] || { echo "$label: status $status: $output"; return 1; }
  [ "${lines[0]}" = "$token" ] || { echo "$label: token ${lines[0]}"; return 1; }
  grep -qF -- "$text" <<<"$output" || { echo "$label: no '$text': $output"; return 1; }
}

# bats test_tags=protected
@test "a required workflow that failed ends the wait as CHECK_FAILED, with and without --until-green" {
  local conclusion
  for conclusion in FAILURE CANCELLED TIMED_OUT ACTION_REQUIRED STARTUP_FAILURE; do
    runs "$(suite 1 "$HOST" "$conclusion")"
    expect "$conclusion" 4 CHECK_FAILED "$HOST/$WORKFLOW" --until-green || return 1
    expect "$conclusion, plain" 4 CHECK_FAILED "$HOST/$WORKFLOW" || return 1
  done
}

@test "a required workflow holds GREEN until it has passed or been skipped" {
  local conclusion
  expect 'no run yet' 5 TIMEOUT "$HOST/$WORKFLOW" --until-green || return 1
  for conclusion in - STALE; do
    runs "$(suite 1 "$HOST" "$conclusion")"
    expect "$conclusion" 5 TIMEOUT "$HOST/$WORKFLOW" --until-green || return 1
  done
  for conclusion in SUCCESS NEUTRAL SKIPPED; do
    runs "$(suite 1 "$HOST" "$conclusion")"
    expect "$conclusion" 0 GREEN GREEN --until-green || return 1
  done
}

@test "a workflow of the repository's own at the same path counts for nothing" {
  runs "$(suite 1 "$HOST" SUCCESS)" "$(suite 2 grafana/grafana FAILURE)"
  expect 'its own failed' 0 GREEN GREEN --until-green || return 1
  runs "$(suite 1 "$HOST" FAILURE)" "$(suite 2 grafana/grafana SUCCESS)"
  expect 'its own passed' 4 CHECK_FAILED "$HOST/$WORKFLOW" --until-green || return 1
  runs "$(suite 2 grafana/grafana SUCCESS)"
  expect 'only its own ran' 5 TIMEOUT "$HOST/$WORKFLOW" --until-green
}

# bats test_tags=protected
@test "the newest run of a required workflow is the one that counts" {
  runs "$(suite 2 "$HOST" SUCCESS)" "$(suite 1 "$HOST" CANCELLED)"
  expect 'a newer pass' 0 GREEN GREEN --until-green || return 1
  runs "$(suite 1 "$HOST" SUCCESS)" "$(suite 2 "$HOST" FAILURE)"
  expect 'a newer failure' 4 CHECK_FAILED "$HOST/$WORKFLOW" --until-green || return 1
  runs "$(suite 1 "$HOST" FAILURE)" "$(suite 2 "$HOST" SUCCESS push)"
  expect 'a newer push pass' 4 CHECK_FAILED "$HOST/$WORKFLOW" --until-green || return 1
  runs "$(suite 1 "$HOST" FAILURE)" "$(suite 2 "$HOST" SUCCESS pull_request_target)"
  expect 'another pull request event passed' 4 CHECK_FAILED "$HOST/$WORKFLOW" --until-green || return 1
  runs "$(suite 1 "$HOST" SUCCESS workflow_dispatch)"
  expect 'only a manual run' 5 TIMEOUT "$HOST/$WORKFLOW" --until-green || return 1

  # GitHub runs a required workflow on pull_request, pull_request_target and
  # merge_group only.
  local event failed passed
  for event in push workflow_dispatch schedule repository_dispatch workflow_run issue_comment pull_request_review; do
    runs "$(suite 1 "$HOST" SUCCESS "$event")"
    expect "only a $event pass" 5 TIMEOUT "$HOST/$WORKFLOW" --until-green || return 1
    runs "$(suite 1 "$HOST" FAILURE)" "$(suite 2 "$HOST" SUCCESS "$event")"
    expect "a $event pass over a failure" 4 CHECK_FAILED "$HOST/$WORKFLOW" --until-green || return 1
  done
  for failed in pull_request pull_request_target merge_group; do
    for passed in pull_request pull_request_target merge_group; do
      [ "$failed" != "$passed" ] || continue
      runs "$(suite 1 "$HOST" FAILURE "$failed")" "$(suite 2 "$HOST" SUCCESS "$passed")"
      expect "a newer $passed pass over a $failed failure" 4 CHECK_FAILED "$HOST/$WORKFLOW" --until-green || return 1
    done
  done

  # A host gh cannot open is matched by path, and the same holds there.
  rm "$STUB_DIRECTORY/host.json"
  runs "$(suite 1 "$HOST" SUCCESS push)"
  expect 'unopened host, only a push pass' 5 TIMEOUT "repository 499279390/$WORKFLOW" --until-green || return 1
  runs "$(suite 1 "$HOST" FAILURE)" "$(suite 2 "$HOST" SUCCESS push)"
  expect 'unopened host, a push pass over a failure' 4 CHECK_FAILED "repository 499279390/$WORKFLOW" --until-green || return 1
  runs "$(suite 1 "$HOST" FAILURE)" "$(suite 2 "$HOST" SUCCESS pull_request_target)"
  expect 'unopened host, another event passed' 4 CHECK_FAILED "repository 499279390/$WORKFLOW" --until-green
}

@test "a required workflow in a repository gh cannot open is still matched, never by the repository's own" {
  rm "$STUB_DIRECTORY/host.json"
  runs "$(suite 1 "$HOST" FAILURE)" "$(suite 2 grafana/grafana SUCCESS)"
  expect 'failed' 4 CHECK_FAILED "repository 499279390/$WORKFLOW" --until-green || return 1
  runs "$(suite 1 "$HOST" SUCCESS)" "$(suite 2 grafana/grafana FAILURE)"
  expect 'passed' 0 GREEN GREEN --until-green || return 1
  runs "$(suite 1 other/shared FAILURE)" "$(suite 2 "$HOST" SUCCESS)"
  expect 'one of two hosts failed' 4 CHECK_FAILED "repository 499279390/$WORKFLOW" --until-green
}

@test "a branch that requires a workflow and no check waits for the workflow" {
  printf '{}\n' >"$STUB_DIRECTORY/protection.json"
  expect 'no run yet' 5 TIMEOUT "$HOST/$WORKFLOW" --until-green || return 1
  [ "$(grep -c '^pr view' "$STUB_DIRECTORY/argv.log")" -eq 2 ] || return 1
  runs "$(suite 1 "$HOST" SUCCESS)"
  expect 'passed' 0 GREEN GREEN --until-green
}

@test "with no rule that requires a workflow, runs are never read and nothing is said of them" {
  printf '[{"type":"deletion"}]\n' >"$STUB_DIRECTORY/rules.json"
  runs "$(suite 1 "$HOST" FAILURE)"
  expect 'green' 0 GREEN GREEN --until-green || return 1
  expect 'plain' 5 TIMEOUT 'still open' || return 1
  grep -qF -- 'ruleset requires' <<<"$output" && return 1
  grep -qF -- 'graphql' "$STUB_DIRECTORY/argv.log" && return 1
  true
}

@test "rules or runs that cannot be read are named, and never read as green or as a failure" {
  rm "$STUB_DIRECTORY/runs.json"
  expect 'runs' 5 TIMEOUT 'could not be read' --until-green || return 1
  expect 'runs, plain' 5 TIMEOUT 'could not be read' || return 1
  rm "$STUB_DIRECTORY/rules.json"
  expect 'rules' 5 TIMEOUT 'could not be read' --until-green || return 1
  expect 'rules, plain' 5 TIMEOUT 'the rules of the base branch could not be read'
}

# GitHub's answers for a private repository of an organization on the free plan.
on_a_free_plan() {
  printf '%s' '{"message":"Upgrade to GitHub Pro or make this repository public to enable this feature.","documentation_url":"https://docs.github.com/rest/repos/rules#get-rules-for-a-branch","status":"403"}' \
    >"$STUB_DIRECTORY/rules.json.error"
  printf '%s\n' '{"protection":{"enabled":false,"required_status_checks":{"checks":[],"contexts":[],"enforcement_level":"off"}}}' >"$STUB_DIRECTORY/protection.json"
  : >"$STUB_DIRECTORY/none-required"
}

# gaia_jobs [<branches>]: the tests workflow, run for pull requests into <branches>.
gaia_jobs() {
  printf '%s\n' 'on:' '  pull_request:' "    branches: ${1:-[main]}" 'jobs:' '  one:' '    name: Vitest and Playwright' '  two:' '    name: Value sets' '  three:' '    name: Run Chromatic' >"$STUB_DIRECTORY/tests.yml"
}

# checks <Vitest bucket> <Chromatic bucket>, beside a GAIA job that passed.
checks() {
  printf '[{"name":"Vitest and Playwright","bucket":"%s"},{"name":"Value sets","bucket":"pass"},{"name":"Run Chromatic","bucket":"%s"}]\n' "$1" "$2" \
    >"$STUB_DIRECTORY/checks.json"
}

@test "where GitHub offers no required checks, GAIA's own CI jobs stand in for them" {
  on_a_free_plan
  gaia_jobs
  checks pass fail
  expect 'passed, an optional one red' 0 GREEN "GAIA's own CI jobs stood in" --until-green || return 1
  BASE_BRANCH=feat/part-1 expect 'another base' 5 TIMEOUT 'no required check is declared' --until-green || return 1
  : >"$STUB_DIRECTORY/argv.log"
  checks pending pass
  expect 'pending' 5 TIMEOUT 'not yet present and passed: Vitest and Playwright' --until-green || return 1
  [ "$(grep -c '^pr view' "$STUB_DIRECTORY/argv.log")" -eq 2 ] || return 1
  checks fail pass
  expect 'failed' 4 CHECK_FAILED 'so do not merge. Inspect it with: gh pr checks 7' --until-green || return 1
  grep -qF -- '--required' <<<"$output" && { echo "failed: $output"; return 1; }
  # Nothing there stops the merge, so a wait for it goes on.
  expect 'failed, plain' 5 TIMEOUT 'still open' || return 1
  printf '[]\n' >"$STUB_DIRECTORY/checks.json"
  expect 'none registered' 5 TIMEOUT 'not yet present and passed: Vitest and Playwright, Value sets' --until-green
}

@test "where GitHub offers no required checks, an unread job list holds, and a project without the jobs requires nothing" {
  on_a_free_plan
  checks pass pass
  expect 'no such job' 5 TIMEOUT 'no required check is declared' --until-green || return 1
  export WORKFLOW_FAILURE='Server Error (HTTP 500)'
  expect 'unread' 5 TIMEOUT 'the CI jobs that stand in for them could not be read' --until-green || return 1
  # Read again on each attempt, never taken for an empty list.
  [ "$(grep -c '^pr view' "$STUB_DIRECTORY/argv.log")" -eq 3 ]
}

@test "a private repository whose plan has no rulesets has none, and any other refusal stays unread" {
  on_a_free_plan
  gaia_jobs
  rm "$STUB_DIRECTORY/none-required"
  printf '%s\n' '{"protection":{"required_status_checks":{"contexts":["build"]}}}' >"$STUB_DIRECTORY/protection.json"
  expect 'plain' 5 TIMEOUT 'still open' || return 1
  grep -qF -- 'workflow' <<<"$output" && { echo "plain: $output"; return 1; }
  [ "$(grep -c 'rules/branches' "$STUB_DIRECTORY/argv.log")" -eq 1 ] || return 1
  # A check the branch itself still requires is kept.
  expect 'a required check passed' 0 GREEN GREEN --until-green || return 1
  printf '%s\n' '[{"name":"build","bucket":"pending"}]' >"$STUB_DIRECTORY/checks.json"
  expect 'a required check pending' 5 TIMEOUT 'not yet present and passed: build' --until-green || return 1

  local refusal
  for refusal in '{"message":"Upgrade to GitHub Team to enable this feature.","status":"403"}' \
    '{"message":"Resource not accessible by personal access token","status":"403"}' \
    '{"message":"API rate limit exceeded for user ID 1.","status":"403"}'; do
    printf '%s' "$refusal" >"$STUB_DIRECTORY/rules.json.error"
    expect "$refusal, plain" 5 TIMEOUT 'the rules of the base branch could not be read' || return 1
    expect "$refusal, until green" 5 TIMEOUT 'the required checks declared for main (branch protection and rulesets) could not be read' --until-green || return 1
  done
}

# bats test_tags=protected
@test "--where-unenforced waits for GAIA's CI jobs where GitHub offers no required checks" {
  on_a_free_plan
  gaia_jobs
  checks pass fail
  expect 'passed, an optional one red' 0 GREEN "GAIA's own CI jobs stood in" --where-unenforced || return 1
  checks pending pass
  expect 'pending' 5 TIMEOUT 'not yet present and passed: Vitest and Playwright' --where-unenforced || return 1
  checks fail pass
  expect 'failed' 4 CHECK_FAILED 'so do not merge' --where-unenforced || return 1
  printf '[]\n' >"$STUB_DIRECTORY/checks.json"
  expect 'none registered' 5 TIMEOUT 'not yet present and passed: Vitest and Playwright, Value sets' --where-unenforced || return 1
  rm "$STUB_DIRECTORY/tests.yml"
  WORKFLOW_FAILURE='Server Error (HTTP 500)' expect 'unread job list' 5 TIMEOUT 'could not be read' --where-unenforced
}

@test "--where-unenforced ends at once, claiming nothing about CI, when no job stands in" {
  on_a_free_plan
  checks fail fail
  expect 'no such job' 8 NO_CHECKS 'This says nothing about CI' --where-unenforced || return 1
  gaia_jobs
  BASE_BRANCH=feat/part-1 expect 'another base' 8 NO_CHECKS 'This says nothing about CI' --where-unenforced || return 1
  [ "$(grep -c '^pr view' "$STUB_DIRECTORY/argv.log")" -eq 2 ]
}

@test "--where-unenforced answers NOT_NEEDED, whatever the pull request's state, where GitHub offers required checks" {
  runs "$(suite 1 "$HOST" FAILURE)"
  printf '%s\n' '[{"name":"build","bucket":"fail"}]' >"$STUB_DIRECTORY/checks.json"
  expect 'required checks and a workflow, both failed' 0 NOT_NEEDED NOT_NEEDED --where-unenforced || return 1
  MERGEABLE=CONFLICTING expect 'a conflict' 0 NOT_NEEDED NOT_NEEDED --where-unenforced || return 1
  printf '[]\n' >"$STUB_DIRECTORY/rules.json"
  printf '{}\n' >"$STUB_DIRECTORY/protection.json"
  expect 'nothing required' 0 NOT_NEEDED NOT_NEEDED --where-unenforced || return 1
  # The pull request and the rules, and nothing else.
  [ "$(sort -u "$STUB_DIRECTORY/argv.log" | grep -cvE '^pr view |/rules/branches/|^api repositories/')" -eq 0 ]
}

@test "--where-unenforced answers NOT_NEEDED when the rules are first read late in an attempt" {
  printf '[]\n' >"$STUB_DIRECTORY/rules.json"
  printf '{}\n' >"$STUB_DIRECTORY/protection.json"
  # The first read of the rules fails, and each later one answers.
  mv "$STUB_DIRECTORY/bin/gh" "$STUB_DIRECTORY/gh-answering"
  cat >"$STUB_DIRECTORY/bin/gh" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  *'/rules/branches/'*)
    [ -f "$STUB_DIRECTORY/failed-once" ] || { : >"$STUB_DIRECTORY/failed-once"; exit 1; }
    ;;
esac
exec "$STUB_DIRECTORY/gh-answering" "$@"
STUB
  chmod +x "$STUB_DIRECTORY/bin/gh"
  expect 'nothing required' 0 NOT_NEEDED NOT_NEEDED --where-unenforced || return 1
  [ -f "$STUB_DIRECTORY/failed-once" ]
}

@test "where GitHub offers no required checks, GAIA's CI jobs stand in only on a base branch their workflow runs for" {
  on_a_free_plan
  checks fail fail
  export BASE_BRANCH=master
  gaia_jobs
  expect 'a default branch the workflow does not name' 8 NO_CHECKS 'This says nothing about CI' --where-unenforced || return 1
  expect 'the same, until green' 5 TIMEOUT 'no required check is declared' --until-green || return 1
  grep -qF -- 'ref=master' "$STUB_DIRECTORY/argv.log" || { cat "$STUB_DIRECTORY/argv.log"; return 1; }
  gaia_jobs '[main, master]'
  expect 'a default branch it names' 4 CHECK_FAILED 'so do not merge' --where-unenforced || return 1
  gaia_jobs '{main: yes}'
  expect 'a trigger nobody can read' 5 TIMEOUT 'tests.yml on master runs for pull requests into it' --where-unenforced
}

# bats test_tags=protected
@test "--where-unenforced holds while the rules cannot be read" {
  gaia_jobs
  checks pass pass
  printf '%s' '{"message":"Resource not accessible by personal access token","status":"403"}' >"$STUB_DIRECTORY/rules.json.error"
  expect 'a missing permission' 5 TIMEOUT 'could not be read' --where-unenforced
}
