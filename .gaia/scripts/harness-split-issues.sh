#!/usr/bin/env bash
#
# harness-split-issues.sh: keep one open tech-debt split issue for each existing
# harness code file over the line limit that a change grew, and for each file,
# new or a test included, that a change left over a limit under an exemption
# comment. Any other test file gets no issue: it warns or fails only in its own
# pull request. Neither does any other file new since --base, which is printed
# instead: a base that spans several merges can call a file new that a later one
# grew.
#
# It runs the authoring.harness rules in
# .gaia/cli/src/fitness/rules/line-limit.ts against --base, then passes every
# file named under one of `issue_rules` below to file-tech-debt.sh,
# whose dedup key (member line-limit, class holistic/unclassified, the file's
# path, line 1) makes the issue one per file.
# It files with --key-only, so a keyless issue citing the file (one covering
# several files, say) is never taken as the file's own. A new issue gets the highest open x.y.z milestone. A new or matched issue
# gets its `**Line count:**` body line set to the file's current length at this
# commit, appended when the body has none.
#
# One file can end with two split issues (one filed by hand beside this run's),
# so after each filed or matched outcome the open issues debt-dedup.sh matches
# to the file by key are listed: the lowest-numbered one is kept and gets the
# line count, and every other has its key lines removed and is closed as a
# duplicate, so the dedup check never reads it as a declined finding.
#
# Run it from a checkout of the default branch: file-tech-debt.sh refuses a
# site in the diff of the tree holding it, and on the default branch that diff
# is empty.
#
# Usage:
#   harness-split-issues.sh --base <rev> [--repo <owner/name>]
#
#   --base  the commit to measure growth from: the default branch's previous
#           head.
#   --repo  defaults to the current repository.
#
# GAIA_CLI overrides the fitness CLI (default .gaia/cli/gaia) for tests.
#
# Prints one line per file: `filed <n> <path>`, `matched <n> <path>` or
# `skipped (new since <base>) <path>`.
# Exit 0 when every file ended filed, matched or skipped, 1 when any did not
# (the filer's own outcome is printed), a milestone, line-count or duplicate
# reconcile step failed (each file is still reached), or the fitness
# check produced no report, 2 on a usage error.

set -euo pipefail

script_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
filer="$script_directory/file-tech-debt.sh"
dedup="$script_directory/debt-dedup.sh"
gaia_cli="${GAIA_CLI:-.gaia/cli/gaia}"
# shellcheck source=/dev/null
. "$script_directory/debt-list-lib.sh"

die_usage() {
  printf 'harness-split-issues.sh: %s\n' "$1" >&2
  exit 2
}

base=""
repo=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --base)
      [ "$#" -ge 2 ] || die_usage "--base needs a value"
      base="$2"
      shift 2
      ;;
    --repo)
      [ "$#" -ge 2 ] || die_usage "--repo needs a value"
      repo="$2"
      shift 2
      ;;
    *) die_usage "unknown argument: $1" ;;
  esac
done
[ -n "$base" ] || die_usage "--base is required"
if [ -z "$repo" ]; then
  repo="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"
fi

# The rules whose files get an issue.
issue_rules='["authoring.harness.exempt", "authoring.harness.growth", "authoring.harness.max-lines", "authoring.harness.tests.exempt"]'

work_directory="$(mktemp -d)"
trap 'rm -rf "$work_directory"' EXIT

# The rules exit non-zero on a growth error; the report is still whole, so the
# status is not the signal. A report without a findings array is.
report="$work_directory/report.json"
"$gaia_cli" fitness check --json --scope all --only authoring.harness --base "$base" >"$report" || true
if ! jq -e '.findings | type == "array"' "$report" >/dev/null 2>&1; then
  printf 'harness-split-issues.sh: the fitness check produced no report\n' >&2
  cat "$report" >&2
  exit 1
fi

jq -r --arg base "$base" '[.findings[] | select(.rule_id == "authoring.harness.new-file") | .file] | unique[] | "skipped (new since \($base)) \(.)"' "$report"

# highest_open_milestone <path>: empty when there is no x.y.z milestone or the
# read fails, which it reports: the issue then gets none, and the run goes on to
# its line count and the next file.
highest_open_milestone() {
  local titles
  if ! titles="$(gh api "repos/$repo/milestones?state=open&per_page=100" --jq '.[].title')"; then
    printf 'harness-split-issues.sh: could not read milestones; %s filed without one\n' "$1" >&2
    return 0
  fi
  printf '%s\n' "$titles" |
    grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1 || true
}

# set_line_count <issue> <path>: replaces or appends the issue body's line-count line.
set_line_count() {
  local issue="$1" path="$2" line_count commit body_file
  # Newline characters, as the fitness rule counts lines, but with any
  # exemption comment included.
  line_count="$(tr -cd '\n' <"$path" | wc -c | tr -d ' ')" || return 1
  commit="$(git rev-parse --short HEAD)" || return 1
  body_file="$work_directory/body-$issue.md"
  gh issue view "$issue" --repo "$repo" --json body --jq .body >"$body_file" || return 1
  LINE_COUNT_LINE="**Line count:** \`$path\` is $line_count lines at $commit." \
    awk 'BEGIN { replacement = ENVIRON["LINE_COUNT_LINE"] }
      /^\*\*Line count:\*\*/ { print replacement; replaced = 1; next }
      { print }
      END { if (!replaced) { print ""; print replacement } }' "$body_file" >"$body_file.new" || return 1
  gh issue edit "$issue" --repo "$repo" --body-file "$body_file.new" >/dev/null || return 1
}

# keyed_issues <path>: prints each open issue in open.json that debt-dedup.sh
# matches to <path>:1 by key. The check names one match per call, so each is
# taken out of the list before the next call.
keyed_issues() {
  local path="$1" unmatched="$work_directory/unmatched.json" verdict code number
  cp "$work_directory/open.json" "$unmatched" || return 1
  printf '[]\n' >"$work_directory/closed.json"
  while :; do
    code=0
    verdict="$(bash "$dedup" --path "$path" --line 1 --open-json "$unmatched" \
      --closed-json "$work_directory/closed.json")" || code=$?
    [ "$code" -le 1 ] || return 1
    [ "$(jq -r .source <<<"$verdict")" = key ] || return 0
    number="$(jq -r .number <<<"$verdict")"
    printf '%s\n' "$number"
    jq --argjson number "$number" 'map(select(.number != $number))' "$unmatched" >"$unmatched.next" || return 1
    mv "$unmatched.next" "$unmatched" || return 1
  done
}

# close_duplicates <path> <filed>: sets `survivor` to the lowest-numbered open
# issue keyed to the path (empty when none is) and closes the rest. <filed> is
# the issue this run created, which the list may not show yet.
survivor=""
close_duplicates() {
  local path="$1" filed="$2" numbers duplicate body_file
  survivor=""
  gaia_debt_list_read "$repo" open "$work_directory/open.json" || return 1
  numbers="$(keyed_issues "$path")" || return 1
  numbers="$(printf '%s\n' "$numbers" "$filed" | sed '/^$/d' | sort -nu)"
  for duplicate in $numbers; do
    if [ -z "$survivor" ]; then
      survivor="$duplicate"
      continue
    fi
    # The keys go before the close: a closed not-planned issue still carrying
    # one reads as a declined finding. All of them, since dedup reads whichever
    # comes first.
    body_file="$work_directory/duplicate-$duplicate.md"
    gh issue view "$duplicate" --repo "$repo" --json body --jq .body >"$body_file" || return 1
    grep -vF -- '<!-- gaia-debt-key:' "$body_file" >"$body_file.new" || [ "$?" -eq 1 ] || return 1
    gh issue edit "$duplicate" --repo "$repo" --body-file "$body_file.new" >/dev/null || return 1
    if ! gh issue close "$duplicate" --repo "$repo" --reason "not planned" \
      --comment "duplicate of #$survivor" >/dev/null; then
      # An open issue with no key is never reconciled again, so put them back.
      gh issue edit "$duplicate" --repo "$repo" --body-file "$body_file" >/dev/null || true
      return 1
    fi
  done
}

status=0
milestone=""
while IFS= read -r path; do
  [ -n "$path" ] || continue
  # The rule's message for a file over ESLint's limit alone opens this way.
  is_lint_only="$(jq --argjson rules "$issue_rules" --arg path "$path" '[.findings[]
    | select(.file == $path and (.rule_id | IN($rules[])))
    | .message // "" | startswith("The file is over ESLint")] | any' "$report")"
  finding="$work_directory/finding.json"
  jq -n --arg path "$path" --argjson is_lint_only "$is_lint_only" '
  (if $is_lint_only then "ESLint\u0027s max-lines limit" else "the harness line limit" end) as $limit
  | {
    member: "line-limit",
    finding_class: "holistic/unclassified",
    path: $path,
    line: 1,
    severity: "minor",
    security: false,
    title: "Split \($path) under \($limit)",
    failure_mode: "\($path) is over \($limit), so each change to it is harder to review and audit.",
    suggested_fix: "Split it along its seams into files within that limit. When a comment naming gaia-line-limit exempts it, remove that comment in the same change.",
    grade: "medium",
    footprint: "narrow",
    audience: "maintainer"
  }' >"$finding"
  outcome="$(bash "$filer" file --finding "$finding" --outcome-file "$work_directory/outcomes.jsonl" --repo "$repo" --key-only)" || true
  filed=""
  case "$outcome" in
    "filed "*)
      issue="${outcome#filed }"
      filed="$issue"
      [ -n "$milestone" ] || milestone="$(highest_open_milestone "$path")"
      if [ -n "$milestone" ] && ! gh issue edit "$issue" --repo "$repo" --milestone "$milestone" >/dev/null; then
        printf 'harness-split-issues.sh: %s: could not set the milestone on #%s\n' "$path" "$issue" >&2
        status=1
      fi
      ;;
    "matched "*) issue="${outcome#matched }" ;;
    *)
      printf 'harness-split-issues.sh: %s: %s\n' "$path" "${outcome:-no outcome}" >&2
      status=1
      continue
      ;;
  esac
  if ! close_duplicates "$path" "$filed"; then
    printf 'harness-split-issues.sh: %s: could not reconcile duplicate split issues\n' "$path" >&2
    status=1
  fi
  if [ -n "$survivor" ] && [ "$survivor" != "$issue" ]; then
    issue="$survivor"
    outcome="matched $survivor"
  fi
  if ! set_line_count "$issue" "$path"; then
    printf 'harness-split-issues.sh: %s: could not set the line count on #%s\n' "$path" "$issue" >&2
    status=1
  fi
  printf '%s %s\n' "$outcome" "$path"
done < <(jq -r --argjson rules "$issue_rules" '.findings[] | select(.rule_id | IN($rules[])) | .file' "$report" | sort -u)

exit "$status"
