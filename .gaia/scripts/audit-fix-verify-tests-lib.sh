# shellcheck shell=bash
#
# The lost-test check of audit-fix-verify.sh: refuses a delta that deletes a
# test file, removes an assertion or test declaration line, or adds a marker that
# stops tests running. Sourced only by audit-fix-verify.sh from its own
# directory, so a pinned copy sources the pinned library. That script's header
# states what the check judges, what it exempts and what it misses.
#
# Reads the caller's ROOT, TEMPORARY_DIRECTORY, DISPOSITIONS_FILE,
# WRITER_SNAPSHOT and MAY_REPLACE_IN_STORIES (command_writer_check sets
# TEMPORARY_DIRECTORY and ERRORS_FILE itself), and calls die_usage of audit-fix-verify.sh, add_error and
# has_errors of audit-fix-verify-check-lib.sh and _git and _working_tree_id of
# audit-fix-verify-state-lib.sh.

# shellcheck disable=SC2154  # the globals are set by audit-fix-verify.sh, which sources this file

TEST_PATH_PATTERN='(\.(test|spec)\.[cm]?[jt]sx?$|\.stories\.[jt]sx?$|\.bats$|(^|/)(tests?|route-tests|__tests__|e2e)/)'

# The lines that declare a script test: Vitest, Playwright and Storybook play.
DECLARATION_PATTERN='(^|[^A-Za-z0-9_])((it|test|describe)(\.(each|for|only|skip))?[[:space:]]*[(`]|play[[:space:]]*:)'

# expect and assert calls, test declarations (Vitest, Playwright, Storybook play,
# bats) and bats bracket tests. Other assertion spellings are not seen.
ASSERTION_PATTERN="($DECLARATION_PATTERN|"'(^|[^A-Za-z0-9_])(expect(\.[A-Za-z]+)*[[:space:]]*\(|assert[A-Za-z.]*[[:space:]]*\()|@test[[:space:]]|(^|[^A-Za-z0-9_])assert_[a-z_]+|(^|[[:space:]])\[\[?[[:space:]].*[[:space:]]\]\]?[[:space:]]*($|\|\||&&|;))'

# Markers that stop tests running, by the language of the file: a Vitest or
# Playwright modifier on it, test or describe, and the bats `skip` command where
# a command can start.
SCRIPT_DISABLE_PATTERN='(^|[^A-Za-z0-9_])(it|test|describe)(\.[A-Za-z]+)*\.(skip|skipIf|runIf|only|todo|fixme)([^A-Za-z0-9_]|$)'
SHELL_DISABLE_PATTERN='(^|[;&|{)]|(^|[[:space:]])(then|else|do)[[:space:]])[[:space:]]*skip([[:space:];&|}]|$)'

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

# names_test_file <path> <named-text-file>: true when the text carries the path or
# its base name as a whole name. A plain substring would let icon-button.test.tsx
# license button.test.tsx, and a/login.ts license b/login.ts, so neither
# neighbor may continue the name or the path; a dot ending a sentence does not.
# The names go through the environment because awk -v reads backslashes.
names_test_file() {
  NAMED_PATH="$1" NAMED_BASE="${1##*/}" LC_ALL=C awk '
    function carries(line, name,    start, found_at) {
      start = 1
      while ((found_at = index(substr(line, start), name)) > 0) {
        found_at += start - 1
        if (substr(line, 1, found_at - 1) !~ /[A-Za-z0-9_.$+@~\/-]$/ &&
          substr(line, found_at + length(name)) !~ /^([A-Za-z0-9_$+@~\/-]|\.[A-Za-z0-9])/) return 1
        start = found_at + 1
      }
      return 0
    }
    carries($0, ENVIRON["NAMED_PATH"]) || carries($0, ENVIRON["NAMED_BASE"]) { named = 1; exit }
    END { exit !named }
  ' "$2"
}

# add_line_errors <kind> <path> <lines-file>: one error per line, at most three.
add_line_errors() {
  local line reported=0
  while IFS= read -r line && [ "$reported" -lt 3 ]; do
    add_error "$1" "$2: $line"
    reported=$((reported + 1))
  done <"$3"
}

# The matchers that assert absence, by name: `.not.toBeNull()` asserts presence.
ABSENCE_PATTERN='\.not\.to(BeInTheDocument|BeVisible|HaveTextContent)[[:space:]]*\(|\)\.toBeNull[[:space:]]*\('

# hunk_lines <+|-> <masked-lines>: each masked line behind its hunk's number.
hunk_lines() {
  awk -v sign="$1" '/^@@/ { hunk++; next } hunk && substr($0, 1, 1) == sign { print hunk }' "$TEMPORARY_DIRECTORY/test-diff" |
    paste - "$2"
}

# forgive_replaced_assertions: takes out of $TEMPORARY_DIRECTORY/test-lost one
# lost expect line for each new absence assertion in the same hunk. A line that
# declares a test is made up for only by one that declares a test too.
#
# A wrapped assertion opens with a bare `expect(` that many share, so its line
# can match one removed with another assertion. The matcher therefore counts only
# with its own opening line, the nearest one above it in the hunk, and that line
# hides no removed one: a removed line it matched is lost again. An assertion is
# new when any of its lines is. Returns non-zero when the comparison fails.
forgive_replaced_assertions() {
  mask_literals <"$TEMPORARY_DIRECTORY/added-lines" >"$TEMPORARY_DIRECTORY/added-masked"
  mask_literals <"$TEMPORARY_DIRECTORY/removed-lines" >"$TEMPORARY_DIRECTORY/removed-masked"
  hunk_lines + "$TEMPORARY_DIRECTORY/added-masked" >"$TEMPORARY_DIRECTORY/added-by-hunk"
  hunk_lines - "$TEMPORARY_DIRECTORY/removed-masked" >"$TEMPORARY_DIRECTORY/removed-by-hunk"
  LC_ALL=C sort "$TEMPORARY_DIRECTORY/removed-masked" >"$TEMPORARY_DIRECTORY/removed-sorted"
  # An added line that a removed one matches was moved or changed only a literal.
  LC_ALL=C comm -23 "$TEMPORARY_DIRECTORY/test-added" "$TEMPORARY_DIRECTORY/removed-sorted" >"$TEMPORARY_DIRECTORY/test-gained"
  ABSENCE="$ABSENCE_PATTERN" DECLARATION="$DECLARATION_PATTERN" LC_ALL=C awk -F '\t' '
    FILENAME ~ /\/test-gained$/ { gained[$0]++; next }
    FILENAME ~ /\/test-lost$/ { lost[$0]++; next }
    { text = substr($0, length($1) + 2) }
    FILENAME ~ /\/added-by-hunk$/ {
      if ($1 != hunk) { hunk = $1; opener = "" }
      if (text ~ /^(\/\/|\/?\*)/) next
      if (text ~ /(^|[^A-Za-z0-9_])expect(\.[A-Za-z]+)*[[:space:]]*\(/) { opener = text; is_new = 0 }
      if (gained[text] > 0) is_new = 1
      if (opener == "" || text !~ ENVIRON["ABSENCE"] || !is_new) next
      if (gained[opener] > 0) gained[opener]--
      else lost[opener]++
      credit[kind(hunk, opener)]++
      next
    }
    text ~ /expect/ && lost[text] > 0 && credit[kind($1, text)] > 0 { lost[text]--; credit[kind($1, text)]-- }
    function kind(in_hunk, line) { return in_hunk (line ~ ENVIRON["DECLARATION"] ? " declaration" : " assertion") }
    END { for (text in lost) while (lost[text]-- > 0) print text }
  ' "$TEMPORARY_DIRECTORY/test-gained" "$TEMPORARY_DIRECTORY/test-lost" "$TEMPORARY_DIRECTORY/added-by-hunk" "$TEMPORARY_DIRECTORY/removed-by-hunk" >"$TEMPORARY_DIRECTORY/test-kept" &&
    LC_ALL=C sort -o "$TEMPORARY_DIRECTORY/test-kept" "$TEMPORARY_DIRECTORY/test-kept" &&
    mv "$TEMPORARY_DIRECTORY/test-kept" "$TEMPORARY_DIRECTORY/test-lost"
}

# refuse_lost_tests <from> <to> <named-text-file> <exempt-paths-file>: compares
# two trees and adds a test-deleted, assertion-removed or test-disabled error for
# each test file that earned one. A test file <named-text-file> names (see
# names_test_file), or whose path is a line of <exempt-paths-file>, is not judged.
# A removed line counts when its masked text is not added back in the same file,
# and an added marker line when its masked text was not removed from it, each
# compared as a multiset: one line makes up for one line, never more. With
# MAY_REPLACE_IN_STORIES set, forgive_replaced_assertions then adjusts a story's
# lost lines.
refuse_lost_tests() {
  local from="$1" to="$2" named_file="$3" exempt_file="$4"
  local status file_path disable_pattern
  _git diff --no-ext-diff --no-renames --name-status -z "$from" "$to" -- >"$TEMPORARY_DIRECTORY/changed-tests" || {
    add_error bad-input "cannot list the test files changed in $ROOT"
    return 0
  }
  while IFS= read -r -d '' status && IFS= read -r -d '' file_path; do
    grep -Eq -- "$TEST_PATH_PATTERN" <<<"$file_path" || continue
    grep -Fxq -- "$file_path" "$exempt_file" && continue
    names_test_file "$file_path" "$named_file" && continue
    if [ "$status" = D ]; then
      add_error test-deleted "$file_path"
      continue
    fi
    _git diff --no-ext-diff --no-textconv --no-renames --no-color --text -U0 --inter-hunk-context=0 "$from" "$to" -- ":(literal)$file_path" \
      >"$TEMPORARY_DIRECTORY/test-diff" || {
      add_error bad-input "cannot diff the test file $file_path"
      continue
    }
    # Only lines inside a hunk, so a removed line that starts with a dash counts
    # and the file headers do not.
    awk '/^@@/ { in_hunk = 1; next } in_hunk && /^\+/ { print substr($0, 2) }' "$TEMPORARY_DIRECTORY/test-diff" \
      >"$TEMPORARY_DIRECTORY/added-lines"
    awk '/^@@/ { in_hunk = 1; next } in_hunk && /^-/ { print substr($0, 2) }' "$TEMPORARY_DIRECTORY/test-diff" \
      >"$TEMPORARY_DIRECTORY/removed-lines"
    mask_literals <"$TEMPORARY_DIRECTORY/added-lines" | LC_ALL=C sort >"$TEMPORARY_DIRECTORY/test-added"
    LC_ALL=C grep -E -- "$ASSERTION_PATTERN" "$TEMPORARY_DIRECTORY/removed-lines" |
      mask_literals | LC_ALL=C sort >"$TEMPORARY_DIRECTORY/test-removed"
    LC_ALL=C comm -23 "$TEMPORARY_DIRECTORY/test-removed" "$TEMPORARY_DIRECTORY/test-added" >"$TEMPORARY_DIRECTORY/test-lost"
    if [ -n "$MAY_REPLACE_IN_STORIES" ]; then
      case "$file_path" in
        *.stories.[jt]s | *.stories.[jt]sx)
          forgive_replaced_assertions || add_error bad-input "cannot compare the assertions of $file_path"
          ;;
      esac
    fi
    add_line_errors assertion-removed "$file_path" "$TEMPORARY_DIRECTORY/test-lost"
    # A new file disables no test that ran before.
    [ "$status" != A ] || continue
    case "$file_path" in
      *.bats | *.bash | *.sh) disable_pattern="$SHELL_DISABLE_PATTERN" ;;
      *.[jt]s | *.[jt]sx | *.[cm][jt]s | *.[cm][jt]sx) disable_pattern="$SCRIPT_DISABLE_PATTERN" ;;
      *) continue ;;
    esac
    LC_ALL=C grep -E -- "$disable_pattern" "$TEMPORARY_DIRECTORY/added-lines" |
      mask_literals | LC_ALL=C sort >"$TEMPORARY_DIRECTORY/markers-added"
    mask_literals <"$TEMPORARY_DIRECTORY/removed-lines" | LC_ALL=C sort >"$TEMPORARY_DIRECTORY/all-removed"
    LC_ALL=C comm -23 "$TEMPORARY_DIRECTORY/markers-added" "$TEMPORARY_DIRECTORY/all-removed" >"$TEMPORARY_DIRECTORY/markers-new"
    add_line_errors test-disabled "$file_path" "$TEMPORARY_DIRECTORY/markers-new"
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

# `check --writer-snapshot <tree>` and its sibling form: judges only what
# changed between that tree and the working content, with no name and no path exempt.
command_writer_check() {
  local working_tree
  [ -n "$ROOT" ] || die_usage 'check --writer-snapshot or --writer-sibling-snapshot needs --root'
  TEMPORARY_DIRECTORY="$(mktemp -d "${TMPDIR:-/tmp}/audit-fix-verify-writer.XXXXXX")" || exit 1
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
