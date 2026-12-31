#!/usr/bin/env bash
# shellcheck shell=bash
#
# required-ci-checks.sh: compare the checks GAIA wants required with the ones a
# project has. The wanted list is the `checks` array of the `required-ci-checks`
# entry in the setup feature list.
#
#   bash .gaia/scripts/required-ci-checks.sh jobs --owner <owner> --repo <repo> [--pull-requests-into <branch>]
#   bash .gaia/scripts/required-ci-checks.sh missing --owner <owner> --repo <repo> [--local-jobs]
#   bash .gaia/scripts/required-ci-checks.sh offered --owner <owner> --repo <repo>
#
# `jobs` prints each wanted check that the tests workflow on GitHub's default
# branch has as a job, one per line. A check with no job there never reports, so
# requiring it would block every pull request. The same goes for a workflow that
# does not run for pull requests into that branch: then `jobs` and `missing`
# print no check, and stderr says which trigger to change.
#
# With `--pull-requests-into <branch>` it answers for a pull request into
# <branch>: it reads the workflow there, and prints nothing at all when that
# workflow does not run for such a pull request. It ignores the workflow in the working
# directory and reads the feature list of this script's own checkout, so that a
# wait for the checks of a pull request that adds a job gets an answer. Never
# register a check from it.
#
# `missing` prints the ones among them that the default branch does not require,
# through branch protection or a ruleset. No output means nothing is missing.
# With `--local-jobs` it reads this checkout's workflow instead, to report a job
# an unmerged update brings. Never register a check from that answer.
#
# Without either option, `jobs` and `missing` stop when this checkout has a
# wanted job the default branch lacks: the job is new here, or it was removed
# there.
#
# `offered` prints `no` when the repository's GitHub plan has neither branch
# protection nor rulesets for it, as the free plan has none for a private
# repository, and `yes` otherwise. A refusal for any other reason, such as a
# missing permission, is unread: exit 1.
#
# They need only read access to the repository, so they answer a non-admin too.
# Run it with the working directory at the project root. It writes nothing.
#
# Exit codes: 0 answered; 1 the feature list or GitHub could not be read, or, for
# `jobs` and `missing`, a wanted job is only in this checkout or the workflow's
# triggers could not be understood, with the reason on stderr; 2 usage error.
#
# Bash 3.2 compatible. Never `cd`.
set -uo pipefail

script_directory="${BASH_SOURCE[0]%/*}"
usage_line="usage: required-ci-checks.sh jobs --owner <owner> --repo <repo> [--pull-requests-into <branch>] | missing --owner <owner> --repo <repo> [--local-jobs] | offered --owner <owner> --repo <repo>"

usage_error() {
  echo "$usage_line" >&2
  exit 2
}

[ "$#" -gt 0 ] || usage_error
mode="$1"
shift
owner=''
repository=''
local_jobs=no
pull_request_base=''
features_file=.gaia/setup-features.json
while [ "$#" -gt 0 ]; do
  if [ "$1" = --local-jobs ] && [ "$mode" = missing ]; then
    local_jobs=yes
    shift
    continue
  fi
  [ "$#" -ge 2 ] || usage_error
  case "$1" in
    --owner) owner="$2" ;;
    --repo) repository="$2" ;;
    --pull-requests-into)
      { [ "$mode" = jobs ] && [ -n "$2" ]; } || usage_error
      pull_request_base="$2"
      features_file="$script_directory/../setup-features.json"
      ;;
    *) usage_error ;;
  esac
  shift 2
done
case "$mode" in
  jobs | missing | offered) { [ -n "$owner" ] && [ -n "$repository" ]; } || usage_error ;;
  *) usage_error ;;
esac

if ! default_branch="$(gh api "repos/$owner/$repository" --jq '.default_branch' 2>/dev/null)" || [ -z "$default_branch" ]; then
  echo "could not read the default branch of $owner/$repository" >&2
  exit 1
fi

# shellcheck disable=SC2034 # read by the sourced library
REPO="$owner/$repository"
DECLARED_REQUIRED=''
GREEN_BLOCKER=''
# shellcheck source=.gaia/scripts/pr-wait-merge-green-lib.sh
. "$script_directory/pr-wait-merge-green-lib.sh"

if [ "$mode" = offered ]; then
  if ! read_branch_rules "$default_branch"; then
    echo "could not read whether GitHub offers $owner/$repository required checks" >&2
    exit 1
  fi
  if [ "$RULES_ARE_UNAVAILABLE" = yes ]; then echo no; else echo yes; fi
  exit 0
fi

# An absent or empty array must fail, because an empty answer means nothing is
# missing: jq -e exits non-zero when it prints nothing.
if ! wanted_checks="$(jq -er '.features[] | select(.id == "required-ci-checks") | .checks[]' "$features_file" 2>/dev/null)"; then
  echo "could not read the required CI checks listed in .gaia/setup-features.json" >&2
  exit 1
fi

workflow_path=.github/workflows/tests.yml
workflow_branch="${pull_request_base:-$default_branch}"
# Without the option no ref is sent, and GitHub reads the default branch.
workflow_request=(-H 'Accept: application/vnd.github.raw' "repos/$owner/$repository/contents/$workflow_path")
[ -z "$pull_request_base" ] || workflow_request+=(--method GET -f "ref=$pull_request_base")
if [ "$local_jobs" = yes ]; then
  workflow="$(cat "$workflow_path" 2>/dev/null)" || workflow=''
elif ! workflow="$(gh api ${workflow_request[@]+"${workflow_request[@]}"} 2>&1)"; then
  # A branch without the workflow has none of the jobs; any other
  # failure leaves the jobs unknown.
  if ! grep -qF '(HTTP 404)' <<<"$workflow"; then
    echo "could not read $workflow_path on $workflow_branch of $owner/$repository" >&2
    exit 1
  fi
  workflow=''
fi

# print_jobs <workflow text>
print_jobs() {
  local check
  while IFS= read -r check; do
    if grep -qxF -- "    name: $check" <<<"$1"; then
      printf '%s\n' "$check"
    fi
  done <<<"$wanted_checks"
}

jobs="$(print_jobs "$workflow")"
# The caller takes a shorter or empty answer as final (it registers it, or says
# nothing is missing), so a job only this checkout has must not give one.
if [ "$local_jobs" = no ] && [ -z "$pull_request_base" ]; then
  local_only_jobs=''
  while IFS= read -r check; do
    if [ -n "$check" ] && ! grep -qxF -- "$check" <<<"$jobs"; then
      local_only_jobs="${local_only_jobs:+$local_only_jobs, }$check"
    fi
  done <<<"$(print_jobs "$(cat "$workflow_path" 2>/dev/null)")"
  if [ -n "$local_only_jobs" ]; then
    echo "this checkout has CI jobs in $workflow_path that $default_branch on GitHub lacks ($local_only_jobs): push or merge a job that is new, or update this checkout when the job was removed there, then run this again" >&2
    exit 1
  fi
fi

# A job of a workflow that never starts never reports. Without the option, a
# workflow with none of the jobs is a project's own, and its triggers are not
# GAIA's to judge.
if [ -n "$workflow" ] && { [ -n "$pull_request_base" ] || [ -n "$jobs" ]; }; then
  if ! runs_there="$("$script_directory/../cli/gaia" setup runs-on-pull-request --base "$workflow_branch" <<<"$workflow" 2>/dev/null)"; then
    reason="${runs_there#unknown: }"
    # A CLI that cannot run prints no answer, only why on stderr: ask again for that.
    case "$runs_there" in
      unknown:*) ;;
      *)
        reason="$("$script_directory/../cli/gaia" setup runs-on-pull-request --base "$workflow_branch" <<<"$workflow" 2>&1 >/dev/null)"
        reason=".gaia/cli/gaia could not run: ${reason%%$'\n'*}"
        ;;
    esac
    echo "could not tell whether $workflow_path on $workflow_branch runs for pull requests into it: $reason" >&2
    exit 1
  fi
  if [ "$runs_there" != yes ]; then
    jobs=''
    [ -n "$pull_request_base" ] ||
      echo "$workflow_path does not run for pull requests into $workflow_branch, so none of its jobs can be a required check there: under its \`pull_request:\` trigger, add $workflow_branch to the \`branches:\` list, or remove the pattern that matches it from \`branches-ignore:\`; with no \`pull_request:\` trigger, add one with \`branches: [$workflow_branch]\`" >&2
  fi
fi
if [ "$mode" = jobs ]; then
  [ -z "$jobs" ] || printf '%s\n' "$jobs"
  exit 0
fi

if ! read_declared_required "$default_branch"; then
  echo "$GREEN_BLOCKER" >&2
  exit 1
fi

[ -n "$jobs" ] || exit 0
jq -Rr --argjson required "$DECLARED_REQUIRED" 'select(. as $check | $required | index([$check]) | not)' <<<"$jobs"
