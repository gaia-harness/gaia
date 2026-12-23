#!/usr/bin/env bash
# shellcheck shell=bash
#
# required-ci-checks.sh: compare the checks GAIA wants required with the ones a
# project has. The wanted list is the `checks` array of the `required-ci-checks`
# entry in the setup feature list.
#
#   bash .gaia/scripts/required-ci-checks.sh jobs
#   bash .gaia/scripts/required-ci-checks.sh missing --owner <owner> --repo <repo>
#
# `jobs` prints each wanted check that this project's tests workflow has as a
# job, one per line. A check with no job never reports, so requiring it would
# block every pull request.
#
# `missing` prints the ones among them that the default branch does not require,
# through branch protection or a ruleset. No output means nothing is missing. It
# needs only read access to the repository, so it answers a non-admin too.
#
# Run it with the working directory at the project root. It writes nothing.
#
# Exit codes: 0 answered; 1 the feature list or GitHub could not be read, with
# the reason on stderr; 2 usage error.
#
# Bash 3.2 compatible. Never `cd`.
set -uo pipefail

script_directory="${BASH_SOURCE[0]%/*}"
usage_line="usage: required-ci-checks.sh jobs | missing --owner <owner> --repo <repo>"

usage_error() {
  echo "$usage_line" >&2
  exit 2
}

[ "$#" -gt 0 ] || usage_error
mode="$1"
shift
owner=''
repository=''
while [ "$#" -gt 0 ]; do
  [ "$#" -ge 2 ] || usage_error
  case "$1" in
    --owner) owner="$2" ;;
    --repo) repository="$2" ;;
    *) usage_error ;;
  esac
  shift 2
done
case "$mode" in
  jobs) ;;
  missing) { [ -n "$owner" ] && [ -n "$repository" ]; } || usage_error ;;
  *) usage_error ;;
esac

# An absent or empty array must fail, because an empty answer means nothing is
# missing: jq -e exits non-zero when it prints nothing.
if ! wanted_checks="$(jq -er '.features[] | select(.id == "required-ci-checks") | .checks[]' .gaia/setup-features.json 2>/dev/null)"; then
  echo "could not read the required CI checks listed in .gaia/setup-features.json" >&2
  exit 1
fi

print_jobs() {
  local check
  while IFS= read -r check; do
    if grep -qxF -- "    name: $check" .github/workflows/tests.yml 2>/dev/null; then
      printf '%s\n' "$check"
    fi
  done <<<"$wanted_checks"
}

if [ "$mode" = jobs ]; then
  print_jobs
  exit 0
fi

# shellcheck disable=SC2034 # read by the sourced library
REPO="$owner/$repository"
DECLARED_REQUIRED=''
GREEN_BLOCKER=''
# shellcheck source=.gaia/scripts/pr-wait-merge-green-lib.sh
. "$script_directory/pr-wait-merge-green-lib.sh"

if ! default_branch="$(gh api "repos/$owner/$repository" --jq '.default_branch' 2>/dev/null)" || [ -z "$default_branch" ]; then
  echo "could not read the default branch of $owner/$repository" >&2
  exit 1
fi
if ! resolve_declared_required "$default_branch"; then
  echo "$GREEN_BLOCKER" >&2
  exit 1
fi

print_jobs | jq -Rr --argjson required "$DECLARED_REQUIRED" 'select(. as $check | $required | index([$check]) | not)'
