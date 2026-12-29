#!/usr/bin/env bash
# shellcheck shell=bash
#
# The workflows a ruleset requires ("Require workflows to pass before
# merging"). `gh pr checks --required` never lists their checks, and they are
# no part of the required status checks a branch declares, so they are read
# here on their own. pr-wait-merge-green-lib.sh sources this file, and the
# audit runs its functions through that one. It reads the caller's REPO and PR,
# and calls read_api, which the green library defines.
#
# A workflow's name here is `<owner>/<repo>/<path>` of the file the rule
# points at. The host repository is part of it because the repository under
# audit can hold a workflow of its own at the same path. The rule's `ref` is not
# compared: GitHub starts the run from it, and the run does not report it.
#
# Bash 3.2 compatible. Never `cd`.

# shellcheck disable=SC2034,SC2154  # the globals cross files: the callers set REPO and PR, and read the rest

# The branch's rules, once read: a JSON-encoded context name per line for each
# required status check, and `workflow<TAB><repository id><TAB><path>` for each
# required workflow.
BRANCH_RULES=""
BRANCH_RULES_READ=no
# yes where GitHub offers the repository no rules at all.
RULES_ARE_UNAVAILABLE=no
# One name per line; empty when no ruleset requires a workflow.
REQUIRED_WORKFLOWS=""
# passed, waiting, failed or unread, and why, which stays empty when it passed.
WORKFLOWS_VERDICT=unread
WORKFLOWS_NOTE=""

# shellcheck disable=SC2016
RULESETS_JQ='.[] | if .type == "required_status_checks" then .parameters.required_status_checks[].context | tojson elif .type == "workflows" then .parameters.workflows[] | "workflow\t\(.repository_id)\t\(.path)" else empty end'

# The GraphQL API, because REST gives a run's path without the repository the
# file is in.
# shellcheck disable=SC2016
RUNS_QUERY='query($owner: String!, $name: String!, $expression: String!, $endCursor: String) { repository(owner: $owner, name: $name) { nameWithOwner object(expression: $expression) { ... on Commit { checkSuites(first: 100, after: $endCursor) { pageInfo { hasNextPage endCursor } nodes { conclusion status workflowRun { createdAt databaseId event updatedAt url file { path repositoryName } } } } } } } }'
# Each run in the shape of a REST check run, plus where its workflow file is.
# shellcheck disable=SC2016
RUNS_JQ='.data.repository | .nameWithOwner as $here | .object.checkSuites.nodes[] | select(.workflowRun.file != null) | {app: "github-actions", completed_at: (if .status == "COMPLETED" then .workflowRun.updatedAt else null end), event: .workflowRun.event, host: .workflowRun.file.repositoryName, id: .workflowRun.databaseId, is_local: (.workflowRun.file.repositoryName == $here), path: .workflowRun.file.path, started_at: .workflowRun.createdAt, state: (.conclusion | if . == null then null else ascii_downcase end), status: (.status | ascii_downcase), url: .workflowRun.url}'
# How bad a run is: 2 failed, 0 passed, 1 anything else, no run included. The
# two conclusion lists sort a run as `gh pr checks` sorts a check run, except
# that a startup failure, which gh leaves pending, counts as failed.
# shellcheck disable=SC2016
RANK_JQ='def rank: if .state | IN("failure", "cancelled", "timed_out", "action_required", "startup_failure") then 2 elif .state | IN("success", "neutral", "skipped") then 0 else 1 end; '
# The newest run of each required workflow, since an older one it replaced no
# longer counts. Only a run started by an event GitHub runs a required workflow
# on counts, so a `push` run of the same file replaces nothing, and each such
# event keeps its own newest run. A name whose host could not be read matches by
# path any file another repository holds that no other name claims. The worst of
# these newest runs is taken, since any of them may be the one required.
# shellcheck disable=SC2016
NEWEST_JQ="$RANK_JQ"'. as $all_runs | [$all_runs[] | select(.event | IN("pull_request", "pull_request_target", "merge_group"))] as $runs |$names | split("\n") | map(select(. != "")) | unique as $all | $all[] | . as $name | [$runs[] | select(if ($name | test("^repository [0-9]+/")) then (.is_local | not) and ($name | sub("^repository [0-9]+/"; "")) == .path and ((.host + "/" + .path) | IN($all[]) | not) else $name == .host + "/" + .path end)] | group_by([.host, .event]) | map(max_by(.id)) | max_by([rank, .id]) | select(. != null) | {app, completed_at, id, name: $name, started_at, state, status, url}'
# `failed: ` or `waiting: ` with the workflows' names, or `passed`.
# shellcheck disable=SC2016
VERDICT_JQ="$RANK_JQ"'. as $runs | $names | split("\n") | map(select(. != "")) | unique | map(. as $name | {name: $name, rank: ([$runs[] | select(.name == $name)] | first | rank)}) | map(select(.rank == 2)) as $failed | map(select(.rank == 1)) as $waiting | if ($failed | length) > 0 then "failed: " + ($failed | map(.name) | join(", ")) elif ($waiting | length) > 0 then "waiting: " + ($waiting | map(.name) | join(", ")) else "passed" end'

# Reads the rules that apply to <base> and holds them, with REQUIRED_WORKFLOWS.
# Returns 1 when they cannot be read, and the caller may ask again. A private
# repository on a free plan has none, since GitHub offers it no rulesets. Its
# answer is told by its text, because a missing permission is a 403 too.
read_branch_rules() {
  local rules kind repository_id workflow_path host
  [ "$BRANCH_RULES_READ" = yes ] && return 0
  [ -n "$1" ] || return 1
  if ! rules=$(read_api "repos/{owner}/{repo}/rules/branches/$1?per_page=100" "$RULESETS_JQ"); then
    # On an HTTP error gh prints the answer's body, unfiltered.
    case "$rules" in
      *'"Upgrade to GitHub '*' or make this repository public to enable this feature."'*'"status":"403"'*)
        rules=""
        RULES_ARE_UNAVAILABLE=yes
        ;;
      *) return 1 ;;
    esac
  fi
  BRANCH_RULES="$rules"
  BRANCH_RULES_READ=yes
  while IFS=$'\t' read -r kind repository_id workflow_path; do
    [ "$kind" = workflow ] || continue
    # A private host the account cannot open gives no name. The space keeps its
    # stand-in apart from every real owner.
    host=$(read_api "repositories/$repository_id" .full_name) && [ -n "$host" ] ||
      host="repository $repository_id"
    REQUIRED_WORKFLOWS="${REQUIRED_WORKFLOWS:+$REQUIRED_WORKFLOWS$'\n'}$host/$workflow_path"
  done <<<"$rules"
  return 0
}

# Prints the run that counts for each workflow in REQUIRED_WORKFLOWS (see
# NEWEST_JQ) on the commit <expression> names (a SHA, `heads/<branch>` or
# `refs/pull/<n>/head`), one JSON line each. One with no such run there prints
# nothing. Returns 1 when the runs cannot be read.
read_required_workflow_runs() {
  local runs
  if [ -n "$REPO" ]; then
    runs=$(GH_REPO="$REPO" gh api graphql --paginate -F owner='{owner}' -F name='{repo}' \
      -f expression="$1" -f query="$RUNS_QUERY" --jq "$RUNS_JQ" 2>/dev/null) || return 1
  else
    runs=$(gh api graphql --paginate -F owner='{owner}' -F name='{repo}' \
      -f expression="$1" -f query="$RUNS_QUERY" --jq "$RUNS_JQ" 2>/dev/null) || return 1
  fi
  jq -cs --arg names "$REQUIRED_WORKFLOWS" "$NEWEST_JQ" <<<"$runs" 2>/dev/null
}

# Sets WORKFLOWS_VERDICT and WORKFLOWS_NOTE for the pull request's head. With
# no required workflow it asks GitHub for nothing past the branch's rules.
read_workflows_verdict() {
  local base="$1" runs answer
  WORKFLOWS_VERDICT=unread
  WORKFLOWS_NOTE=""
  if ! read_branch_rules "$base"; then
    WORKFLOWS_NOTE="the rules of the base branch could not be read, so a workflow that a ruleset requires may be failing or still running"
    return 0
  fi
  if [ -z "$REQUIRED_WORKFLOWS" ]; then
    WORKFLOWS_VERDICT=passed
    return 0
  fi
  if ! runs=$(read_required_workflow_runs "refs/pull/$PR/head") ||
    ! answer=$(jq -rs --arg names "$REQUIRED_WORKFLOWS" "$VERDICT_JQ" <<<"$runs" 2>/dev/null); then
    WORKFLOWS_NOTE="the runs of the workflows a ruleset requires could not be read: ${REQUIRED_WORKFLOWS//$'\n'/, }"
    return 0
  fi
  WORKFLOWS_VERDICT="${answer%%:*}"
  case "$WORKFLOWS_VERDICT" in
    failed) WORKFLOWS_NOTE="failed or were cancelled, and a ruleset requires them: ${answer#failed: }" ;;
    waiting) WORKFLOWS_NOTE="a ruleset requires these workflows, which have not yet run and passed: ${answer#waiting: }" ;;
  esac
}

required_workflow_failed() {
  read_workflows_verdict "$1"
  [ "$WORKFLOWS_VERDICT" = failed ]
}

# What CHECK_FAILED means and what to look at.
explain_failure() {
  if [ "$CHECKS_STAND_IN" = yes ]; then
    printf 'a CI job of PR #%s failed or was cancelled. GitHub does not block the\n' "$PR"
    printf 'merge on this plan, so do not merge. Inspect it with: gh pr checks %s\n' "$PR"
    return 0
  fi
  printf 'a required check on PR #%s failed or was cancelled, so the queued\n' "$PR"
  if [ "$WORKFLOWS_VERDICT" = failed ]; then
    printf 'merge cannot land. These workflows %s\n' "$WORKFLOWS_NOTE"
  else
    printf 'merge cannot land. Inspect it with: gh pr checks %s --required\n' "$PR"
  fi
}
