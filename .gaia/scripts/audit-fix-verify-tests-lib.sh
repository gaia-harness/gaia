# shellcheck shell=bash
#
# The lost-test checks of audit-fix-verify.sh: refuse a delta that deletes a
# test file, removes an assertion or test declaration line, or adds a marker that
# stops tests running, and one whose fix for a weak test loses a test, or changes
# one that no entry names, in that test's own file or another.
# Sourced only by audit-fix-verify.sh from its own directory, so a pinned copy
# sources the pinned library. That script's header states what the check judges,
# what it exempts and what it misses.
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

# The further forms refused in a weak test's own file: a skip, only or todo
# option, a skip called on or destructured from the test context, a return with
# no value (in bats, `return 0` too), and Storybook's `!test` tag. A number after
# a skip, or an array after the option, is a query's paging or a filter, not a
# test's. The list is closed on purpose: it catches an honest fixer's mistake,
# and the test judge's last look records what passes it.
WEAK_TEST_DISABLE_PATTERN="($SCRIPT_DISABLE_PATTERN|"'(^|[^A-Za-z0-9_])(skip|only|todo)[[:space:]]*:[[:space:]]*[^[:space:]0-9[]|(^|[^A-Za-z0-9_])skip[[:space:]]*\(([^0-9]|$)|(^|[^A-Za-z0-9_$.])return[[:space:]]*([;}]|$)|["`'"'"']!test["`'"'"'])'
WEAK_BATS_DISABLE_PATTERN="($SHELL_DISABLE_PATTERN|"'(^|[;&|{)]|(^|[[:space:]])(then|else|do)[[:space:]])[[:space:]]*return([[:space:]]+0)?[[:space:]]*([;&|}]|$))'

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

# Parts a line's masked text from its text as written.
MASK_SEPARATOR=$'\001'

# join_assertions: puts each expect statement that wraps on one line, so two
# assertions never match by the `expect(` they both open with. Each line in and
# out is masked text, $MASK_SEPARATOR and the text as written; only the masked
# text is judged. A line ending in a semicolon always ends the statement: an
# unbalanced parenthesis, in a regex say, cannot swallow the assertions after it.
join_assertions() {
  LC_ALL=C awk -F "$MASK_SEPARATOR" -v OFS="$MASK_SEPARATOR" '
    function depth_change(line) { return gsub(/\(/, "", line) - gsub(/\)/, "", line) }
    function joined(text, gap, part) { text = text gap part; gsub(/, *\)/, ")", text); return text }
    function flush() { if (statement != "") print statement, written; statement = "" }
    $1 ~ /^(\/\/|\/?\*)/ { if (statement == "" || depth <= 0) { flush(); print }; next }
    statement != "" && (depth > 0 || $1 ~ /^\./) {
      gap = statement ~ /,$/ ? " " : ""
      statement = joined(statement, gap, $1)
      written = joined(written, gap, $2)
      depth += depth_change($1)
      if ($1 ~ /;$/) flush()
      next
    }
    { flush() }
    $1 ~ /expect(\.[A-Za-z]+)*[[:space:]]*\(/ && $1 !~ /;$/ { statement = $1; written = $2; depth = depth_change($1); next }
    { print }
    END { flush() }
  '
}

# list_story_losses <diff-file>: prints the assertions a diff of two joined
# stories lost, whole assertions compared. Each new absence assertion makes up
# for one lost in the same hunk; a line that declares a test is made up for only
# by one that declares a test too. A hunk that holds one masked text both removed
# and added makes up for nothing: that line changed only in a literal, so the
# lines on its two sides are not next to each other.
list_story_losses() {
  ABSENCE="$ABSENCE_PATTERN" ASSERTION="$ASSERTION_PATTERN" DECLARATION="$DECLARATION_PATTERN" LC_ALL=C awk -F "$MASK_SEPARATOR" '
    function kind(i) { return hunk[i] (text[i] ~ ENVIRON["DECLARATION"] ? " declaration" : " assertion") }
    # expect.objectContaining( and its like are arguments, not assertions.
    function holds_one_expect(line) { return gsub(/expect(\.(soft|poll|element))?[[:space:]]*\(/, "", line) == 1 }
    /^@@/ { hunks++; next }
    !hunks || !/^[-+]/ { next }
    {
      count++
      hunk[count] = hunks
      sign[count] = substr($1, 1, 1)
      text[count] = substr($1, 2)
      net[text[count]] += sign[count] == "+" ? 1 : -1
      if (sign[count] == "-") removed[hunks, text[count]] = 1
      else if ((hunks, text[count]) in removed) spans_unchanged[hunks] = 1
    }
    END {
      for (i = 1; i <= count; i++)
        if (sign[i] == "+" && !(hunk[i] in spans_unchanged) && net[text[i]] > 0 && text[i] ~ ENVIRON["ABSENCE"] && holds_one_expect(text[i]) && text[i] !~ /^(\/\/|\/?\*)/) {
          net[text[i]]--
          credit[kind(i)]++
        }
      for (i = 1; i <= count; i++)
        if (sign[i] == "-" && net[text[i]] < 0 && holds_one_expect(text[i]) && credit[kind(i)] > 0) {
          net[text[i]]++
          credit[kind(i)]--
        }
      for (i = 1; i <= count; i++)
        if (sign[i] == "-" && net[text[i]] < 0 && text[i] ~ ENVIRON["ASSERTION"]) {
          net[text[i]]++
          print text[i]
        }
    }
  ' "$1"
}

# find_story_losses <from> <to> <path>: writes to $TEMPORARY_DIRECTORY/test-lost
# the assertions a story lost between two trees. The masked text is compared
# first. Masked, assertions that differ only in a literal are one line repeated,
# and diff may pair the wrong two, so a loss counts only when the text as
# written shows one too. Returns non-zero when the two versions cannot be
# compared.
find_story_losses() {
  local side tree
  for side in before after; do
    tree="$1"
    [ "$side" = before ] || tree="$2"
    _git cat-file blob "$tree:$3" >"$TEMPORARY_DIRECTORY/story" || return 1
    LC_ALL=C sed -E 's/^[[:space:]]*//;s/[[:space:]]*$//' <"$TEMPORARY_DIRECTORY/story" >"$TEMPORARY_DIRECTORY/story-written" || return 1
    mask_literals <"$TEMPORARY_DIRECTORY/story-written" >"$TEMPORARY_DIRECTORY/story-masked" || return 1
    LC_ALL=C paste -d "$MASK_SEPARATOR" "$TEMPORARY_DIRECTORY/story-masked" "$TEMPORARY_DIRECTORY/story-written" >"$TEMPORARY_DIRECTORY/story-lines" || return 1
    join_assertions <"$TEMPORARY_DIRECTORY/story-lines" >"$TEMPORARY_DIRECTORY/story-$side" || return 1
    LC_ALL=C cut -d "$MASK_SEPARATOR" -f 1 <"$TEMPORARY_DIRECTORY/story-$side" >"$TEMPORARY_DIRECTORY/story-$side-masked" || return 1
  done
  diff -a -U0 "$TEMPORARY_DIRECTORY/story-before-masked" "$TEMPORARY_DIRECTORY/story-after-masked" >"$TEMPORARY_DIRECTORY/story-diff"
  [ "$?" -le 1 ] || return 1
  list_story_losses "$TEMPORARY_DIRECTORY/story-diff" >"$TEMPORARY_DIRECTORY/test-lost" || return 1
  [ -s "$TEMPORARY_DIRECTORY/test-lost" ] || return 0
  diff -a -U0 "$TEMPORARY_DIRECTORY/story-before" "$TEMPORARY_DIRECTORY/story-after" >"$TEMPORARY_DIRECTORY/story-diff"
  [ "$?" -le 1 ] || return 1
  list_story_losses "$TEMPORARY_DIRECTORY/story-diff" >"$TEMPORARY_DIRECTORY/story-lost" || return 1
  [ -s "$TEMPORARY_DIRECTORY/story-lost" ] || : >"$TEMPORARY_DIRECTORY/test-lost"
}

# write_changed_lines <from> <to> <path>: writes the lines a file gained and lost
# between two trees to added-lines and removed-lines in $TEMPORARY_DIRECTORY.
write_changed_lines() {
  _git diff --no-ext-diff --no-textconv --no-renames --no-color --text -U0 "$1" "$2" -- ":(literal)$3" \
    >"$TEMPORARY_DIRECTORY/test-diff" || return 1
  # Only lines inside a hunk, so a removed line that starts with a dash counts
  # and the file headers do not.
  awk '/^@@/ { in_hunk = 1; next } in_hunk && /^\+/ { print substr($0, 2) }' "$TEMPORARY_DIRECTORY/test-diff" \
    >"$TEMPORARY_DIRECTORY/added-lines"
  awk '/^@@/ { in_hunk = 1; next } in_hunk && /^-/ { print substr($0, 2) }' "$TEMPORARY_DIRECTORY/test-diff" \
    >"$TEMPORARY_DIRECTORY/removed-lines"
}

# list_added_markers <pattern>: the lines of $TEMPORARY_DIRECTORY/added-lines that
# match it and make up for no removed line that matches it, each masked.
list_added_markers() {
  LC_ALL=C grep -E -- "$1" "$TEMPORARY_DIRECTORY/added-lines" |
    mask_literals | LC_ALL=C sort >"$TEMPORARY_DIRECTORY/markers-added"
  LC_ALL=C grep -E -- "$1" "$TEMPORARY_DIRECTORY/removed-lines" |
    mask_literals | LC_ALL=C sort >"$TEMPORARY_DIRECTORY/markers-removed"
  LC_ALL=C comm -23 "$TEMPORARY_DIRECTORY/markers-added" "$TEMPORARY_DIRECTORY/markers-removed"
}

# refuse_lost_tests <from> <to> <named-text-file> <exempt-paths-file>: compares
# two trees and adds a test-deleted, assertion-removed or test-disabled error for
# each test file that earned one. A test file <named-text-file> names (see
# names_test_file), or whose path is a line of <exempt-paths-file>, is not judged.
# A removed line counts when its masked text is not added back in the same file,
# and an added marker line when no removed marker line has its masked text, each
# compared as a multiset: one line makes up for one line, never more. With
# MAY_REPLACE_IN_STORIES set, find_story_losses finds a changed story's removed
# assertions instead.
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
    write_changed_lines "$from" "$to" "$file_path" || {
      add_error bad-input "cannot diff the test file $file_path"
      continue
    }
    mask_literals <"$TEMPORARY_DIRECTORY/added-lines" | LC_ALL=C sort >"$TEMPORARY_DIRECTORY/test-added"
    LC_ALL=C grep -E -- "$ASSERTION_PATTERN" "$TEMPORARY_DIRECTORY/removed-lines" |
      mask_literals | LC_ALL=C sort >"$TEMPORARY_DIRECTORY/test-removed"
    LC_ALL=C comm -23 "$TEMPORARY_DIRECTORY/test-removed" "$TEMPORARY_DIRECTORY/test-added" >"$TEMPORARY_DIRECTORY/test-lost"
    if [ -n "$MAY_REPLACE_IN_STORIES" ] && [ "$status" != A ]; then
      case "$file_path" in
        *.stories.[jt]s | *.stories.[jt]sx)
          find_story_losses "$from" "$to" "$file_path" || add_error bad-input "cannot compare the assertions of $file_path"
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
    list_added_markers "$disable_pattern" >"$TEMPORARY_DIRECTORY/markers-new"
    add_line_errors test-disabled "$file_path" "$TEMPORARY_DIRECTORY/markers-new"
  done <"$TEMPORARY_DIRECTORY/changed-tests"
  return 0
}

# list_tests <tree> <path> <out-file>: the file's tests, one JSON object each, by
# the extractor that lists the tests for the test judge, so a file it cannot
# read fails.
list_tests() {
  _git cat-file blob "$1:$2" >"$TEMPORARY_DIRECTORY/listed-test" || return 1
  (cd "$ROOT" && node .gaia/scripts/test-signals/extract-test-signals.mjs "$2" --stdin --report-unmatchable \
    <"$TEMPORARY_DIRECTORY/listed-test" 2>/dev/null) >"$3"
}

# list_test_losses <path> <named-text-file>: prints each weak test of the file
# that tests-before lacks, and what the tests in tests-after lack of those in
# tests-before: each one gone by its full name, each one whose signal changed
# though no entry names it, and one line when fewer tests with no literal title
# are left. A weak test's entry names it by
# the title weak-tests.ts gives; any other entry names every test of a file it
# licenses.
list_test_losses() {
  local is_licensed=false
  names_test_file "$1" "$2" && is_licensed=true
  jq -rn --arg path "$1" --argjson is_licensed "$is_licensed" \
    --slurpfile dispositions "$DISPOSITIONS_FILE" \
    --slurpfile before "$TEMPORARY_DIRECTORY/tests-before" \
    --slurpfile after "$TEMPORARY_DIRECTORY/tests-after" '
    def held($tests; $name): [$tests[] | select(.fullName == $name) | .signal];
    def count($signals; $signal): [$signals[] | select(. == $signal)] | length;
    [$dispositions[0].entries[] | select(.disposition == "fix" and .reason == "test-value" and .path == $path)
      | .title | ltrimstr("Weak test: ")] as $weak
    | ($weak[] | select(. as $name | held($before; $name) == []) | "the weak test \u0027\(.)\u0027 is not in it"),
    (([$before[] | .fullName // empty] | unique[]) as $name
    | held($before; $name) as $old
    | held($after; $name) as $new
    | if ($new | length) < ($old | length) then "the test \u0027\($name)\u0027 is gone"
      elif $is_licensed or any($weak[]; . == $name) then empty
      elif any($old[]; . as $signal | count($new; $signal) < count($old; $signal)) then
        "the test \u0027\($name)\u0027, which no entry names, was changed"
      else empty end)' || return 1
  jq -rn --slurpfile before "$TEMPORARY_DIRECTORY/tests-before" --slurpfile after "$TEMPORARY_DIRECTORY/tests-after" '
    def untitled($tests): [$tests[] | select(.unmatchable)] | length;
    if untitled($after) < untitled($before) then "a test with no literal title is gone" else empty end'
}

# add_test_losses <from> <to> <path> <named-text-file>: a weak-test-lost error for
# each test the file lost, or changed though no entry names it, and for a file
# whose tests cannot be listed, which returns 1.
add_test_losses() {
  if ! list_tests "$1" "$3" "$TEMPORARY_DIRECTORY/tests-before" ||
    ! list_tests "$2" "$3" "$TEMPORARY_DIRECTORY/tests-after" ||
    ! list_test_losses "$3" "$4" >"$TEMPORARY_DIRECTORY/tests-lost"; then
    add_error weak-test-lost "$3: its tests cannot be listed"
    return 1
  fi
  add_line_errors weak-test-lost "$3" "$TEMPORARY_DIRECTORY/tests-lost"
}

# refuse_lost_weak_tests <from> <to> <named-text-file> <exempt-paths-file>: a
# weak-test-lost error for each file of a test-value entry that is gone, lost a
# test, changed one no entry names, cannot be read or gained a line of its
# disable pattern. Such an entry names its own test file, which
# refuse_lost_tests reads as a license to remove the test, and only a person may
# allow that. The named text is that of the other entries. A test file in
# weak-fix-files, which command_check writes, gets the same comparison of its
# tests when neither the named text nor the exempt paths hold it.
refuse_lost_weak_tests() {
  local from="$1" to="$2" named_file="$3" exempt_file="$4" file_path disable_pattern
  while IFS= read -r file_path; do
    grep -Eq -- "$TEST_PATH_PATTERN" <<<"$file_path" || continue
    # The extractor reads no other language, such as a shell helper or a snapshot.
    grep -Eq -- '\.([cm]?[jt]sx?|bats)$' <<<"$file_path" || continue
    grep -Fxq -- "$file_path" "$exempt_file" && continue
    names_test_file "$file_path" "$named_file" && continue
    # A new file changes no test, and refuse_lost_tests reports a deleted one.
    _git cat-file -e "$from:$file_path" 2>/dev/null || continue
    _git cat-file -e "$to:$file_path" 2>/dev/null || continue
    add_test_losses "$from" "$to" "$file_path" "$named_file"
  done <"$TEMPORARY_DIRECTORY/weak-fix-files"
  while IFS= read -r file_path; do
    [ -n "$file_path" ] || continue
    _git diff --quiet "$from" "$to" -- ":(literal)$file_path" && continue
    if ! _git cat-file -e "$to:$file_path" 2>/dev/null; then
      add_error weak-test-lost "$file_path: the file was deleted"
      continue
    fi
    add_test_losses "$from" "$to" "$file_path" "$named_file" || continue
    write_changed_lines "$from" "$to" "$file_path" || {
      add_error weak-test-lost "$file_path: its change cannot be read"
      continue
    }
    disable_pattern="$WEAK_TEST_DISABLE_PATTERN"
    case "$file_path" in *.bats) disable_pattern="$WEAK_BATS_DISABLE_PATTERN" ;; esac
    list_added_markers "$disable_pattern" >"$TEMPORARY_DIRECTORY/markers-new"
    add_line_errors weak-test-lost "$file_path" "$TEMPORARY_DIRECTORY/markers-new"
  done < <(jq -r '[.entries[] | select(.disposition == "fix" and .reason == "test-value") | .path] | unique[]' "$DISPOSITIONS_FILE")
}

# The fixer's check: HEAD against the working content. Needs
# $TEMPORARY_DIRECTORY/extra, which command_check writes first.
check_test_deletions() {
  local working_tree
  # A weak test's texts are the test judge's, which can cite a test to fold it
  # into, so such an entry licenses its own file alone.
  {
    jq -r '.entries[] | select(.disposition == "fix" and .reason != "test-value")
      | .path, .title, .failure_mode, .suggested_fix, .direction, (.repair_paths // [])[]
      | select(type == "string")' "$DISPOSITIONS_FILE" >"$TEMPORARY_DIRECTORY/named-by-others" &&
      cp "$TEMPORARY_DIRECTORY/named-by-others" "$TEMPORARY_DIRECTORY/named" &&
      jq -r '.entries[] | select(.disposition == "fix" and .reason == "test-value") | .path' \
        "$DISPOSITIONS_FILE" >>"$TEMPORARY_DIRECTORY/named"
  } || {
    add_error bad-input "cannot read the fix entries of $DISPOSITIONS_FILE"
    return 0
  }
  working_tree="$(_working_tree_id)" && [ -n "$working_tree" ] || {
    add_error bad-input "cannot record the working tree in $ROOT"
    return 0
  }
  refuse_lost_tests HEAD "$working_tree" "$TEMPORARY_DIRECTORY/named" "$TEMPORARY_DIRECTORY/extra"
  refuse_lost_weak_tests HEAD "$working_tree" "$TEMPORARY_DIRECTORY/named-by-others" "$TEMPORARY_DIRECTORY/extra"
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
