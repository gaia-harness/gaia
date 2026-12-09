#!/usr/bin/env bash
# audit-noop-detect.sh: deterministic no-op detection for a dispatched agent
# that writes its result to a file (.claude/rules/subagent-dispatch.md).
#
# When a dispatched Agent no-ops (zero tool uses, its whole return is a
# harness-reminder echo or output-style fragment), no result file is written
# and the orchestration would otherwise proceed as if the agent found nothing.
# This helper answers, from disk only, "is the expected result present and
# does it have the shape a result must have?" It never loads the result into
# the calling agent's context: only a boolean crosses back.
#
# Usage:
#   audit-noop-detect.sh --shape agent-report-file --path <PATH> [--report-key <KEY>] [--expect-count <N> | --min-count <N>]
#
#   --shape       agent-report-file, the one shape.
#   --path        the expected output file, which the caller pre-cleared
#                 (`rm -f`) before dispatch, so presence is a fresh-write
#                 signal.
#   --report-key  optional. Names the top-level object key holding the
#                 report array. Omit it when the agent writes a bare
#                 top-level array.
#   --expect-count / --min-count
#                 optional and mutually exclusive. The caller's own
#                 denominator, asserted as an exact length or a floor. A
#                 non-integer, a negative value, or both flags together is a
#                 usage error rather than a silent permanent no-op.
#
# REAL iff the file exists AND parses AND the report array resolves (the
# top-level value, or --report-key's value when passed) AND, when
# --expect-count or --min-count is passed, its length satisfies that
# assertion. An empty array with no count assertion is REAL: the distinction
# preserved is "the agent wrote nothing" versus "the agent wrote an empty
# answer", and only the second is a result. A caller that knows its own
# denominator asserts it, because a truncated write parses fine and reads as
# a real result.
#
# Exit code IS the boolean: 0 = REAL, 1 = NO-OP, 2 = usage error. Also prints
# `real` or `noop` to stdout for log readability; callers branch on the exit
# code, never on stdout.
#
# Pure and side-effect-free: never writes, never clears a path, never
# dispatches, never touches the network. Clearing the expected path before
# dispatch is the caller's job.
#
# DO NOT add `set -e`: the predicate is an intentionally non-zero-exiting
# `jq -e` check (a no-op IS exit 1), so `-e` would abort on the first falsey
# test instead of returning the boolean.
set -uo pipefail

usage() {
  cat <<'EOF' >&2
usage: audit-noop-detect.sh --shape agent-report-file --path <PATH> [--report-key <KEY>] [--expect-count <N> | --min-count <N>]

  --shape        agent-report-file
  --path         the expected output file.
  --report-key   optional. The top-level key holding the report array. Omit
                 for a bare top-level array.
  --expect-count optional. Exact report length. Mutually exclusive with
                 --min-count.
  --min-count    optional. Minimum report length. Mutually exclusive with
                 --expect-count.

exit 0 = real, 1 = noop, 2 = usage error.
EOF
}

# real / noop: print the classification and exit with the boolean contract.
real() {
  echo real
  exit 0
}

noop() {
  echo noop
  exit 1
}

SHAPE=""
TARGET_PATH=""
REPORT_FIELD=""
EXPECT_COUNT=""
MINIMUM_COUNT=""
# Presence is tracked separately from value. A caller interpolating an unset
# variable passes an EMPTY count, and testing the value alone reads that as
# "no count asked for", which silently drops the assertion and collapses the
# predicate back to existence-plus-parses. That is the exact failure this flag
# exists to close, so it must fail closed (a usage error) rather than open.
EXPECT_COUNT_SEEN=""
MINIMUM_COUNT_SEEN=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --shape)
      SHAPE="${2:-}"
      shift 2 2>/dev/null || shift
      ;;
    --path)
      TARGET_PATH="${2:-}"
      shift 2 2>/dev/null || shift
      ;;
    --report-key)
      REPORT_FIELD="${2:-}"
      shift 2 2>/dev/null || shift
      ;;
    --expect-count)
      EXPECT_COUNT="${2:-}"
      EXPECT_COUNT_SEEN=1
      shift 2 2>/dev/null || shift
      ;;
    --min-count)
      MINIMUM_COUNT="${2:-}"
      MINIMUM_COUNT_SEEN=1
      shift 2 2>/dev/null || shift
      ;;
    *)
      echo "audit-noop-detect: unrecognized argument: $1" >&2
      usage
      exit 2
      ;;
  esac
done

if [ -z "$SHAPE" ]; then
  echo "audit-noop-detect: --shape is required" >&2
  usage
  exit 2
fi

if [ "$SHAPE" != agent-report-file ]; then
  echo "audit-noop-detect: unknown --shape '$SHAPE'" >&2
  usage
  exit 2
fi

if [ -z "$TARGET_PATH" ]; then
  echo "audit-noop-detect: --path is required" >&2
  usage
  exit 2
fi

if [ -n "$EXPECT_COUNT_SEEN" ] && [ -n "$MINIMUM_COUNT_SEEN" ]; then
  echo "audit-noop-detect: --expect-count and --min-count are mutually exclusive" >&2
  usage
  exit 2
fi
# An unvalidated non-integer would make the jq comparison below compare a
# number against a string, which is always false, so every run would classify
# NO-OP and the caller would burn its one retry on a dispatch that was never
# broken. The empty string fails the other way, silently dropping the whole
# assertion, so both are rejected here. Gate on presence, never on value.
_acd_validate_count() {
  # <seen-flag> <value> <flag-name>
  [ -n "$1" ] || return 0
  case "$2" in
    *[!0-9]*|"")
      echo "audit-noop-detect: $3 must be a non-negative integer, got '$2'" >&2
      usage
      exit 2
      ;;
  esac
}
_acd_validate_count "$EXPECT_COUNT_SEEN" "$EXPECT_COUNT" --expect-count
_acd_validate_count "$MINIMUM_COUNT_SEEN" "$MINIMUM_COUNT" --min-count

[ -f "$TARGET_PATH" ] || noop

# `--arg` rather than interpolation: the key and the count cross into jq as
# data, so a caller value carrying jq syntax cannot become jq program text.
# That is also why the count arrives as a string and is compared through
# `tonumber`. The two count flags are mutually exclusive (enforced above), so
# concatenating them yields whichever one was passed, or the empty string when
# neither was, and the empty case never reaches `--arg count` because no count
# test is built for it.
#
# `try getpath` rather than `.[$report_key]`: indexing a non-object top level
# raises, and a raise leaves jq's exit status meaning something other than "the
# predicate was false". Catching it to null collapses that case onto the same
# false the wrong-key case already produces, so every not-a-report shape
# classifies NO-OP through one path.
# shellcheck disable=SC2016  # $report_key is jq's --arg binding, not a shell expansion.
_acd_report='if $report_key == "" then . else (try getpath([$report_key]) catch null) end'
if [ -n "$EXPECT_COUNT_SEEN" ]; then
  _acd_count_test="and (($_acd_report | length) == (\$count | tonumber))"
elif [ -n "$MINIMUM_COUNT_SEEN" ]; then
  _acd_count_test="and (($_acd_report | length) >= (\$count | tonumber))"
else
  _acd_count_test=""
fi
if jq -e --arg report_key "$REPORT_FIELD" --arg count "${EXPECT_COUNT}${MINIMUM_COUNT}" \
     "($_acd_report | type == \"array\") $_acd_count_test" \
     "$TARGET_PATH" >/dev/null 2>&1; then
  real
else
  noop
fi
