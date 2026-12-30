#!/usr/bin/env bash
# shellcheck shell=bash
#
# audit-fix-verify.sh: deterministic check of one audit fix. The audit driver
# records a working-tree baseline once the reviews are done, a fresh fixer edits
# the tree, and this script judges the fixer's delta from that baseline. The
# driver never trusts the fixer's own account of what it did: it commits only
# on a pass. The reviews only report, so the baseline refuses a tree they left
# dirty and only the fixer's delta is ever judged.
#
# The verifier judges the fixer from a pinned copy of itself. The baseline
# subcommand copies this script and the libraries it sources into
# verifier-bin-<r>/ beside the baseline file and records their digest in the
# baseline; the driver runs check from that copy, never from the working tree
# the fixer edits. check refuses (bad-input) when the files beside it no longer
# hash to the recorded digest, so an edit to the working-tree verifier takes
# effect from the next fix's baseline, not within the fix that made it.
#
# Usage:
#   audit-fix-verify.sh baseline --root <R> --round <r> --out <baseline-file>
#                                (also writes verifier-bin-<r>/ beside it)
#   audit-fix-verify.sh check    --root <R> --round <r> --attempt <k>
#                                --dispositions <f> --dispositions-sha <hex>
#                                --baseline <f> --baseline-sha <hex>
#                                --result <fixer-file> --out <verifier-file>
#                                [--extra-declared <paths-file>]...
#   audit-fix-verify.sh check    --root <R> --writer-snapshot <tree>
#   audit-fix-verify.sh check    --root <R> --writer-sibling-snapshot <tree>
#
# Exit codes: 0 pass, 1 findings (check prints each to stderr on its own line
# as `kind: detail`), 2 usage or missing jq, 3 baseline refusal (index differs
# from HEAD, or the repo state cannot be read; no output file is written), 4
# baseline refusal because the reviews left the tree dirty (a modified tracked
# file or an untracked, non-ignored file; stdout is `member-wave-dirty` then
# one `dirty <path>` line per path, no output file is written). Git-ignored
# paths never trip it. `check` writes its verifier file on every outcome,
# failures included.
#
# --attempt must equal the fixer result's "attempt": the caller counts fixer
# calls within one fix, from 1.
#
# The caller records the sha256 of the dispositions and baseline files before
# the fixer runs and passes them as --dispositions-sha and --baseline-sha, so
# the fixer cannot widen enforcement_paths_allowed or the baseline's dirty set
# (both would be bad-input).
#
# --extra-declared names a newline-separated paths file of paths the fixer's
# result need not declare (a gate autofix, the security writer's tests, an
# untracked file nobody declared), so a re-verification does not fail on them.
#
# Input and output shapes (this header is their single owner):
#
#   dispositions (the caller):
#     {"schema":1,"round":r,"tree":"<hex>","root":"<abs resolved root>",
#      "enforcement_paths_allowed":["<path>"],
#      "entries":[{"member","finding_class","path","line","severity","title",
#        "failure_mode","suggested_fix","direction","disposition","reason",
#        "line_commit","earlier_notes","earlier_fix_paths","fix_files"}]}
#     line counts in the commit being fixed. When the line cannot be found
#     there, line_commit (optional) names the commit it counts in instead; it is
#     for the fixer alone, and this script does not read it.
#     earlier_notes (optional, a string array) holds an earlier fixer's
#     reasons on a retried finding. It is the fixer's own text, so it never
#     licenses removing or disabling a test.
#     earlier_fix_paths (optional, a string array) names files the same round's
#     earlier fixes changed, and fix_files (the same) names the files the
#     finding's fix has to change; both are for the fixer alone, and this script
#     reads neither.
#     enforcement_paths_allowed may name a path only when an entry whose
#     disposition is fix names it.
#
#   baseline (the baseline subcommand):
#     {"schema":1,"round":r,"root":"...","head":"<commit>",
#      "index_digest":"<sha256 of git ls-files -s -z output>",
#      "verifier_files":["<file name in verifier-bin-<r>/>"],
#      "verifier_digest":"<sha256 over each pinned file's sha256 and name>",
#      "dirty":{"<path>":"<blob hash of working content, deleted, or unreadable>"},
#      "untracked":["<path>"]}
#
#   fixer result (the fixer):
#     {"schema":1,"round":r,"attempt":k,
#      "results":[{"member","finding_class","path","line",
#        "disposition":"fixed|disputed|cannot_fix","reason","changed_paths":[],
#        "requirement":{"path":"<repo-relative>","line":<1-based>,"quote":"<verbatim text of that line>"}}],
#      "changed_paths":[],"reverted_paths":[]}
#     requirement (optional) is the tracked-file line a `conflicts with
#     requirement:` dispute quotes; a requirement from the PR body or a commit
#     message carries none. check refuses it as requirement-quote unless the
#     result is disputed with a reason starting `conflicts with requirement:`,
#     the path is repo-relative (no leading ./ or /, no ., .. or empty
#     segment), the path is not one the fixer declared or changed, the file
#     exists at the baseline HEAD (read with git, never from the working tree
#     the fixer edits), line is a positive integer within the file, and quote is an exact substring
#     of that line long enough to carry the requirement's own words (the
#     minimum is audit-triage-lib.sh's gaia_requirement_quote_failure).
#
#   verifier output (the check subcommand):
#     {"schema":1,"round":r,"attempt":k,"pass":true|false,
#      "errors":[{"kind","detail"}]}
#     kinds: missing-disposition, undeclared-path, undeclared-revert,
#     enforcement-path, head-moved, index-changed,
#     requirement-quote, test-deleted, assertion-removed, test-disabled,
#     weak-test-lost, bad-input.
#     requirement-quote's detail names the result's path:line and what failed.
#     test-deleted names a deleted test file; assertion-removed names a test
#     file and a removed assertion or test declaration line; test-disabled
#     names a changed test file and an added marker line: a skip, skipIf,
#     runIf, only, todo or fixme modifier on it, test or describe in a
#     JavaScript or TypeScript file, or a bats `skip` command in a shell one
#     (each at most three per file). A fix entry licenses a test file by
#     carrying its repo-relative path or its base name, as a whole name rather
#     than part of a longer name or path, in path, title, failure_mode,
#     suggested_fix, direction or repair_paths; one whose reason is test-value
#     licenses only the file in its path. weak-test-lost names that file: it was
#     deleted, its tests cannot be listed, it lost or changed a test that
#     audit-fix-verify-tests-lib.sh's list_test_losses reports, or lacked the
#     weak test before the fix (at most three), or it gained a line that
#     library's pattern for a weak test's file matches (at most three). It also
#     names another JavaScript, TypeScript or bats test file that only results
#     for such entries list as changed and no other entry names, when that
#     file's tests cannot be listed or it lost or changed one. Lines are compared with
#     literals masked, so a changed expected value keeps its assertion. check
#     --writer-snapshot <tree> runs the lost-test check alone, on what changed
#     between <tree> (a tree id of working content) and the working content
#     now, with no license and no exempt path; it writes no verifier file and
#     needs no baseline. --writer-sibling-snapshot <tree> is the same check for
#     a writer whose dispatch carries a `Sibling:` line: in a story file, each
#     new absence assertion (ABSENCE_PATTERN) makes up for one expect line lost
#     in the same hunk, a line that declares a test only for another that does.
#     A loss counts only when the masked text and the text as written both show
#     one; in the text as written, a hunk with a line that changes only in a
#     literal makes up for nothing.
#
# Known limits: a literal change that weakens an assertion can pass
# (toHaveLength(3) to toHaveLength(0)); an assertion spelled some other way
# than audit-fix-verify-tests-lib.sh's ASSERTION_PATTERN may go unseen; a test
# disabled some other way than that library's SCRIPT_DISABLE_PATTERN or
# SHELL_DISABLE_PATTERN passes when the edit leaves every assertion and
# declaration line as it was (context.skip(), a skip option, a Storybook tag or an
# early return, each on a line of its own), as does a marker in a new file or one
# that only moved within its file; a weak test's own file is searched for more
# forms, a closed list (WEAK_TEST_DISABLE_PATTERN, WEAK_BATS_DISABLE_PATTERN), and
# one outside it can pass in the weak test itself, as does a row taken out of
# its own table; a weak test's fix can also change what another test does
# without changing that test's own call (a hook, a named callback, a table or a
# value it shares), or change a test with neither a literal title nor an inline
# callback; and a path in an
# --extra-declared file is not judged, so a fixer repair edit to a test the
# security writer or the gate's autofix also changed goes unchecked, except in a
# weak test's own file and in a line-limit split, which the driver checks with
# --writer-snapshot. An assertion wrapped over
# several lines is compared
# line by line, so a wrapped one added to a file can hide a wrapped one deleted
# from it. Under --writer-sibling-snapshot a story's wrapped assertion is compared
# whole, up to its first line ending in a semicolon, so a valid replacement
# that holds a function body can be refused, as can one of an assertion whose
# expect.objectContaining() or like matcher stands on a line outside it.
# check judges an untracked path on presence only,
# never content, and a mode-only change on a baseline-dirty path is invisible
# because the comparison is on content hashes. Both fail toward missing a
# delta the fixer's own declaration would have to name; the Quality Gate and
# the audit re-run still read the tree.

# Files the baseline pins into the run folder: this script and every library it
# sources from its own directory.
PIN_FILES=(
  audit-fix-verify.sh
  audit-fix-verify-state-lib.sh
  audit-fix-verify-check-lib.sh
  audit-fix-verify-tests-lib.sh
  audit-triage-lib.sh
)

_here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

usage() {
  cat >&2 <<'EOF'
usage:
  audit-fix-verify.sh baseline --root <R> --round <r> --out <baseline-file>
  audit-fix-verify.sh check    --root <R> --round <r> --attempt <k> --dispositions <f> --dispositions-sha <hex> --baseline <f> --baseline-sha <hex> --result <f> --out <f> [--extra-declared <paths-file>]...
  audit-fix-verify.sh check    --root <R> --writer-snapshot <tree>
  audit-fix-verify.sh check    --root <R> --writer-sibling-snapshot <tree>
EOF
  exit 2
}

die_usage() {
  printf 'audit-fix-verify: %s\n' "$1" >&2
  usage
}

command -v jq >/dev/null 2>&1 || {
  printf 'audit-fix-verify: jq is required and was not found on PATH\n' >&2
  exit 2
}

ROOT=''
ROUND=''
ATTEMPT=''
OUTPUT_FILE=''
DISPOSITIONS_FILE=''
DISPOSITIONS_SHA=''
BASELINE_FILE=''
BASELINE_SHA=''
RESULT=''
EXTRA_DECLARED_FILES=''
WRITER_SNAPSHOT=''
MAY_REPLACE_IN_STORIES=''

TEMPORARY_DIRECTORY=''
# shellcheck disable=SC2329 # invoked through the EXIT trap
cleanup() { if [ -n "$TEMPORARY_DIRECTORY" ]; then rm -rf "$TEMPORARY_DIRECTORY"; fi; }
trap cleanup EXIT

# A library missing from beside this script (a partial pin, a partial copy)
# stops here rather than running on with its functions undefined.
for _library in audit-fix-verify-state-lib.sh audit-fix-verify-check-lib.sh audit-fix-verify-tests-lib.sh audit-triage-lib.sh; do
  [ -r "$_here/$_library" ] || {
    printf 'audit-fix-verify: %s is required beside this script and was not found\n' "$_library" >&2
    exit 2
  }
done
unset _library
# shellcheck source=audit-fix-verify-state-lib.sh
. "$_here/audit-fix-verify-state-lib.sh" || exit 2
# shellcheck source=audit-fix-verify-check-lib.sh
. "$_here/audit-fix-verify-check-lib.sh" || exit 2
# shellcheck source=audit-fix-verify-tests-lib.sh
. "$_here/audit-fix-verify-tests-lib.sh" || exit 2
# shellcheck source=audit-triage-lib.sh
. "$_here/audit-triage-lib.sh" || exit 2

command_baseline() {
  local pin_directory pin_digest file_name
  if [ -z "$ROOT" ] || [ -z "$OUTPUT_FILE" ] || ! _is_uint "$ROUND"; then
    die_usage 'baseline needs --root, --round <int> and --out'
  fi
  TEMPORARY_DIRECTORY="$(mktemp -d "${TMPDIR:-/tmp}/audit-fix-verify.XXXXXX")" || exit 1
  if ! _git diff --cached --quiet 2>/dev/null; then
    printf 'audit-fix-verify: baseline refused: the index differs from HEAD (staged change or unreadable repo) in %s\n' "$ROOT" >&2
    exit 3
  fi
  if ! snapshot_state "$TEMPORARY_DIRECTORY/cur"; then
    printf 'audit-fix-verify: baseline refused: cannot read repo state (or a path contains a newline) in %s\n' "$ROOT" >&2
    exit 3
  fi
  # The reviews only report, so any dirt before the fixer runs is no one's
  # attributable edit: it stops the fix.
  {
    jq -r 'keys[]' "$TEMPORARY_DIRECTORY/cur/dirty.json"
    cat "$TEMPORARY_DIRECTORY/cur/untracked.txt"
  } | LC_ALL=C sort -u >"$TEMPORARY_DIRECTORY/wave-dirty.txt"
  if [ -s "$TEMPORARY_DIRECTORY/wave-dirty.txt" ]; then
    printf 'member-wave-dirty\n'
    while IFS= read -r file_name; do
      printf 'dirty %s\n' "$file_name"
    done <"$TEMPORARY_DIRECTORY/wave-dirty.txt"
    printf 'audit-fix-verify: baseline refused: the reviews left the tree dirty in %s\n' "$ROOT" >&2
    exit 4
  fi
  pin_directory="$(dirname "$OUTPUT_FILE")/verifier-bin-$ROUND"
  rm -rf "$pin_directory"
  mkdir -p "$pin_directory" || exit 1
  for file_name in "${PIN_FILES[@]}"; do
    cp "$_here/$file_name" "$pin_directory/$file_name" || {
      printf 'audit-fix-verify: cannot pin %s into %s\n' "$file_name" "$pin_directory" >&2
      exit 1
    }
  done
  pin_digest="$(_pin_digest "$pin_directory" "${PIN_FILES[@]}")" || {
    printf 'audit-fix-verify: cannot hash the pinned verifier in %s\n' "$pin_directory" >&2
    exit 1
  }
  jq -n --argjson round "$ROUND" --arg root "$ROOT" \
    --arg head "$(cat "$TEMPORARY_DIRECTORY/cur/head")" --arg index_digest "$(cat "$TEMPORARY_DIRECTORY/cur/index_digest")" \
    --slurpfile dirty "$TEMPORARY_DIRECTORY/cur/dirty.json" \
    --rawfile untracked "$TEMPORARY_DIRECTORY/cur/untracked.txt" \
    --arg pin_digest "$pin_digest" \
    '{schema: 1, round: $round, root: $root, head: $head, index_digest: $index_digest,
      verifier_files: $ARGS.positional, verifier_digest: $pin_digest,
      dirty: $dirty[0], untracked: ($untracked | split("\n") | map(select(. != "")))}' \
    --args "${PIN_FILES[@]}" |
    _atomic_write "$OUTPUT_FILE" || {
    printf 'audit-fix-verify: cannot write %s\n' "$OUTPUT_FILE" >&2
    exit 1
  }
  exit 0
}

[ $# -ge 1 ] || usage
SUBCOMMAND="$1"
shift
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || die_usage "option $1 needs a value"
  # shellcheck disable=SC2034 # the check options are read by audit-fix-verify-check-lib.sh
  case "$1" in
    --root) ROOT="$2" ;;
    --round) ROUND="$2" ;;
    --attempt) ATTEMPT="$2" ;;
    --out) OUTPUT_FILE="$2" ;;
    --dispositions) DISPOSITIONS_FILE="$2" ;;
    --dispositions-sha) DISPOSITIONS_SHA="$2" ;;
    --baseline) BASELINE_FILE="$2" ;;
    --baseline-sha) BASELINE_SHA="$2" ;;
    --result) RESULT="$2" ;;
    --extra-declared) EXTRA_DECLARED_FILES="$EXTRA_DECLARED_FILES$2"$'\n' ;;
    --writer-snapshot) WRITER_SNAPSHOT="$2" ;;
    --writer-sibling-snapshot) WRITER_SNAPSHOT="$2" MAY_REPLACE_IN_STORIES=1 ;;
    *) die_usage "unknown option $1" ;;
  esac
  shift 2
done

case "$SUBCOMMAND" in
  baseline) command_baseline ;;
  check)
    [ -z "$WRITER_SNAPSHOT" ] || command_writer_check
    command_check
    ;;
  *) die_usage "unknown subcommand $SUBCOMMAND" ;;
esac
