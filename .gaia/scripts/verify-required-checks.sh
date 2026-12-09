#!/usr/bin/env bash
# verify-required-checks.sh: detect drift between the checks this repo
# deliberately requires to merge and the live GitHub ruleset's
# required_status_checks list (#807). The ruleset lives GitHub-side and can
# drift silently: a check can report red without blocking a merge if it was
# never added to the ruleset, or can quietly stop blocking if removed from
# it. This script makes that drift visible; it never writes to the live
# ruleset -- registering a required check stays a deliberate, maintainer-run
# step.
#
# Usage:
#   verify-required-checks.sh [--repo <owner/name>] [--branch <branch>]
#                              [--ruleset-contexts <file-or-->]
#
#   --repo               defaults to `gh repo view --json nameWithOwner`.
#   --branch             defaults to the remote HEAD branch, else `main`.
#   --ruleset-contexts   test injection: read live-required contexts from
#                        this file (one context per line) instead of
#                        calling `gh api`. `-` reads stdin.
#
# Exit codes:
#   0  every declared-required context is confirmed in the live ruleset.
#   1  at least one declared-required context is missing from the live
#      ruleset, the exact drift class #807 exists to catch.
#   2  usage error, or the live ruleset could not be read (gh api failed).
#
# DO NOT add `set -e` (matches audit-noop-detect.sh): the missing-context
# loop below relies on grep/comparison exit status without aborting the script.
set -uo pipefail

# The checks this repo has deliberately decided must block a merge. Keep
# this list and its rationale comments in sync with any future decision to
# promote or demote a check; that decision is what this script exists to
# guard, not to make on its own.
REQUIRED_CONTEXTS=(
  "GAIA-Audit"                        # custom status posted locally by the PR Merge Workflow
  "Audit CI Tests"                    # .github/workflows/audit-ci-tests.yml
  "Run Chromatic"                     # .github/workflows/chromatic.yml
  "Vitest and Playwright"             # .github/workflows/tests.yml
  "Vitest (.gaia/cli)"                # .github/workflows/cli-tests.yml; its
                                      # reproducibility step is the only
                                      # PRE-MERGE gate on the committed CLI
                                      # bundles and templates. release.yml
                                      # repeats it at tag push, too late to stop
                                      # the merge, and a stale bundle silently
                                      # disarms /gaia-release until then
  "Shellcheck and bats"               # .github/workflows/tests.yml; lints the
                                      # shell a pull request changes and runs
                                      # the bats suite when shell changed, so
                                      # a shell defect cannot merge on a red
                                      # check that never blocked
  "Shellcheck (tracked *.sh + *.bats)"
                                      # .github/workflows/shell-lint.yml; the
                                      # style-level gate over *.sh, which the
                                      # warning-level job above does not reach
  "Value sets"                        # .github/workflows/tests.yml; runs on
                                      # every pull request with no filter, so
                                      # a duplicate value set cannot merge
                                      # through a change no other job runs on
)

repo=""
branch=""
ruleset_contexts_source=""

while [ $# -gt 0 ]; do
  case "$1" in
    --repo|--branch|--ruleset-contexts)
      if [ $# -lt 2 ]; then
        echo "verify-required-checks: $1 needs a value" >&2
        exit 2
      fi
      case "$1" in
        --repo)             repo="$2" ;;
        --branch)           branch="$2" ;;
        --ruleset-contexts) ruleset_contexts_source="$2" ;;
      esac
      shift 2
      ;;
    *)
      echo "verify-required-checks: unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

if [ -z "$repo" ]; then
  repo=$(gh repo view --json nameWithOwner --jq '.nameWithOwner' 2>/dev/null || true)
fi
if [ -z "$repo" ]; then
  echo "verify-required-checks: could not resolve repo (pass --repo)" >&2
  exit 2
fi

if [ -z "$branch" ]; then
  branch=$(git symbolic-ref --quiet refs/remotes/origin/HEAD 2>/dev/null | sed 's#^refs/remotes/origin/##')
  [ -n "$branch" ] || branch="main"
fi

if [ -n "$ruleset_contexts_source" ]; then
  if [ "$ruleset_contexts_source" = "-" ]; then
    ruleset_contexts=$(cat)
  else
    ruleset_contexts=$(cat "$ruleset_contexts_source")
  fi
else
  if ! ruleset_contexts=$(gh api "repos/${repo}/rules/branches/${branch}" \
    --jq '.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[]?.context' \
    2>/dev/null); then
    echo "verify-required-checks: could not read the live ruleset for ${repo} branch ${branch} (gh api failed: auth, token, rate limit, network, or outage). Refusing to report drift from data gh could not supply." >&2
    exit 2
  fi
fi

missing=()
for context in ${REQUIRED_CONTEXTS[@]+"${REQUIRED_CONTEXTS[@]}"}; do
  if ! grep -qxF -- "$context" <<<"$ruleset_contexts"; then
    missing+=("$context")
  fi
done

if [ "${#missing[@]}" -gt 0 ]; then
  echo "MISSING from the live ruleset's required_status_checks (declared required in-repo, not enforced live):"
  printf '  - %s\n' ${missing[@]+"${missing[@]}"}
fi

if [ "${#missing[@]}" -gt 0 ]; then
  exit 1
fi

echo "verify-required-checks: all declared-required contexts confirmed in the live ruleset."
exit 0
