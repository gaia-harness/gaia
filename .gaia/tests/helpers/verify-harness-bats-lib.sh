# shellcheck shell=bash
# File-wide: the runner's globals are assigned in the runner, the pattern is
# read there, and verify_report_outcome and the other shared functions come
# from verify-harness-lib.sh, sourced first.
# shellcheck disable=SC2154,SC2034
#
# Private to .gaia/tests/verify-harness.sh: the two bats steps. Sourced by that
# runner after verify-harness-lib.sh, and by the whole-tree mark guard for the
# three patterns only. Defines functions, the patterns and the whole-tree skip
# reasons only. Maintainer-only:
# .gaia/tests is release-excluded wholesale.

# The whole-tree mark, in its two spellings: a file tag marks every test in the
# suite, a test tag marks the one test below it. These three patterns are the
# one definition of the marked set: the runner, the mark guard and the
# authoring rule read them from here and restate none of them.
verify_whole_tree_file_mark_pattern='^# bats file_tags=([^,]*,)*whole-tree(,|$)'
verify_whole_tree_test_mark_pattern='^# bats test_tags=([^,]*,)*whole-tree(,|$)'
verify_whole_tree_mark_pattern='^# bats (file|test)_tags=([^,]*,)*whole-tree(,|$)'

# A marked suite's declared read scope: one line before the first @test whose
# operands, after the prefix, are each a repository-relative directory ending
# in "/" or one file. Delta mode skips a declared suite whose scope misses the
# delta; the mark guard holds the reads it recognizes inside the scope, and
# the author lists every other tracked input.
verify_whole_tree_read_scope_pattern='^# whole-tree-reads:'

# The whole-tree step's skip reasons that still leave every marked suite
# verified at that head: each ran under bats selected, none existed, or each
# declared a read scope the delta missed. Any other skip of the step means a
# marked suite never ran there.
verify_whole_tree_out_of_scope_reason='every marked suite left to run declares a read scope the delta misses'
verify_whole_tree_all_selected_reason='every marked suite runs in full under bats selected'
verify_whole_tree_none_marked_reason='no tracked suite carries the whole-tree mark'

# verify_chain_ran_whole_tree <record>: succeed only when the pass record and
# every record in its delta chain ran the whole-tree step or skipped it for a
# reason above. A delta checks only its own paths against each read scope, so
# a skipped suite is verified only if the record it extends ran it. A record
# that cannot be read fails.
verify_chain_ran_whole_tree() {
  local record="$1" chain_record
  [ -f "$record" ] || return 1
  for chain_record in "$record" "${record%.json}.chain"/*.json; do
    [ -f "$chain_record" ] || continue
    jq -e \
      --arg out_of_scope "$verify_whole_tree_out_of_scope_reason" \
      --arg all_selected "$verify_whole_tree_all_selected_reason" \
      --arg none_marked "$verify_whole_tree_none_marked_reason" \
      '[(.skipped // [])[] | select(startswith("bats whole-tree: ")) | ltrimstr("bats whole-tree: ")
        | select(. != $out_of_scope and . != $all_selected and . != $none_marked)] | length == 0' \
      "$chain_record" >/dev/null 2>&1 || return 1
  done
}

# The installed-dependencies mark, file-level only: a suite whose tests read the
# installed node_modules carries it, and the change-scoped legs run such a suite
# in full on a dependency bump. The mark guard derives the set and reads this.
verify_installed_dependencies_mark_pattern='^# bats file_tags=([^,]*,)*installed-dependencies(,|$)'

# verify_junit <mode> <suites-file> <report-file>
#   failures: "<suite path>\t<test name>" per failing testcase
#   statements: "<suite path>\t<test name>\t<statement>" per failing testcase,
#             the statement being the source text bats names as the one that
#             failed, empty when the failure text names none. Source text, not
#             a path or a status, so a HEAD run and a base run compare equal
#             only when the failing statement's text matches.
#   passes:   "<suite path>\t<test name>" per testcase that ran and passed
#   missing:  each suite with no testsuite entry in the report
# The report names a suite relative to the common directory of the suites run
# and a testcase by its classname, so a failure maps back to its suite path
# through the "in test file <path>," its failure text carries when it has one,
# and otherwise by the unique suite whose path ends with that name.
verify_junit() {
  local mode="$1" suites_file="$2" report_file="$3"
  [ -f "$report_file" ] || {
    [ "$mode" = missing ] && cat "$suites_file"
    return 0
  }
  awk -v mode="$mode" '
    function attribute(line, key,   start, value) {
      if (!match(line, " " key "=\"[^\"]*\"")) return ""
      return substr(line, RSTART + length(key) + 3, RLENGTH - length(key) - 4)
    }
    function unescape(text) {
      gsub(/&lt;/, "<", text); gsub(/&gt;/, ">", text); gsub(/&quot;/, "\"", text)
      gsub(/&#39;/, "\047", text); gsub(/&apos;/, "\047", text); gsub(/&amp;/, "\\&", text)
      return text
    }
    function ends_with(path, name) {
      return path == name || (length(path) > length(name) && substr(path, length(path) - length(name)) == "/" name)
    }
    function suite_for(name, failure_path,   index_number, match_count, found) {
      if (failure_path != "") for (index_number = 1; index_number <= suite_count; index_number++) if (suites[index_number] == failure_path) return failure_path
      match_count = 0
      for (index_number = 1; index_number <= suite_count; index_number++) if (ends_with(suites[index_number], name)) { match_count++; found = suites[index_number] }
      if (match_count == 1) return found
      if (failure_path != "") return failure_path
      return name
    }
    FNR == NR { suites[++suite_count] = $0; next }
    /<testsuite / { reported[unescape(attribute($0, "name"))] = 1 }
    /<testcase / {
      classname = unescape(attribute($0, "classname")); test_name = unescape(attribute($0, "name"))
      open = ($0 !~ /\/>[[:space:]]*$/); failed = 0; skipped = 0; failure_path = ""; statement = ""; statement_read = 0
      if (!open && mode == "passes") print suite_for(classname, "") "\t" test_name
    }
    open && (/<failure/ || /<error/) { failed = 1 }
    open && /<skipped/ { skipped = 1 }
    open && failed && failure_path == "" && match($0, /in test file [^,]*, line/) {
      failure_path = unescape(substr($0, RSTART + 13, RLENGTH - 19))
    }
    # bats prints the failing command as two spaces, a backtick, its source
    # text, a closing quote and " failed", with " with status N" when known.
    open && failed && !statement_read && /^[[:space:]]*`/ {
      statement = unescape($0)
      sub(/^[[:space:]]*`/, "", statement)
      sub("\047 failed( with status [0-9]+)?$", "", statement)
      statement_read = 1
    }
    /<\/testcase>/ {
      if (open && failed && mode == "failures") print suite_for(classname, failure_path) "\t" test_name
      if (open && failed && mode == "statements") print suite_for(classname, failure_path) "\t" test_name "\t" statement
      if (open && !failed && !skipped && mode == "passes") print suite_for(classname, "") "\t" test_name
      open = 0; failed = 0; skipped = 0
    }
    END {
      if (mode != "missing") exit
      for (index_number = 1; index_number <= suite_count; index_number++) {
        seen = 0
        for (name in reported) if (ends_with(suites[index_number], name)) seen = 1
        if (!seen) print suites[index_number]
      }
    }
  ' "$suites_file" "$report_file"
}

# verify_invoke_bats <tree> <suites-file> <report-directory> <output> <error> [<name-filter>] [<tag-filter>]
verify_invoke_bats() {
  local tree="$1" suites_file="$2" report_directory="$3" output_file="$4" error_file="$5" filter="${6:-}"
  local tag_filter="${7:-}"
  local suite_path
  local -a suite_arguments filter_arguments tag_arguments
  suite_arguments=()
  filter_arguments=()
  tag_arguments=()
  while IFS= read -r suite_path; do
    [ -n "$suite_path" ] && suite_arguments+=("$suite_path")
  done <"$suites_file"
  [ -n "$filter" ] && filter_arguments=(--filter "$filter")
  [ -n "$tag_filter" ] && tag_arguments=(--filter-tags "$tag_filter")
  (cd "$tree" && bash "$tree/.gaia/scripts/bats5.sh" --jobs 8 --report-formatter junit \
    --output "$report_directory" ${filter_arguments[@]+"${filter_arguments[@]}"} \
    ${tag_arguments[@]+"${tag_arguments[@]}"} \
    ${suite_arguments[@]+"${suite_arguments[@]}"}) </dev/null >"$output_file" 2>"$error_file"
}

# verify_escape_regex: a test name as an anchored-safe extended regex literal.
verify_escape_regex() {
  printf '%s\n' "$1" | sed -e 's/[][\.^$*+?(){}|]/\\&/g'
}

# verify_name_filter <failures-file>: one anchored --filter over every failing
# test name, so a re-run runs exactly those tests and nothing else.
verify_name_filter() {
  local test_name filter=""
  while IFS= read -r test_name; do
    filter="$filter${filter:+|}$(verify_escape_regex "$test_name")"
  done < <(awk -F'\t' '{ print $2 }' "$1" | LC_ALL=C sort -u)
  printf '^(%s)$\n' "$filter"
}

# verify_isolate_flaky <tree> <failures-file> <head-items> <flaky-items>
# Re-runs the failing names alone at HEAD, in the same tree, the way the base
# re-run runs them. A wall-clock budget test can fail under the step's parallel
# load and pass alone, and comparing that load failure with a base re-run that
# runs alone would read a flake as new. A test is flaky only when the isolated
# report shows it ran and passed; one that fails again, was not run, or sits
# in a report that never appeared stays a failure. Flaky tests go to
# <flaky-items> and leave the failures and head-items files, edited in place.
verify_isolate_flaky() {
  local tree="$1" failures_file="$2" head_items="$3" flaky_items="$4"
  local isolated_suites isolated_report isolated_output isolated_error passed_items
  isolated_suites="$(mktemp "$run_temporary_directory/suites.XXXXXX")"
  isolated_report="$(mktemp -d "$run_temporary_directory/junit.XXXXXX")"
  isolated_output="$(mktemp "$run_temporary_directory/output.XXXXXX")"
  isolated_error="$(mktemp "$run_temporary_directory/error.XXXXXX")"
  passed_items="$(mktemp "$run_temporary_directory/items.XXXXXX")"
  awk -F'\t' '{ print $1 }' "$failures_file" | LC_ALL=C sort -u >"$isolated_suites"
  verify_invoke_bats "$tree" "$isolated_suites" "$isolated_report" "$isolated_output" "$isolated_error" \
    "$(verify_name_filter "$failures_file")"
  verify_junit passes "$isolated_suites" "$isolated_report/report.xml" \
    | awk -F'\t' '{ print $1 ": " $2 }' | LC_ALL=C sort -u >"$passed_items"
  LC_ALL=C comm -12 "$head_items" "$passed_items" >"$flaky_items"
  [ -s "$flaky_items" ] || return 0
  cat "$flaky_items" >>"$flaky_list_file"
  LC_ALL=C comm -23 "$head_items" "$flaky_items" >"$head_items.kept"
  mv "$head_items.kept" "$head_items"
  awk -F'\t' 'FNR == NR { flaky[$0] = 1; next } !(($1 ": " $2) in flaky)' "$flaky_items" "$failures_file" \
    >"$failures_file.kept"
  mv "$failures_file.kept" "$failures_file"
}

# verify_print_flaky <label> <flaky-items>: one loud line per flaky test.
verify_print_flaky() {
  local flaky_item
  while IFS= read -r flaky_item; do
    printf 'FLAKY  %s: %s failed under parallel load and passed when re-run alone\n' "$1" "$flaky_item"
  done <"$2"
}

# verify_run_bats_step <label> <tree> <suites-file> <merge-base|""> [<tag-filter>]
# A tag filter narrows the HEAD run and the load-failure base re-run to the
# tagged tests; the flaky isolation and the name-filtered base re-run filter by
# exact failing test name instead and carry none.
verify_run_bats_step() {
  local label="$1" tree="$2" suites_file="$3" merge_base="$4" tag_filter="${5:-}"
  local reproduce_prefix="bash .gaia/scripts/bats5.sh " base_tag_filter=""
  local report_directory output_file error_file status start_seconds elapsed failures_file
  local head_items base_items base_tree base_suites base_report base_output base_error base_status=""
  local base_elapsed=0 short_base="" suite_path filter="" load_failure=0 reproduce_suites flaky_items
  local head_statements base_statements differing_items="" untrusted_items
  report_directory="$(mktemp -d "$run_temporary_directory/junit.XXXXXX")"
  output_file="$(mktemp "$run_temporary_directory/output.XXXXXX")"
  error_file="$(mktemp "$run_temporary_directory/error.XXXXXX")"
  start_seconds="$SECONDS"
  verify_invoke_bats "$tree" "$suites_file" "$report_directory" "$output_file" "$error_file" "" "$tag_filter"
  status=$?
  elapsed=$((SECONDS - start_seconds))
  # bats5.sh's bash-3.2 and serial-run warnings, relayed as written.
  cat "$error_file" >&2
  if [ "$status" -eq 0 ]; then
    printf 'PASS  %s (%ss)\n' "$label" "$elapsed"
    return 0
  fi
  failures_file="$(mktemp "$run_temporary_directory/failures.XXXXXX")"
  head_items="$(mktemp "$run_temporary_directory/items.XXXXXX")"
  base_items="$(mktemp "$run_temporary_directory/items.XXXXXX")"
  verify_junit failures "$suites_file" "$report_directory/report.xml" >"$failures_file"
  if [ -s "$failures_file" ]; then
    awk -F'\t' '{ print $1 ": " $2 }' "$failures_file" | LC_ALL=C sort -u >"$head_items"
  else
    load_failure=1
    verify_junit missing "$suites_file" "$report_directory/report.xml" >"$failures_file"
    [ -s "$failures_file" ] || cp "$suites_file" "$failures_file"
    awk '{ print $0 ": suite failed to run (see bats output)" }' "$failures_file" | LC_ALL=C sort -u >"$head_items"
    cat "$error_file" >>"$output_file"
  fi
  flaky_items="$(mktemp "$run_temporary_directory/items.XXXXXX")"
  # A load failure names no test to re-run alone, so it goes straight to the
  # base comparison.
  [ "$load_failure" -eq 0 ] && verify_isolate_flaky "$tree" "$failures_file" "$head_items" "$flaky_items"
  if [ ! -s "$head_items" ]; then
    printf 'PASS  %s (%ss)\n' "$label" "$elapsed"
    verify_print_flaky "$label" "$flaky_items"
    return 0
  fi
  verify_print_flaky "$label" "$flaky_items"
  verify_no_base_reason="no merge base with refs/remotes/origin/main"
  if [ -n "$merge_base" ]; then
    if base_tree="$(verify_base_worktree "$merge_base")"; then
      short_base="$(verify_short_sha "$merge_base")"
      base_suites="$(mktemp "$run_temporary_directory/suites.XXXXXX")"
      base_report="$(mktemp -d "$run_temporary_directory/junit.XXXXXX")"
      base_output="$(mktemp "$run_temporary_directory/output.XXXXXX")"
      base_error="$(mktemp "$run_temporary_directory/error.XXXXXX")"
      # A suite absent at the base cannot reproduce anything: its items stay new.
      awk -F'\t' '{ print $1 }' "$failures_file" | LC_ALL=C sort -u | while IFS= read -r suite_path; do
        [ -f "$base_tree/$suite_path" ] && printf '%s\n' "$suite_path"
      done >"$base_suites"
      if [ "$load_failure" -eq 0 ]; then
        filter="$(verify_name_filter "$failures_file")"
      else
        base_tag_filter="$tag_filter"
      fi
      if [ -s "$base_suites" ]; then
        start_seconds="$SECONDS"
        # The base tree's node_modules are links to the verified tree's, which
        # pnpm's pre-run dependency check judges stale for the new path. It
        # then tries an install that cannot write through the link and prints
        # its error to stdout ahead of the command's own output. pnpm 12 reads
        # only the pnpm_config_ spelling of the setting.
        pnpm_config_verify_deps_before_run=false \
          verify_invoke_bats "$base_tree" "$base_suites" "$base_report" "$base_output" "$base_error" "$filter" "$base_tag_filter"
        base_status=$?
        base_elapsed=$((SECONDS - start_seconds))
        if [ "$load_failure" -eq 0 ]; then
          # Same test, same failing statement text: a base failure with other
          # text is a different failure. A statement repeated verbatim within
          # one test is not told apart.
          head_statements="$(mktemp "$run_temporary_directory/statements.XXXXXX")"
          base_statements="$(mktemp "$run_temporary_directory/statements.XXXXXX")"
          differing_items="$(mktemp "$run_temporary_directory/items.XXXXXX")"
          verify_junit statements "$suites_file" "$report_directory/report.xml" | LC_ALL=C sort -u >"$head_statements"
          verify_junit statements "$base_suites" "$base_report/report.xml" | LC_ALL=C sort -u >"$base_statements"
          LC_ALL=C comm -12 "$head_statements" "$base_statements" \
            | awk -F'\t' '{ print $1 ": " $2 }' | LC_ALL=C sort -u >"$base_items"
          verify_junit failures "$base_suites" "$base_report/report.xml" \
            | awk -F'\t' '{ print $1 ": " $2 }' | LC_ALL=C sort -u \
            | LC_ALL=C comm -23 - "$base_items" | LC_ALL=C comm -12 - "$head_items" >"$differing_items"
        elif [ "$base_status" -ne 0 ] \
          && [ -z "$(verify_junit failures "$base_suites" "$base_report/report.xml")" ]; then
          # The base fails to run the same suites too.
          awk '{ print $0 ": suite failed to run (see bats output)" }' "$base_suites" | LC_ALL=C sort -u >"$base_items"
        fi
      else
        base_status=0
      fi
    else
      verify_no_base_reason="the merge-base worktree could not be created"
    fi
  fi
  [ -n "$tag_filter" ] && reproduce_prefix="${reproduce_prefix}--filter-tags $tag_filter "
  reproduce_suites="$(awk -F'\t' '{ print $1 }' "$failures_file" | LC_ALL=C sort -u | tr '\n' ' ')"
  if [ "$load_failure" -eq 1 ]; then
    # Load failures print bats' own output as the detail, so the items list
    # is the head of it and the raw output follows.
    cat "$head_items" "$output_file" >"$output_file.detail"
    mv "$output_file.detail" "$output_file"
  else
    cp "$head_items" "$output_file"
  fi
  untrusted_items="$(mktemp "$run_temporary_directory/items.XXXXXX")"
  if [ -n "$base_status" ]; then
    verify_dependency_reading_items "$tree" "$merge_base" "$head_items" >"$untrusted_items"
  fi
  verify_report_outcome "$label" "$elapsed" "$head_items" "$base_items" "$base_status" "$base_elapsed" \
    "$short_base" "$output_file" "${reproduce_prefix}${reproduce_suites}< /dev/null" \
    "$untrusted_items" "$differing_items"
}

# verify_dependency_reading_items <tree> <merge-base> <items>: the items whose
# suite carries the installed-dependencies mark, sorted, when the tree differs
# from the merge base in a dependency manifest; nothing otherwise.
verify_dependency_reading_items() {
  local tree="$1" merge_base="$2" items="$3" item suite_path
  verify_dependency_manifest_differs "$tree" "$merge_base" || return 0
  while IFS= read -r item; do
    suite_path="${item%%: *}"
    [ -f "$tree/$suite_path" ] && grep -qE "$verify_installed_dependencies_mark_pattern" "$tree/$suite_path" \
      && printf '%s\n' "$item"
  done <"$items" | LC_ALL=C sort -u
}

# verify_read_scope_misses <tree> <suite> <NUL-delimited delta file>: succeed
# only when the suite declares a read scope and no delta path falls inside it.
# Fails, so the suite runs, on no declaration, an operand the guard would
# refuse, or an unreadable file.
verify_read_scope_misses() {
  local tree="$1" suite="$2" delta_file="$3" scope_line operand delta_path
  local -a operands
  scope_line="$(grep -m 1 -E "$verify_whole_tree_read_scope_pattern" "$tree/$suite" 2>/dev/null)" || return 1
  scope_line="${scope_line#"${verify_whole_tree_read_scope_pattern#^}"}"
  scope_line="${scope_line%$'\r'}"
  read -r -a operands <<<"$scope_line"
  [ "${#operands[@]}" -gt 0 ] || return 1
  for operand in "${operands[@]}"; do
    # Only a plain path can equal or prefix the normalized paths git lists:
    # brace, extglob or a doubled slash never meets one, so the suite would be
    # skipped on every delta.
    case "$operand" in
      *[!A-Za-z0-9._@+/-]* | *//* | /* | ../* | */../* | */.. | ./* | */./* | */. | .. | .) return 1 ;;
      */) ;;
      # A directory spelled without the trailing / would be matched as one
      # file, so no change under it would ever meet the scope.
      *) [ -d "$tree/$operand" ] && return 1 ;;
    esac
  done
  [ -r "$delta_file" ] || return 1
  while IFS= read -r -d '' delta_path; do
    for operand in "${operands[@]}"; do
      case "$operand" in
        */) [ "${delta_path#"$operand"}" != "$delta_path" ] && return 1 ;;
        *) [ "$delta_path" = "$operand" ] && return 1 ;;
      esac
    done
  done <"$delta_file"
  return 0
}

# verify_marked_suites <tree>: every tracked suite carrying the whole-tree mark.
verify_marked_suites() {
  local status
  git -C "$1" grep -l -E "$verify_whole_tree_mark_pattern" -- '*.bats'
  status=$?
  [ "$status" -le 1 ]
}
