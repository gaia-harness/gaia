#!/usr/bin/env bash
# Writes the advisory findings `pnpm audit` reports for the current directory's
# tree to the given file, sorted, and only when the audit answered. One line per
# finding path, tab-separated: advisory id (GHSA id, else pnpm id), installed
# version, dependency path. A finding whose path list is truncated also gets a
# `truncated<TAB>package<TAB>advisory id<TAB>installed version` line.
#
# The update-deps override audit diffs two of these sets to decide whether
# removing an override reintroduced a finding. Ids alone are not enough: an
# advisory already open on one path hides the same advisory coming back on
# another. An audit that errored (offline, rate limit, registry outage) must
# never read as an empty set: against an empty baseline no finding is ever
# "introduced", and every security-floor override would be deleted as obsolete.
#
# Usage: bash .gaia/scripts/override-audit-advisory-ids.sh <output-file>
#
# Exit 0: the audit answered; the file holds its lines (empty when there are no
#   advisories).
# Exit 1: the audit did not answer, or an advisory's findings could not be read;
#   the file is left empty and one stderr line names the reason. The caller
#   treats the set as unknown, never as empty.
# Exit 2: usage error, jq is missing, or the output file or its temporary
#   files cannot be written.
#
# pnpm leaves advisories below the configured `auditLevel` out of the JSON, so
# the capture asks for every level.
#
# `pnpm audit` exits non-zero whenever an advisory is open, so its exit status
# says nothing about whether it answered; the JSON shape is the only signal.
# A future pnpm that reports advisories under another key reads as not
# answered, which retains overrides rather than deleting them.
set -uo pipefail

output_file="${1-}"
if [ -z "$output_file" ]; then
  echo "usage: override-audit-advisory-ids.sh <output-file>" >&2
  exit 2
fi
if ! command -v jq >/dev/null 2>&1; then
  echo "override-audit-advisory-ids: jq is required" >&2
  exit 2
fi

: >"$output_file" || exit 2

raw_json="$(mktemp "${output_file}.raw.XXXXXX")" || exit 2
raw_stderr="$(mktemp "${output_file}.err.XXXXXX")" || {
  rm -f "$raw_json"
  exit 2
}
trap 'rm -f "$raw_json" "$raw_stderr"' EXIT

pnpm audit --json --audit-level info >"$raw_json" 2>"$raw_stderr"

# pnpm caps the paths it lists for one finding (`MAX_PATHS_PER_FINDING` in its
# `audit.rs`), so a list that long may hide a path.
paths_cap=100

# Every advisory must yield at least one line: one with no readable finding
# would drop out of the set and read as absent.
# shellcheck disable=SC2016 # $names below are jq variables
findings_filter='
  def list: if type == "array" and length > 0 then . else error("unreadable") end;
  def text: if type == "string" and length > 0 then . else error("unreadable") end;
  .advisories | to_entries[]
  | ((.value.github_advisory_id | select(. != "")) // .key) as $id
  | .value as $advisory
  | $advisory.findings | list[]
  | (.version | text) as $version
  | (.paths | list) as $paths
  | ($paths[] | "\($id)\t\($version)\t\(text)"),
    (if ($paths | length) >= $cap
     then "truncated\t\($advisory.module_name | text)\t\($id)\t\($version)"
     else empty end)
'

if jq -e '.advisories | type == "object"' "$raw_json" >/dev/null 2>&1; then
  if jq -r --argjson cap "$paths_cap" "$findings_filter" "$raw_json" 2>/dev/null |
    LC_ALL=C sort -u >"$output_file"; then
    exit 0
  fi
  : >"$output_file"
  echo "pnpm audit did not answer: its advisory findings could not be read" >&2
  exit 1
fi

reason="$(jq -r '.error.message // empty' "$raw_json" 2>/dev/null | head -n 1)"
[ -n "$reason" ] || reason="$(grep -m 1 . "$raw_stderr")"
[ -n "$reason" ] || reason="pnpm audit produced no JSON"
echo "pnpm audit did not answer: ${reason}" >&2
exit 1
