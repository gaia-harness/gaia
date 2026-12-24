# shellcheck shell=bash
# File-wide: the runner's globals are assigned in the runner, the constants
# here are read there, and the single-quoted reproduce text is printed for a
# person, not expanded.
# shellcheck disable=SC2154,SC2034,SC2016
#
# Private to .gaia/tests/verify-harness.sh: sourced by that runner and by
# nothing else. Defines functions and constants only. The base worktree
# helpers live beside it in verify-harness-base-lib.sh, and the run record's
# step timing in verify-run-record.sh.
#
# The functions read the runner's globals:
#   verified_root            the checkout the run verifies
#   run_temporary_directory  scratch space, removed by the runner's trap
#   worktree_list_file       every temporary worktree, removed by the trap
#   symlink_list_file        every node_modules symlink, removed before its
#                            worktree so a forced removal never walks into the
#                            verified checkout's dependencies
#   base_worktree_map_file   "<base-commit> <path>" for each base worktree
#   new_failure_count        checks with at least one failure not shown pre-existing on the base
#   jq_missing, rsync_missing  the runner's tool probes, read by the distribution step
#
# Pre-existing classification never downgrades on doubt: an item counts as
# reproduced only when the re-run on the base commit positively shows it. A check
# absent at the base and a base re-run that cannot start both leave a failure
# new.
#
# Maintainer-only: .gaia/tests is release-excluded wholesale.

# git's well-known empty tree, the base of a parentless HEAD's range.
verify_empty_tree_object=4b825dc642cb6eb9a060e54bf8d69288fbee4904
# CI's fitness step (the `cli-tests` workflow) narrowed to its harness
# line-limit rules, which run in under a second. Unlike CI, it reads the
# tree's own suppression file, not the base branch's, so a pull request that
# suppresses its own breach passes here and still fails CI. The rules compare
# against verify_line_limit_base, the run's merge base or the base the audit
# driver names, appended as --base;
# with none they report nothing. In an audit's round
# verify_line_limit_audited_head is set too: only TypeScript files are then
# measured from that base, and every other file from the audited head, so a fix
# that takes one of those past the limit only as measured from the base passes
# here and fails CI.
verify_line_limit_command='./.gaia/cli/gaia fitness check --json --scope all --fail-on error --only authoring.harness --config .claude/gaia-fitness.json'
verify_line_limit_base=""
verify_line_limit_audited_head=""
# Raw failure output past this many lines is cut, with a pointer to the
# reproduce command; a full shell-lint report can run to hundreds of lines.
verify_detail_line_limit=200

verify_shell_lint_script=.gaia/tests/shell-lint.sh

# verify_delta_names_shell_lint_input <NUL-delimited delta file>: succeed when
# the delta changes an input that decides shell-lint's verdict over files the
# delta does not name, so narrowing to the delta would miss a finding the
# change creates elsewhere. Those inputs are the gate script itself, which
# holds the severity floors, the excluded codes and the discovery globs and
# sources nothing, and the linter's own config files,
# which it reads from each linted file's directory upward. The folded guards,
# their awk library and the helpers they source are not here: shell-lint.sh
# widens a guard that takes the delta back to the whole tree when the delta
# changes that guard's own sources, and the rest always scan the whole tree.
verify_delta_names_shell_lint_input() {
  local delta_path
  while IFS= read -r -d '' delta_path; do
    case "$delta_path" in
      "$verify_shell_lint_script" | .shellcheckrc | */.shellcheckrc | shellcheckrc | */shellcheckrc) return 0 ;;
    esac
  done <"$1"
  return 1
}

verify_git() {
  git -C "$verified_root" "$@"
}

# verify_is_harness_path <repo-relative path>
verify_is_harness_path() {
  case "$1" in
    .claude/* | .gaia/* | .github/* | .githooks/* | wiki/* | CLAUDE.md | */CLAUDE.md) return 0 ;;
  esac
  return 1
}

verify_short_sha() {
  git -C "$verified_root" rev-parse --short "$1" 2>/dev/null || printf '%s\n' "${1:0:7}"
}

verify_skip() {
  printf 'SKIP  %s: %s\n' "$1" "$2"
  verify_step_end "$1" skipped
}

verify_indent() {
  sed 's/^/  /' "$1"
}

# verify_print_raw_detail <output-file>: the check's own diagnostic, capped.
verify_print_raw_detail() {
  local output_file="$1" line_count
  line_count="$(wc -l <"$output_file" | tr -d ' ')"
  if [ "$line_count" -gt "$verify_detail_line_limit" ]; then
    head -n "$verify_detail_line_limit" "$output_file" | sed 's/^/  /'
    printf '  (%s more lines cut; run the reproduce command for the full output)\n' \
      "$((line_count - verify_detail_line_limit))"
  else
    sed 's/^/  /' "$output_file"
  fi
}

verify_label_for() {
  case "$1" in
    shell-lint) printf 'shell-lint' ;;
    line-limit) printf 'line-limit' ;;
    leak) printf 'release-scrub leak check' ;;
    files-present) printf '01-files-present' ;;
    marker-strip) printf '02-marker-strip' ;;
  esac
}

verify_reproduce_for() {
  case "$1" in
    shell-lint) printf 'bash %s' "$verify_shell_lint_script" ;;
    line-limit)
      printf '%s%s' "$verify_line_limit_command" "${verify_line_limit_base:+ --base $verify_line_limit_base}"
      printf '%s' "${verify_line_limit_audited_head:+  # for a file that is not TypeScript: --base $verify_line_limit_audited_head}"
      ;;
    leak) printf 'bash .gaia/tests/distribution/lib/build-staging.sh "$(mktemp -d)"' ;;
    files-present) printf 'bash .gaia/tests/distribution/01-files-present.sh' ;;
    marker-strip) printf 'bash .gaia/tests/distribution/02-marker-strip.sh' ;;
  esac
}

# verify_line_limit_errors <tree> <output-file> <base> <all|typescript|other>:
# append the errors measured from the base on files of that kind; non-zero when
# there is one, or when the lint gave no findings to read.
verify_line_limit_errors() {
  local tree="$1" output_file="$2" base="$3" file_kind="$4" lint_status
  # shellcheck disable=SC2086
  (cd "$tree" && $verify_line_limit_command ${base:+--base "$base"}) >"$output_file.json" 2>>"$output_file" </dev/null
  lint_status=$?
  [ "$lint_status" -eq 0 ] && return 0
  # A warning never fails the check, and listed here one would pass for a
  # failure, at the base too, where it would excuse an error on its file.
  # jq succeeds on empty input, which a lint that could not run leaves.
  if [ ! -s "$output_file.json" ] || ! jq -r --arg file_kind "$file_kind" '
    [.findings[] | select(.severity == "error")]
    | if length == 0 then error("no error finding") else .[] end
    | select($file_kind == "all" or (.file | test("\\.tsx?$")) == ($file_kind == "typescript"))
    | "\(.file):\(.line) \(.rule_id): \(.message)"' "$output_file.json" >"$output_file.errors" 2>/dev/null; then
    cat "$output_file.json" >>"$output_file"
    return "$lint_status"
  fi
  [ -s "$output_file.errors" ] || return 0
  cat "$output_file.errors" >>"$output_file"
  return "$lint_status"
}

# verify_execute_check <kind> <tree> <output-file>: run the tree's own copy of
# the check with the tree as the working directory. 01, 03 and their lib.sh
# resolve the repository root from the working directory, not their own path.
verify_execute_check() {
  local kind="$1" tree="$2" output_file="$3" staging_directory line_limit_status other_files_pid
  case "$kind" in
    shell-lint)
      # A merge base whose gate predates --paths-from would exit 2 on it, and
      # that exit would pass off a HEAD failure with no readable items as
      # "main is red"; such a gate lints the whole tree.
      # A host without shellcheck runs only the folded guards; a gate that
      # predates `--only guards` has no such mode, so it runs in full and stops
      # at its missing-shellcheck check before any pass.
      if [ "${verify_shell_lint_guards_only:-0}" -eq 1 ] && grep -qF -- "| guards)" "$tree/$verify_shell_lint_script"; then
        (cd "$tree" && bash "$verify_shell_lint_script" --only guards) >"$output_file" 2>&1 </dev/null
      elif [ -n "${verify_round_delta_file:-}" ] && grep -qF -- '--paths-from)' "$tree/$verify_shell_lint_script"; then
        (cd "$tree" && bash "$verify_shell_lint_script" --paths-from "$verify_round_delta_file") >"$output_file" 2>&1 </dev/null
      else
        (cd "$tree" && bash "$verify_shell_lint_script") >"$output_file" 2>&1 </dev/null
      fi
      ;;
    line-limit)
      : >"$output_file"
      if [ -z "$verify_line_limit_audited_head" ]; then
        verify_line_limit_errors "$tree" "$output_file" "$verify_line_limit_base" all
        return
      fi
      : >"$output_file.other"
      verify_line_limit_errors "$tree" "$output_file.other" "$verify_line_limit_audited_head" other &
      other_files_pid=$!
      verify_line_limit_errors "$tree" "$output_file" "$verify_line_limit_base" typescript
      line_limit_status=$?
      wait "$other_files_pid" || line_limit_status=$?
      cat "$output_file.other" >>"$output_file"
      return "$line_limit_status"
      ;;
    leak)
      staging_directory="$(mktemp -d "$run_temporary_directory/staging.XXXXXX")" || return 1
      (cd "$tree" && bash .gaia/tests/distribution/lib/build-staging.sh "$staging_directory") >"$output_file" 2>&1 </dev/null
      ;;
    files-present)
      (cd "$tree" && bash .gaia/tests/distribution/01-files-present.sh) >"$output_file" 2>&1 </dev/null
      ;;
    marker-strip)
      (cd "$tree" && bash .gaia/tests/distribution/02-marker-strip.sh) >"$output_file" 2>&1 </dev/null
      ;;
  esac
}

# verify_extract_items <kind> <tree> <output-file>: the failure items a base
# comparison matches on, one per line, sorted. Empty means the items could not
# be read, and the comparison falls back to the whole check.
verify_extract_items() {
  local kind="$1" tree="$2" output_file="$3"
  case "$kind" in
    shell-lint)
      # The linter's "In <file> line N:", bash -n's "<file>: line N:", and
      # the repo guards' "<file>:<line>:" each name the offending file. The
      # protected-test gate's REMOVED and BAD-WAIVER lines carry no line
      # number, so the whole line is the item, and the merge base never prints
      # the branch's own removal or waiver.
      sed -n -E \
        -e 's/^In (.+) line [0-9]+:.*$/\1/p' \
        -e 's/^([^ :]+): line [0-9]+:.*$/\1/p' \
        -e 's/^([^ :]+):[0-9]+(:.*)?$/\1/p' \
        -e 's/^((REMOVED|BAD-WAIVER) .*)$/\1/p' "$output_file" | LC_ALL=C sort -u
      ;;
    line-limit)
      sed -n -E 's/^([^ :]+):[0-9]+ [^ ]+: .*$/\1/p' "$output_file" | LC_ALL=C sort -u
      ;;
    *)
      verify_normalize_distribution_output "$tree" "$output_file"
      ;;
  esac
}

# Distribution diagnostics, normalized so the base and HEAD runs compare: the
# tree's own path and temporary paths are replaced, line numbers and counts
# are dropped, and the summary lines a passing scrub also prints are removed
# along with the warning-only allowlist section.
verify_normalize_distribution_output() {
  local tree="$1" output_file="$2" temporary_root="${TMPDIR:-/tmp}"
  temporary_root="${temporary_root%/}"
  awk -v tree="$tree" -v temporary_root="$temporary_root" '
    function replace_all(text, needle, replacement,   result, position) {
      result = ""
      if (needle == "") return text
      while ((position = index(text, needle)) > 0) {
        result = result substr(text, 1, position - 1) replacement
        text = substr(text, position + length(needle))
      }
      return result text
    }
    /^[[:space:]]*$/ { in_warning_section = 0; next }
    /warning only\):[[:space:]]*$/ { in_warning_section = 1; next }
    in_warning_section { next }
    /^release scrub: / || /^release runtime-deps: scanned / { next }
    /^(runtime-dependency )?leaks: none$/ || /^PASS / || /^==> / { next }
    {
      line = replace_all($0, tree, "<root>")
      line = replace_all(line, temporary_root, "<tmp>")
      print line
    }
  ' "$output_file" | sed -E \
    -e 's#(/private)?/(var/folders|tmp)/[^ :"]*#<tmp>#g' \
    -e 's#<tmp>/[^ :"]*#<tmp>#g' \
    -e 's#([A-Za-z0-9_./<>-]+):[0-9]+#\1:<line>#g' \
    -e 's#\([0-9]+((, warning only)?)\):$#(<n>\1):#' \
    -e 's#^(FAIL  [^:]+): [0-9]+ #\1: <n> #' | LC_ALL=C sort -u
}

# verify_record_failures <step> <new|pre-existing> <items file>: one
# tab-separated row per failing item, for the run record.
verify_record_failures() {
  awk -v step="$1" -v class="$2" '{ print step "\t" class "\t" $0 }' "$3" >>"$verify_failures_file" 2>/dev/null
}

# verify_report_outcome <label> <elapsed> <head-items> <base-items> <base-status|"">
#   <base-elapsed> <short-base> <raw-output> <reproduce> <base-name>
# Prints the PRE-EXISTING and FAIL lines, counts a new failure, and sets
# verify_last_reproduced to 1 when the base reproduced any item. A base status
# of "" means no base re-run happened, so nothing can be pre-existing.
verify_report_outcome() {
  local label="$1" elapsed="$2" head_items="$3" base_items="$4" base_status="$5" base_elapsed="$6"
  local short_base="$7" raw_output="$8" reproduce="$9" base_name="${10}"
  local reproduced_items new_items note=""
  # The audited head is the author's own commit, and says nothing of main.
  [ "$base_name" = "merge base" ] && note="; main is red"
  reproduced_items="$run_temporary_directory/reproduced.$$"
  new_items="$run_temporary_directory/new.$$"
  : >"$reproduced_items"
  if [ -s "$head_items" ]; then
    cp "$head_items" "$new_items"
    if [ -n "$base_status" ] && [ "$base_status" -ne 0 ] && [ -s "$base_items" ]; then
      LC_ALL=C comm -12 "$head_items" "$base_items" >"$reproduced_items"
      LC_ALL=C comm -23 "$head_items" "$base_items" >"$new_items"
    fi
  else
    # No item could be read at HEAD: the whole check is the item.
    printf '%s\n' "$label" >"$new_items"
    if [ -n "$base_status" ] && [ "$base_status" -ne 0 ]; then
      printf '%s\n' "$label" >"$reproduced_items"
      : >"$new_items"
    fi
  fi
  verify_record_failures "$label" pre-existing "$reproduced_items"
  verify_record_failures "$label" new "$new_items"
  verify_last_reproduced=0
  if [ -s "$reproduced_items" ]; then
    verify_last_reproduced=1
    printf 'PRE-EXISTING  %s: also fails on %s %s%s (%ss)\n' "$label" "$base_name" "$short_base" "$note" "$elapsed"
    if [ -s "$head_items" ]; then
      verify_indent "$reproduced_items"
    else
      verify_print_raw_detail "$raw_output"
    fi
    printf '  %s re-run: %ss\n' "${base_name// /-}" "$base_elapsed"
  fi
  if [ -s "$new_items" ]; then
    printf 'FAIL  %s (%ss)\n' "$label" "$elapsed"
    if [ -s "$reproduced_items" ]; then
      verify_indent "$new_items"
    else
      verify_print_raw_detail "$raw_output"
    fi
    if [ -n "$base_status" ]; then
      printf '  %s re-run on %s: %ss, did not reproduce these\n' "${base_name// /-}" "$short_base" "$base_elapsed"
    else
      printf '  (no %s re-run: %s)\n' "${base_name// /-}" "${verify_no_base_reason:-no merge base}"
    fi
    printf '  reproduce: %s\n' "$reproduce"
    new_failure_count=$((new_failure_count + 1))
  fi
  rm -f "$reproduced_items" "$new_items"
}

# verify_run_check <kind> <tree> <base|""> <label-suffix> <reproduce-prefix> [<base-name>]
# Runs one check, re-runs it on the base commit (the merge base, unless
# <base-name> says otherwise) when it fails, reports, and records the step. Sets
# verify_last_check_status to the HEAD run's exit status.
verify_run_check() {
  local kind="$1" tree="$2" merge_base="$3" label_suffix="$4" reproduce_prefix="$5"
  local base_name="${6:-merge base}"
  local label output_file head_items base_items base_tree base_output start_seconds elapsed
  local base_status="" base_elapsed=0 short_base="" base_started base_worktree_seconds="" base_run_seconds=""
  label="$(verify_label_for "$kind")$label_suffix"
  output_file="$(mktemp "$run_temporary_directory/output.XXXXXX")"
  verify_step_begin
  start_seconds="$SECONDS"
  verify_execute_check "$kind" "$tree" "$output_file"
  verify_last_check_status=$?
  elapsed=$((SECONDS - start_seconds))
  if [ "$verify_last_check_status" -eq 0 ]; then
    printf 'PASS  %s (%ss)\n' "$label" "$elapsed"
    verify_step_end "$label" pass
    return 0
  fi
  head_items="$(mktemp "$run_temporary_directory/items.XXXXXX")"
  base_items="$(mktemp "$run_temporary_directory/items.XXXXXX")"
  verify_extract_items "$kind" "$tree" "$output_file" >"$head_items"
  verify_no_base_reason="no merge base with refs/remotes/origin/main"
  if [ -n "$merge_base" ]; then
    base_started="$(verify_now)"
    if base_tree="$(verify_base_worktree "$merge_base")"; then
      base_worktree_seconds="$(verify_seconds_since "$base_started")"
      short_base="$(verify_short_sha "$merge_base")"
      base_output="$(mktemp "$run_temporary_directory/output.XXXXXX")"
      base_started="$(verify_now)"
      start_seconds="$SECONDS"
      verify_execute_check "$kind" "$base_tree" "$base_output"
      base_status=$?
      base_elapsed=$((SECONDS - start_seconds))
      base_run_seconds="$(verify_seconds_since "$base_started")"
      verify_extract_items "$kind" "$base_tree" "$base_output" >"$base_items"
    else
      # The failed attempt took time too, and the run record holds it.
      base_worktree_seconds="$(verify_seconds_since "$base_started")"
      verify_no_base_reason="the ${base_name// /-} worktree could not be created"
    fi
  fi
  local failures_before="$new_failure_count" step_result=pre-existing reproduced=false
  verify_report_outcome "$label" "$elapsed" "$head_items" "$base_items" "$base_status" "$base_elapsed" \
    "$short_base" "$output_file" "$reproduce_prefix$(verify_reproduce_for "$kind")" "$base_name"
  [ "$new_failure_count" -gt "$failures_before" ] && step_result=fail
  [ "$verify_last_reproduced" -eq 1 ] && reproduced=true
  # No base run, so neither answer is known.
  [ -n "$base_status" ] || reproduced=""
  if [ -n "$base_worktree_seconds" ]; then
    verify_step_end "$label" "$step_result" "$base_worktree_seconds" "$base_run_seconds" "$reproduced"
  else
    verify_step_end "$label" "$step_result"
  fi
  # A new runtime-dependency leak refuses the push, and Claude is blocked from
  # --no-verify, so name the ways forward. A pre-existing one lets the push
  # through and needs no hint.
  if [ "$kind" = leak ] && [ "$mode" = push ] && [ "$step_result" = fail ] &&
    grep -q '^runtime-dependency leaks (' "$output_file"; then
    printf '  next: register each referenced path that should ship with /distribution-vet, or keep these commits local and push once the commit adding it and its manifest answer lands; stop referencing a path that does not ship\n'
  fi
}

tool_missing() {
  ! command -v "$1" >/dev/null 2>&1
}
warn_missing_tool() {
  printf 'WARN  %s not found: install with %s; CI remains the only check for %s\n' "$1" "$2" "$3"
}

# verify_maintainer_binary_missing <tree>: warn when the tree cannot build a
# staging tree.
verify_maintainer_binary_missing() {
  [ -x "$1/.gaia/cli/gaia-maintainer" ] && return 1
  warn_missing_tool .gaia/cli/gaia-maintainer 'pnpm -C .gaia/cli bundle' \
    'release-scrub leak check, 01-files-present, 02-marker-strip'
  return 0
}

# verify_run_distribution <tree> <merge-base|""> <label-suffix> <reproduce-prefix> <binary-missing>
verify_run_distribution() {
  local tree="$1" merge_base="$2" label_suffix="$3" reproduce_prefix="$4" binary_missing="$5" reason="" kind
  [ "$rsync_missing" -eq 1 ] && reason="rsync not found"
  [ "$binary_missing" -eq 1 ] && reason=".gaia/cli/gaia-maintainer not found or not executable"
  if [ -n "$reason" ]; then
    for kind in leak files-present marker-strip; do
      verify_skip "$(verify_label_for "$kind")$label_suffix" "$reason"
    done
    return
  fi
  verify_run_check leak "$tree" "$merge_base" "$label_suffix" "$reproduce_prefix"
  if [ "$verify_last_check_status" -ne 0 ]; then
    verify_skip "01-files-present$label_suffix" "staging build failed (see release-scrub leak check)"
    verify_skip "02-marker-strip$label_suffix" "staging build failed (see release-scrub leak check)"
    return
  fi
  if [ "$jq_missing" -eq 1 ]; then
    verify_skip "01-files-present$label_suffix" "jq not found"
  else
    verify_run_check files-present "$tree" "$merge_base" "$label_suffix" "$reproduce_prefix"
  fi
  verify_run_check marker-strip "$tree" "$merge_base" "$label_suffix" "$reproduce_prefix"
}
