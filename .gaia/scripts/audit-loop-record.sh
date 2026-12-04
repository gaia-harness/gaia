#!/usr/bin/env bash
# audit-loop-record.sh: publish the PR body's `## Audit rounds` section.
#
#   audit-loop-record.sh --pr <N> [--repo <owner/name>]
#       --values-json <file|->
#       [--body-in <file> --body-out <file>]
#
# The one deterministic writer of the marker-delimited section below, used by
# the audit loop unit at each round end.
# Branch state is local and gitignored; the PR body is the published,
# cross-machine record of how many audit rounds a PR took. Publication only:
# nothing reads the section back to grant a round or set a count, so a
# hand-edited section is simply replaced by the computed one on the next write.
#
# The section (members sorted by name, each count the number of distinct
# audited trees the member was dispatched on):
#
#   <!-- gaia:audit-rounds:start -->
#   ## Audit rounds
#
#   Total rounds: <int>; per member: <member> <int>, <member> <int>; light reviews: <member> <int>, <member> <int>; quick review, no full member: <member>, <member>; human grants: <int>; budget grants: <int>; automatic grants: <int>.
#   <!-- gaia:audit-rounds:end -->
#
# The block is rewritten in place between the markers and appended after one
# blank line when absent; every byte outside the markers is preserved, and
# another audit-written section found between them moves above the start marker. With no
# member counts the per-member list reads `none`. The `light reviews:` clause
# lists each member's light reviews (a review that clears or escalates and
# never counts as a round) and is left out whole when there are none. The
# `quick review, no full member:` clause names each member cleared by a quick
# review alone, never a member that also has a full round, and is left out whole
# when there are none.
#
# Values: `--values-json` takes {"total":n,"members":{"code-audit-x":n},
# "grants":g} (the shape `audit-loop-eval.sh record-values` prints; `-` reads
# stdin), plus optional "light" and "quick" objects ({"code-audit-x":n}) of
# per-member review counts. Integers must be non-negative, member names
# `code-audit-[a-z0-9-]+` (light and quick names included), no extra keys.
# Values without `light` or `quick`, or with one empty or all zero, render the
# line without that clause. An optional `budget_grants` integer, the units the
# autonomy budget answered, renders as `budget grants:` and reads 0 when
# absent; `grants` counts human grants only. An optional `automatic_grants`
# integer, the units the bound hook admitted on its own, renders as
# `automatic grants:` right after it and reads 0 when absent.
#
# `review` (optional, the object `audit-code-review-record.sh publish-values`
# prints) appends one code-review clause after the grants count and is left out
# whole when absent. It has no free-text field: outcome and reason come from
# closed lists, the rest are integers, a decimal cost, or strings matching a
# fixed pattern, so anything else is exit 2 and no review text can reach the
# section. A `not run` or `not needed` clause shows its outcome, reason and cost
# only; counts appear only with `ran`, and `ran, no findings` shows its denials.
#
# The body is read with `gh pr view` and written with
# `gh pr edit --body-file <temp>`; it never travels on a command line. The
# offline pair `--body-in`/`--body-out` (both or neither) replaces both gh
# calls, which is what the tests use.
#
# Refuses (exit 1, nothing written) on more than one start or end marker, one
# without the other, the end before the start, a marker not alone on its line,
# or a marker inside a fenced code block (a fence opens on a line starting with
# three backticks or three tildes, up to three leading spaces allowed).
#
# `--list-review-reasons` prints the closed list of review reasons, one per line,
# and exits before any other requirement. A published review outcome carries only
# one of these, so free text from a review can never reach a pull request body;
# audit-code-review-record.sh refuses any reason this flag does not print.
#
# Exit: 0 written, 1 refusal / gh or jq failure, 2 usage or invalid input.
# bash 3.2 and BWK awk safe; never changes directory.
set -eu

case "${BASH_SOURCE[0]}" in
  */*) _record_directory="${BASH_SOURCE[0]%/*}" ;;
  *) _record_directory="." ;;
esac
# shellcheck source=/dev/null
. "$_record_directory/pr-body-sections-lib.sh"

START_MARKER='<!-- gaia:audit-rounds:start -->'
END_MARKER='<!-- gaia:audit-rounds:end -->'

REVIEW_REASONS='no record
unreadable record
audit already under way
branch predates the review
below version floor
fork or unanswered fork check
base unresolved
launch failed
timed out
nonzero exit
error result
not the built-in
unusable result
not logged in
review moved the tree
interrupted
target unproven
timeout unmeasured
child isolation unproven
release branch
quick review cleared'

die_usage() {
  printf 'audit-loop-record: %s\n' "$1" >&2
  exit 2
}

die_fail() {
  printf 'audit-loop-record: %s\n' "$1" >&2
  exit 1
}

PR=""
REPO=""
VALUES_SOURCE=""
BODY_INPUT=""
BODY_OUTPUT=""

while [ $# -gt 0 ]; do
  case "$1" in
    --list-review-reasons)
      printf '%s\n' "$REVIEW_REASONS"
      exit 0
      ;;
    --pr|--repo|--values-json|--body-in|--body-out)
      [ $# -ge 2 ] || die_usage "$1 needs a value"
      case "$1" in
        --pr) PR="$2" ;;
        --repo) REPO="$2" ;;
        --values-json) VALUES_SOURCE="$2" ;;
        --body-in) BODY_INPUT="$2" ;;
        --body-out) BODY_OUTPUT="$2" ;;
      esac
      shift 2
      ;;
    *)
      die_usage "unknown argument: $1"
      ;;
  esac
done

printf '%s' "$PR" | grep -Eq '^[1-9][0-9]{0,9}$' || die_usage "--pr must be a positive integer"
if [ -n "$REPO" ]; then
  printf '%s' "$REPO" | grep -Eq '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$' \
    || die_usage "--repo must be <owner>/<name>"
fi

if [ -z "$VALUES_SOURCE" ]; then
  die_usage "--values-json is required"
fi
if { [ -n "$BODY_INPUT" ] && [ -z "$BODY_OUTPUT" ]; } || { [ -z "$BODY_INPUT" ] && [ -n "$BODY_OUTPUT" ]; }; then
  die_usage "--body-in and --body-out go together"
fi

command -v jq >/dev/null 2>&1 || die_fail "jq is required"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

require_gh() {
  command -v gh >/dev/null 2>&1 || die_fail "gh is required"
}

# ---------------------------------------------------------------------------
# Values
# ---------------------------------------------------------------------------

if [ "$VALUES_SOURCE" = "-" ]; then
  cat > "$WORK/values.json"
else
  [ -f "$VALUES_SOURCE" ] || die_usage "--values-json file not found: $VALUES_SOURCE"
  cp "$VALUES_SOURCE" "$WORK/values.json"
fi

# \A and \z, not ^ and $: jq's regex engine reads ^ and $ as line anchors, so a
# name with an embedded newline would pass the anchored form.
if ! jq -e '
    def uint: type == "number" and . >= 0 and . == floor and . < 1000000000;
    type == "object"
    and ((keys - ["total", "members", "grants", "budget_grants", "automatic_grants", "light", "quick", "review"]) | length) == 0
    and (.total | uint)
    and (.grants | uint)
    and ((has("budget_grants") | not) or (.budget_grants | uint))
    and ((has("automatic_grants") | not) or (.automatic_grants | uint))
    and (.members | type) == "object"
    and (.members | to_entries | all(.key | test("\\Acode-audit-[a-z0-9-]+\\z")))
    and (.members | to_entries | all(.value | uint))
    and ((has("light") | not)
      or ((.light | type) == "object"
        and (.light | to_entries | all(.key | test("\\Acode-audit-[a-z0-9-]+\\z")))
        and (.light | to_entries | all(.value | uint))))
    and ((has("quick") | not)
      or ((.quick | type) == "object"
        and (.quick | to_entries | all(.key | test("\\Acode-audit-[a-z0-9-]+\\z")))
        and (.quick | to_entries | all(.value | uint))))
  ' "$WORK/values.json" >/dev/null 2>&1; then
  die_usage "values JSON is invalid: need {total, members, grants} with non-negative integers and code-audit-* member names"
fi

REVIEW_REASONS_JSON="$(printf '%s\n' "$REVIEW_REASONS" | jq -R . | jq -sc .)"
if ! jq -e --argjson reasons "$REVIEW_REASONS_JSON" '
    def uint: type == "number" and . >= 0 and . == floor and . < 1000000000;
    def counts: ["added", "kept", "dropped", "unaccounted", "merged", "fixed", "kept_by_disposition", "denials", "denial_tools"];
    def review_ok:
      . as $review
      | type == "object"
      and ((keys - ["outcome", "reason", "added", "kept", "dropped", "unaccounted", "merged", "fixed",
          "kept_by_disposition", "denials", "denial_tools", "cost", "rounds", "members_dispatched",
          "convergence", "level", "model", "claude_version"]) | length) == 0
      and (.outcome | IN("ran", "ran, clean", "ran, no findings", "not run", "not needed"))
      and (if .outcome | IN("not run", "not needed")
           then (.reason | type == "string" and IN($reasons[]))
             and (counts | all(. as $key | $review | has($key) | not))
           else (has("reason") | not) end)
      and (if .outcome == "ran" then (counts | all(. as $key | $review | has($key)))
           elif .outcome == "ran, no findings" then has("denials") else true end)
      and (["added", "kept", "dropped", "unaccounted", "merged", "fixed", "denials"]
           | all(. as $key | $review | (has($key) | not) or ($review[$key] | uint)))
      and ((has("kept_by_disposition") | not)
        or (.kept_by_disposition | type == "object"
            and (keys == ["accepted", "diverted", "filed", "fixed", "open", "requirement-decided", "reversal-decided", "waived"])
            and all(.[]; uint)))
      and ((has("denial_tools") | not)
        or (.denial_tools | type == "array" and all(type == "string" and test("\\A[A-Za-z]+\\z"))))
      and (.cost | . == "none" or . == "unknown" or (type == "number" and . >= 0 and . < 1000000))
      and ((has("rounds") | not) or (.rounds | uint))
      and ((has("members_dispatched") | not) or (.members_dispatched == null) or (.members_dispatched | uint))
      and ((has("convergence") | not) or (.convergence == null)
           or (.convergence | IN("clean", "clean after a grant", "accepted with residuals", "stopped")))
      and ((has("level") | not) or .level == "high")
      and ((has("model") | not) or (.model | type == "string" and test("\\A[A-Za-z0-9._\\[\\]-]+\\z")))
      and ((has("claude_version") | not) or (.claude_version | type == "string" and test("\\A[0-9]+\\.[0-9]+\\.[0-9]+\\z")));
    (has("review") | not) or (.review | review_ok)
  ' "$WORK/values.json" >/dev/null 2>&1; then
  die_usage "values JSON is invalid: review must be an outcome and reason from the closed lists, with counts only on ran"
fi

TOTAL="$(jq -r '.total' "$WORK/values.json")"
GRANTS="$(jq -r '.grants' "$WORK/values.json")"
BUDGET_GRANTS="$(jq -r '.budget_grants // 0' "$WORK/values.json")"
AUTOMATIC_GRANTS="$(jq -r '.automatic_grants // 0' "$WORK/values.json")"
MEMBERS="$(jq -r '.members | to_entries | sort_by(.key) | map("\(.key) \(.value)") | join(", ")' "$WORK/values.json")"
[ -n "$MEMBERS" ] || MEMBERS="none"
LIGHT_CLAUSE=""
LIGHT="$(jq -r '(.light // {}) | to_entries | map(select(.value > 0)) | sort_by(.key) | map("\(.key) \(.value)") | join(", ")' "$WORK/values.json")"
[ -z "$LIGHT" ] || LIGHT_CLAUSE=" light reviews: ${LIGHT};"
QUICK_CLAUSE=""
QUICK="$(jq -r '(.quick // {}) | to_entries | map(select(.value > 0)) | sort_by(.key) | map(.key) | join(", ")' "$WORK/values.json")"
[ -z "$QUICK" ] || QUICK_CLAUSE=" quick review, no full member: ${QUICK};"

# The review clause ends the line with its own period.
GRANTS_END="."
REVIEW_CLAUSE="$(jq -r '
  def cost_text:
    if .cost == "none" then "cost none"
    elif .cost == "unknown" then "estimated cost unknown"
    else (.cost * 100 | round) as $cents
      | "estimated cost $\($cents / 100 | floor).\(($cents % 100) | tostring | if length < 2 then "0" + . else . end) for the review session only"
    end;
  def tools_text: if ((.denial_tools // []) | length) > 0 then " (\(.denial_tools | join(", ")))" else "" end;
  def denials_text: "\(.denials) denial\(if .denials == 1 then "" else "s" end)";
  if has("review") | not then empty else .review
  | "code review: " + (
      if .outcome == "ran" then
        "ran; added \(.added), kept \(.kept), dropped \(.dropped), unaccounted \(.unaccounted), merged \(.merged), fixed \(.fixed); denials \(.denials)\(tools_text); \(cost_text)."
      elif .outcome == "ran, clean" then "ran, clean; \(cost_text)."
      elif .outcome == "ran, no findings" then "ran, no findings, \(denials_text)\(tools_text); \(cost_text)."
      else "\(.outcome): \(.reason); \(cost_text)." end) end
' "$WORK/values.json")"
[ -z "$REVIEW_CLAUSE" ] || GRANTS_END="; ${REVIEW_CLAUSE}"

printf '%s\n%s\n\n%s\n%s\n' \
  "$START_MARKER" \
  "$PR_BODY_HEADING_AUDIT_ROUNDS" \
  "Total rounds: ${TOTAL}; per member: ${MEMBERS};${LIGHT_CLAUSE}${QUICK_CLAUSE} human grants: ${GRANTS}; budget grants: ${BUDGET_GRANTS}; automatic grants: ${AUTOMATIC_GRANTS}${GRANTS_END}" \
  "$END_MARKER" > "$WORK/section.md"

# ---------------------------------------------------------------------------
# Body in
# ---------------------------------------------------------------------------

if [ -n "$BODY_INPUT" ]; then
  [ -f "$BODY_INPUT" ] || die_usage "--body-in file not found: $BODY_INPUT"
  cp "$BODY_INPUT" "$WORK/body.md"
else
  require_gh
  if [ -n "$REPO" ]; then
    gh pr view "$PR" --repo "$REPO" --json body --jq '.body // ""' > "$WORK/body.md" 2>/dev/null \
      || die_fail "gh could not read the PR body"
  else
    gh pr view "$PR" --json body --jq '.body // ""' > "$WORK/body.md" 2>/dev/null \
      || die_fail "gh could not read the PR body"
  fi
  # gh prints the string and one newline; the body itself did not carry it.
  if [ -s "$WORK/body.md" ] \
    && [ "$(tail -c 1 "$WORK/body.md" | od -An -tx1 | tr -d ' \n')" = "0a" ]; then
    head -c "$(( $(wc -c < "$WORK/body.md") - 1 ))" "$WORK/body.md" > "$WORK/body.trim"
    mv "$WORK/body.trim" "$WORK/body.md"
  fi
fi

# ---------------------------------------------------------------------------
# Marker scan: one pass, six numbers.
#   starts ends start-line end-line fenced-marker-lines not-alone-lines
# ---------------------------------------------------------------------------

SCAN="$(LC_ALL=C awk -v start_marker="$START_MARKER" -v end_marker="$END_MARKER" '
  {
    line = $0
    trimmed_line = line
    sub(/[ \t\r]+$/, "", trimmed_line)
    hasStart = index(line, start_marker) > 0
    hasEnd = index(line, end_marker) > 0
    if (hasStart || hasEnd) {
      if (infence) fenced++
      if (hasStart) { start_count++; if (!start_line) start_line = NR; if (trimmed_line != start_marker) alone++ }
      if (hasEnd) { end_count++; if (!end_line) end_line = NR; if (trimmed_line != end_marker) alone++ }
      next
    }
    stripped_line = line
    sub(/^ ? ? ?/, "", stripped_line)
    first_character = substr(stripped_line, 1, 1)
    if ((first_character == "`" || first_character == "~") && substr(stripped_line, 1, 3) == first_character first_character first_character) {
      if (!infence) { infence = 1; fence_character = first_character }
      else if (first_character == fence_character) { infence = 0 }
    }
  }
  END { printf "%d %d %d %d %d %d\n", start_count, end_count, start_line, end_line, fenced, alone }
' "$WORK/body.md")"

# shellcheck disable=SC2034  # the fields are named for the reader
read -r START_MARKER_COUNT END_MARKER_COUNT START_MARKER_LINE END_MARKER_LINE FENCED_MARKER_COUNT NOT_ALONE_MARKER_COUNT <<SCANEOF
$SCAN
SCANEOF

if [ "$FENCED_MARKER_COUNT" -gt 0 ]; then
  die_fail "refusing: an audit-rounds marker sits inside a fenced code block"
fi
if [ "$NOT_ALONE_MARKER_COUNT" -gt 0 ]; then
  die_fail "refusing: an audit-rounds marker is not alone on its line"
fi
if [ "$START_MARKER_COUNT" -gt 1 ] || [ "$END_MARKER_COUNT" -gt 1 ]; then
  die_fail "refusing: duplicate audit-rounds markers"
fi
if [ "$START_MARKER_COUNT" -ne "$END_MARKER_COUNT" ]; then
  die_fail "refusing: unbalanced audit-rounds markers (one without the other)"
fi
if [ "$START_MARKER_COUNT" -eq 1 ] && [ "$END_MARKER_LINE" -lt "$START_MARKER_LINE" ]; then
  die_fail "refusing: the audit-rounds end marker comes before the start marker"
fi

# ---------------------------------------------------------------------------
# Splice. head -n and tail -n keep the outside bytes exactly, including a
# missing final newline. BSD head rejects `-n 0` as an illegal line count, so
# a section starting on line 1 skips head rather than asking it for nothing.
# ---------------------------------------------------------------------------

if [ "$START_MARKER_COUNT" -eq 1 ]; then
  {
    if [ "$START_MARKER_LINE" -gt 1 ]; then
      head -n "$(( START_MARKER_LINE - 1 ))" "$WORK/body.md"
    fi
    gaia_pr_body_foreign_sections "$WORK/body.md" "$START_MARKER_LINE" "$END_MARKER_LINE" "$PR_BODY_HEADING_AUDIT_ROUNDS"
    cat "$WORK/section.md"
    tail -n "+$(( END_MARKER_LINE + 1 ))" "$WORK/body.md"
  } > "$WORK/body.new"
else
  {
    if [ -s "$WORK/body.md" ]; then
      cat "$WORK/body.md"
      if [ "$(tail -c 1 "$WORK/body.md" | od -An -tx1 | tr -d ' \n')" = "0a" ]; then
        printf '\n'
      else
        printf '\n\n'
      fi
    fi
    cat "$WORK/section.md"
  } > "$WORK/body.new"
fi

# ---------------------------------------------------------------------------
# Body out
# ---------------------------------------------------------------------------

if [ -n "$BODY_OUTPUT" ]; then
  cat "$WORK/body.new" > "$BODY_OUTPUT" || die_fail "could not write $BODY_OUTPUT"
else
  if [ -n "$REPO" ]; then
    gh pr edit "$PR" --repo "$REPO" --body-file "$WORK/body.new" >/dev/null 2>&1 \
      || die_fail "gh could not write the PR body"
  else
    gh pr edit "$PR" --body-file "$WORK/body.new" >/dev/null 2>&1 \
      || die_fail "gh could not write the PR body"
  fi
fi
