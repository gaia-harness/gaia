# shellcheck shell=bash
#
# The lost-test check of audit-fix-verify.sh: refuses a delta that deletes a
# test file or removes an assertion or test declaration line. Sourced only by
# audit-fix-verify.sh from its own directory, so a pinned copy sources the
# pinned library. That script's header states what the check judges, what it
# exempts and what it misses.
#
# Reads the caller's ROOT, TEMPORARY_DIRECTORY, DISPOSITIONS_FILE and
# WRITER_SNAPSHOT (command_writer_check sets TEMPORARY_DIRECTORY and
# ERRORS_FILE itself), and calls die_usage of audit-fix-verify.sh, add_error and
# has_errors of audit-fix-verify-check-lib.sh and _git and _working_tree_id of
# audit-fix-verify-state-lib.sh.

# shellcheck disable=SC2154  # the globals are set by audit-fix-verify.sh, which sources this file

TEST_PATH_PATTERN='(\.(test|spec)\.[cm]?[jt]sx?$|\.stories\.[jt]sx?$|\.bats$|(^|/)(tests?|route-tests|__tests__|e2e)/)'

# expect and assert calls, test declarations (Vitest, Playwright, Storybook play,
# bats) and bats bracket tests. Other assertion spellings are not seen.
ASSERTION_PATTERN='((^|[^A-Za-z0-9_])(expect(\.[A-Za-z]+)*[[:space:]]*\(|assert[A-Za-z.]*[[:space:]]*\(|(it|test|describe)(\.(each|for|only|skip))?[[:space:]]*[(`])|@test[[:space:]]|(^|[^A-Za-z0-9_])assert_[a-z_]+|(^|[[:space:]])\[\[?[[:space:]].*[[:space:]]\]\]?[[:space:]]*($|\|\||&&|;)|(^|[^A-Za-z0-9_])play[[:space:]]*:)'

# Trims each line and masks string and number literals, so a changed expected
# value reads as the same assertion. A double-quoted or backquoted string that
# holds a `$` is not a literal (in a bats test it is the subject), so it stays.
mask_literals() {
  # shellcheck disable=SC2016 # the backquote and `$` are literal sed text
  LC_ALL=C sed -E \
    -e 's/^[[:space:]]*//;s/[[:space:]]*$//' \
    -e "s/'([^'\\\\]|\\\\.)*'/'_'/g" \
    -e 's/"([^"\\$]|\\.)*"/"_"/g' \
    -e 's/`[^`$]*`/`_`/g' \
    -e 's/(^|[^A-Za-z0-9_$])-?[0-9][0-9_.]*/\1#/g'
}

# refuse_lost_tests <from> <to> <named-text-file> <exempt-paths-file>: compares
# two trees and adds a test-deleted or assertion-removed error for each test file
# that lost one. A test file whose path or base name appears in <named-text-file>,
# or whose path is a line of <exempt-paths-file>, is not judged. A removed line
# counts when its masked text is not added back in the same file, compared as a
# multiset: one added line makes up for one removed line, never more.
refuse_lost_tests() {
  local from="$1" to="$2" named_file="$3" exempt_file="$4"
  local status file_path base_name removed_line reported
  _git diff --no-ext-diff --no-renames --name-status -z "$from" "$to" -- >"$TEMPORARY_DIRECTORY/changed-tests" || {
    add_error bad-input "cannot list the test files changed in $ROOT"
    return 0
  }
  while IFS= read -r -d '' status && IFS= read -r -d '' file_path; do
    grep -Eq -- "$TEST_PATH_PATTERN" <<<"$file_path" || continue
    grep -Fxq -- "$file_path" "$exempt_file" && continue
    base_name="${file_path##*/}"
    grep -Fq -e "$file_path" -e "$base_name" "$named_file" && continue
    if [ "$status" = D ]; then
      add_error test-deleted "$file_path"
      continue
    fi
    _git diff --no-ext-diff --no-textconv --no-renames --no-color --text -U0 "$from" "$to" -- ":(literal)$file_path" \
      >"$TEMPORARY_DIRECTORY/test-diff" || {
      add_error bad-input "cannot diff the test file $file_path"
      continue
    }
    # Only lines inside a hunk, so a removed line that starts with a dash counts
    # and the file headers do not.
    awk '/^@@/ { in_hunk = 1; next } in_hunk && /^\+/ { print substr($0, 2) }' "$TEMPORARY_DIRECTORY/test-diff" |
      mask_literals | LC_ALL=C sort >"$TEMPORARY_DIRECTORY/test-added"
    awk '/^@@/ { in_hunk = 1; next } in_hunk && /^-/ { print substr($0, 2) }' "$TEMPORARY_DIRECTORY/test-diff" |
      LC_ALL=C grep -E -- "$ASSERTION_PATTERN" |
      mask_literals | LC_ALL=C sort >"$TEMPORARY_DIRECTORY/test-removed"
    LC_ALL=C comm -23 "$TEMPORARY_DIRECTORY/test-removed" "$TEMPORARY_DIRECTORY/test-added" >"$TEMPORARY_DIRECTORY/test-lost"
    reported=0
    while IFS= read -r removed_line && [ "$reported" -lt 3 ]; do
      add_error assertion-removed "$file_path: $removed_line"
      reported=$((reported + 1))
    done <"$TEMPORARY_DIRECTORY/test-lost"
  done <"$TEMPORARY_DIRECTORY/changed-tests"
  return 0
}

# The fixer's check: HEAD against the working content. Needs
# $TEMPORARY_DIRECTORY/extra, which command_check writes first.
check_test_deletions() {
  local working_tree
  jq -r '.entries[] | select(.disposition == "fix")
    | .path, .title, .failure_mode, .suggested_fix, .direction, (.repair_paths // [])[]
    | select(type == "string")' "$DISPOSITIONS_FILE" >"$TEMPORARY_DIRECTORY/named" || {
    add_error bad-input "cannot read the fix entries of $DISPOSITIONS_FILE"
    return 0
  }
  working_tree="$(_working_tree_id)" && [ -n "$working_tree" ] || {
    add_error bad-input "cannot record the working tree in $ROOT"
    return 0
  }
  refuse_lost_tests HEAD "$working_tree" "$TEMPORARY_DIRECTORY/named" "$TEMPORARY_DIRECTORY/extra"
}

# `check --writer-snapshot <tree>`: judges only what changed between that tree
# and the working content, with no name and no path exempt.
command_writer_check() {
  local working_tree
  [ -n "$ROOT" ] || die_usage 'check --writer-snapshot needs --root'
  TEMPORARY_DIRECTORY="$(mktemp -d)" || exit 1
  ERRORS_FILE="$TEMPORARY_DIRECTORY/errs"
  : >"$ERRORS_FILE"
  if ! working_tree="$(_working_tree_id)" || [ -z "$working_tree" ]; then
    add_error bad-input "cannot record the working tree in $ROOT"
  else
    refuse_lost_tests "$WRITER_SNAPSHOT" "$working_tree" /dev/null /dev/null
  fi
  if has_errors; then exit 1; fi
  exit 0
}
