#!/usr/bin/env bash
# shellcheck shell=bash
#
# teammate-approval.sh: read and change whether GitHub requires an approving
# review before a merge into the default branch. Only
# .claude/skills/gaia/references/setup/merge-approval.md runs it.
#
#   bash .gaia/scripts/teammate-approval.sh <status|require|queued|release> --owner <owner> --repo <repo>
#
# `status` changes nothing and prints one of:
#   unavailable  the repository's GitHub plan has no branch protection for it
#   no-rule      the default branch has no protection rule
#   rule <n>     its rule requires <n> approvals, 0 when it has no review section
# followed by `ruleset <n>` when a ruleset requires <n> approvals, 1 or more.
#
# `require` makes the protection rule require one approval, and drop it when the
# changes in the pull request differ from what was approved. It prints `required`.
# It changes nothing and prints `kept <n>` when the rule or a ruleset already
# requires one or more, and `unavailable` or `no-rule` as `status` does.
#
# `queued` prints `#<number> <title>` for each open pull request into the default
# branch with a queued merge. When the approval is no longer required, GitHub
# merges such a pull request at once if nothing else holds it.
#
# `release` sets a rule that requires one approval back to none and prints
# `released`. It leaves a higher count, which an admin chose, and prints
# `kept <n>`. With nothing to lower it prints `nothing`. `ruleset <n>` follows
# when a ruleset still requires approvals: only the protection rule is changed.
#
# It changes one section of the rule and never sends the whole rule, which would
# replace every other setting on it. Reading the rule needs a repository admin.
#
# Exit codes: 0 answered; 1 GitHub could not be read or refused the change, with
# the reason on stderr and no answer on stdout; 2 usage error.
#
# Bash 3.2 compatible. Never `cd`.
set -uo pipefail

usage_error() {
  echo "usage: teammate-approval.sh <status|require|queued|release> --owner <owner> --repo <repo>" >&2
  exit 2
}

fail() {
  echo "$1" >&2
  exit 1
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
case "$mode" in status | require | queued | release) ;; *) usage_error ;; esac
{ [ -n "$owner" ] && [ -n "$repository" ]; } || usage_error

endpoint="repos/$owner/$repository"
default_branch="$(gh api "$endpoint" --jq '.default_branch' 2>/dev/null)" && [ -n "$default_branch" ] ||
  fail "could not read the default branch of $owner/$repository"
protection_endpoint="$endpoint/branches/$default_branch/protection"

# An incomplete list must not read as complete: the person decides by it.
if [ "$mode" = queued ]; then
  list_limit=1000
  pull_requests="$(gh pr list --repo "$owner/$repository" --state open --base "$default_branch" --limit "$list_limit" --json number,title,autoMergeRequest 2>/dev/null)" &&
    open_count="$(jq -er 'arrays | length' <<<"$pull_requests" 2>/dev/null)" ||
    fail "could not read the pull requests with a queued merge"
  [ "$open_count" -lt "$list_limit" ] || fail "$list_limit or more open pull requests, so the ones with a queued merge could not all be read"
  jq -r '.[] | select(.autoMergeRequest != null) | "#\(.number) \(.title)"' <<<"$pull_requests"
  exit 0
fi

# Sets rule_state to `unavailable`, `no-rule` or `rule`, rule_count, and
# ruleset_count, 0 when no ruleset requires a review.
read_state() {
  local offered answer
  rule_state=''
  rule_count=0
  ruleset_count=0
  offered="$(bash "${BASH_SOURCE[0]%/*}/required-ci-checks.sh" offered --owner "$owner" --repo "$repository")" || exit 1
  if [ "$offered" = no ]; then
    rule_state=unavailable
    return 0
  fi
  ruleset_count="$(gh api "$endpoint/rules/branches/$default_branch?per_page=100" \
    --jq '[.[] | select(.type == "pull_request") | .parameters.required_approving_review_count // 0] | max // 0' 2>/dev/null)" ||
    fail "could not read the rulesets on $default_branch"
  if answer="$(gh api "$protection_endpoint" 2>&1)"; then
    rule_state=rule
    rule_count="$(jq -er '.required_pull_request_reviews.required_approving_review_count // 0' <<<"$answer" 2>/dev/null)" ||
      fail "could not read the protection rule on $default_branch"
  elif grep -qF 'Branch not protected' <<<"$answer"; then
    rule_state=no-rule
  else
    fail "could not read the protection rule on $default_branch"
  fi
  case "$rule_count$ruleset_count" in
    *[!0-9]* | '') fail "could not read how many approvals $default_branch requires" ;;
  esac
}

print_ruleset() {
  [ "$ruleset_count" -eq 0 ] || echo "ruleset $ruleset_count"
}

# change_reviews <JSON body> <count>: change only the review section, and read
# the count GitHub answers with.
change_reviews() {
  local count
  count="$(gh api -X PATCH "$protection_endpoint/required_pull_request_reviews" --input - --jq '.required_approving_review_count' <<<"$1")" &&
    [ "$count" = "$2" ] || fail "GitHub did not change the protection rule on $default_branch"
}

read_state
case "$mode" in
  status)
    case "$rule_state" in
      rule) echo "rule $rule_count" ;;
      *) echo "$rule_state" ;;
    esac
    print_ruleset
    ;;
  require)
    if [ "$rule_count" -gt 0 ] || [ "$ruleset_count" -gt 0 ]; then
      if [ "$rule_count" -ge "$ruleset_count" ]; then echo "kept $rule_count"; else echo "kept $ruleset_count"; fi
    elif [ "$rule_state" != rule ]; then
      echo "$rule_state"
    else
      change_reviews '{"required_approving_review_count": 1, "dismiss_stale_reviews": true}' 1
      echo required
    fi
    ;;
  release)
    if [ "$rule_count" -gt 1 ]; then
      echo "kept $rule_count"
    elif [ "$rule_count" -eq 1 ]; then
      change_reviews '{"required_approving_review_count": 0}' 0
      echo released
    else
      echo nothing
    fi
    print_ruleset
    ;;
esac
