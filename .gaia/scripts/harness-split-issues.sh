#!/usr/bin/env bash
#
# harness-split-issues.sh: keep one open tech-debt split issue for each harness
# code file over the line limit that a change added or grew.
#
# It runs the authoring.harness rules in
# .gaia/cli/src/fitness/rules/line-limit.ts against --base, then passes every
# file they name to file-tech-debt.sh, whose dedup key (member line-limit, class
# holistic/unclassified, the file's path, line 1) makes the issue one per file.
# A new issue gets the highest open x.y.z milestone. A new or matched issue
# gets its `**Line count:**` body line set to the file's current length at this
# commit, appended when the body has none.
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
# Prints one line per file: `filed <n> <path>` or `matched <n> <path>`.
# Exit 0 when every file ended filed or matched, 1 when any did not (the
# filer's own outcome is printed) or the fitness check produced no report, 2
# on a usage error.

set -euo pipefail

script_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
filer="$script_directory/file-tech-debt.sh"
gaia_cli="${GAIA_CLI:-.gaia/cli/gaia}"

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
  line_count="$(awk 'END { print NR }' "$path")"
  commit="$(git rev-parse --short HEAD)"
  body_file="$work_directory/body-$issue.md"
  gh issue view "$issue" --repo "$repo" --json body --jq .body >"$body_file"
  LINE_COUNT_LINE="**Line count:** \`$path\` is $line_count lines at $commit." \
    awk 'BEGIN { replacement = ENVIRON["LINE_COUNT_LINE"] }
      /^\*\*Line count:\*\*/ { print replacement; replaced = 1; next }
      { print }
      END { if (!replaced) { print ""; print replacement } }' "$body_file" >"$body_file.new"
  gh issue edit "$issue" --repo "$repo" --body-file "$body_file.new" >/dev/null
}

status=0
milestone=""
while IFS= read -r path; do
  [ -n "$path" ] || continue
  finding="$work_directory/finding.json"
  jq -n --arg path "$path" '{
    member: "line-limit",
    finding_class: "holistic/unclassified",
    path: $path,
    line: 1,
    severity: "minor",
    security: false,
    title: "Split \($path) under the harness line limit",
    failure_mode: "\($path) is over the line limit for harness code, so each change to it is harder to review and audit.",
    suggested_fix: "Split it along its seams into files at or under the limit.",
    grade: "medium",
    footprint: "narrow",
    audience: "maintainer"
  }' >"$finding"
  outcome="$(bash "$filer" file --finding "$finding" --outcome-file "$work_directory/outcomes.jsonl" --repo "$repo")" || true
  case "$outcome" in
    "filed "*)
      issue="${outcome#filed }"
      [ -n "$milestone" ] || milestone="$(highest_open_milestone "$path")"
      if [ -n "$milestone" ]; then
        gh issue edit "$issue" --repo "$repo" --milestone "$milestone" >/dev/null
      fi
      ;;
    "matched "*) issue="${outcome#matched }" ;;
    *)
      printf 'harness-split-issues.sh: %s: %s\n' "$path" "${outcome:-no outcome}" >&2
      status=1
      continue
      ;;
  esac
  set_line_count "$issue" "$path"
  printf '%s %s\n' "$outcome" "$path"
done < <(jq -r '.findings[] | select(.rule_id | startswith("authoring.harness.")) | .file' "$report" | sort -u)

exit "$status"
