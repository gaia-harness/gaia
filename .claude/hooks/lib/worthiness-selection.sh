#!/usr/bin/env bash
# The one implementation of which tests a pull request puts in scope for the
# worthiness presence check: every changed test under the scope globs (the
# descriptor's emergentTests and unitTests) that the determinism classifier
# labels strict, emergent or route. A deterministic (strict) test is in scope
# too: the review judges it on honesty and worth. The merge hook and the worthiness step both
# call it, so the set they judge and the set the hook demands cannot drift.
#
# Sourced, never executed; nothing runs at source time.
#
# Caller contract, all of it set before the call in the caller's own shell:
#   - gaia-packages.sh and test-signals.sh sourced, and gaia_packages_load run for
#     the tree (its failure is the caller's own package-error path).
#   - WORTHINESS_SELECTION_ERE: `worthiness_selection_scope_ere`. Set but
#     empty matches nothing (no records, return 0). Unset is a caller that
#     skipped this step, so the walk returns 9 rather than read it as nothing in
#     scope.
#   - WORTHINESS_SELECTION_CLASSIFIER: absolute path of the caller's own
#     classify-determinism.mjs. It is never derived from the tree argument, so
#     the classifier that runs does not change when two trees differ.
#
# Call shape. A pipe or command substitution loses the return status and the
# error variable, and a lost refusal reads as an allowed merge:
#   walk_status=0
#   worthiness_selection_walk "$tree_root" "$base" >"$records_file" || walk_status=$?
#   # act on walk_status and WORTHINESS_SELECTION_ERROR here, in this shell
#   while IFS= read -r record; do ...; done <"$records_file"
#
# Records on stdout: <repo-relative path><TAB><extractor NDJSON line>.
# Returns 0 on a complete walk; TEST_SIGNALS_UNRESOLVABLE_SHAPE_STATUS or
# TEST_SIGNALS_OLD_FORMAT_STATUS on an extractor refusal; 9 on a classifier package
# error, a classifier or extractor that cannot run, or a missing input. Each
# non-zero sets WORTHINESS_SELECTION_ERROR to the reason the hook prints. A test
# file that does not parse (classifier or extractor exit 5 or 6) is skipped. A
# missing extractor script reads as no records: a caller that must refuse then
# asks test_signals_available first.
#
# With a third argument, a file path, an extractor refusal does not end the walk:
# each refused file is appended there as one JSON line {file, reason,
# isOldFormat}, `reason` being the extractor's own line, and the walk goes on to
# the next file and returns 0. The merge hook passes none, so it stops at the
# first refusal. It is an argument and not a variable so that nothing in the
# environment can turn a refusal into a complete walk.

# shellcheck disable=SC2034 # read by the sourcing caller
WORTHINESS_SELECTION_ERROR=''

_worthiness_selection_is_emergent=0
_worthiness_selection_refusal=''

# Print the ERE of the scope globs: the union of the descriptor's emergentTests
# and unitTests, each from gaia_package_globs_ere, empty ones skipped, two
# non-empty ones joined as (<a>)|(<b>). Precondition: gaia-packages.sh sourced
# and gaia_packages_load run.
worthiness_selection_scope_ere() {
  local emergent_ere unit_ere
  emergent_ere=$(gaia_package_globs_ere emergentTests)
  unit_ere=$(gaia_package_globs_ere unitTests)
  if [ -n "$emergent_ere" ] && [ -n "$unit_ere" ]; then
    printf '(%s)|(%s)\n' "$emergent_ere" "$unit_ere"
  elif [ -n "$emergent_ere" ]; then
    printf '%s\n' "$emergent_ere"
  else
    printf '%s\n' "$unit_ere"
  fi
}

# Status 5 (the parser threw) and 6 (syntax error) say the file does not parse,
# in the classifier and the extractor alike. Any other failure the callers have
# not already matched says the tool could not run; skipping on it could empty
# the scan into a clean pass.
_worthiness_selection_file_does_not_parse() {
  [ "$1" -eq 5 ] || [ "$1" -eq 6 ]
}

# Print the line of a failed tool's stderr that names the cause: the tool's own
# message, which starts with its script name, else a stack trace's error line.
# Node can print unrelated warnings above either. Prints nothing when neither is
# there, because any other line may be one of those warnings.
_worthiness_selection_error_line() {
  grep -m 1 -E '^(classify-determinism|extract-test-signals): ' "$1" 2>/dev/null \
    || grep -m 1 -E '^[A-Za-z]*Error([ :]|$)' "$1" 2>/dev/null \
    || true
}

# The refusal for a tool that cannot run: <tool name> <path> <status>
# <stderr file> <tool script> <tree root>. It ends with a one-line
# summary under 200 characters, because an audit park shows at most the last
# line of stderr and any `Next step:` line.
_worthiness_selection_cannot_run_reason() {
  local next_step='fix the cause above and retry.'
  local cause short_cause='' tool_folder summary
  # Status 3: `typescript` could not be loaded, or has no parser API. Node
  # resolves it from the script's physical folder. The classifier is the
  # caller's own, so that folder can be in another checkout than <tree root>.
  if [ "$3" -eq 3 ]; then
    tool_folder=$(cd "$6" && cd -P "${5%/*}" 2>/dev/null && pwd -P) || tool_folder="${5%/*}"
    next_step="install the project's dependencies, with TypeScript on the 6.0 line, in the checkout that holds $tool_folder, and retry."
  fi
  cause=$(_worthiness_selection_error_line "$4")
  if [ -n "$cause" ]; then
    # Directories are dropped so a missing module's name survives the cut.
    short_cause=$(printf '%s' "$cause" | sed -E "s#(^|[ '\"(])(file://)?/[^']*/#\1#g")
  elif grep -q '[^[:space:]]' "$4" 2>/dev/null; then
    cause=$(cat "$4")
  else
    cause='It printed no error message.'
  fi
  summary="Failed: $1, exit $3, ${2##*/}${short_cause:+: $short_cause}"
  printf 'Worthiness presence gate: the %s cannot run on %s (exit %s), so its tests cannot be checked for a worthiness verdict.\n\n%s\n\nNext step: %s\n\n%s' \
    "$1" "$2" "$3" "$cause" "$next_step" "${summary:0:199}"
}

# Sets _worthiness_selection_is_emergent to 1 only when the classifier
# affirmatively answers strict, emergent or route (a strict or route test is
# worthiness-audited). A file that does not parse leaves it 0. A classifier
# that cannot run or cannot read the package descriptor (exit 7), or an answer jq
# cannot read, sets _worthiness_selection_refusal. Not a command substitution at
# the call site, so both variables survive.
_worthiness_selection_classify() {
  local relative_path="$1" tree_root="$2"
  local classifier_output classifier_status=0 classification error_file
  _worthiness_selection_is_emergent=0
  _worthiness_selection_refusal=''
  error_file=$(mktemp "${TMPDIR:-/tmp}/worthiness-classifier-XXXXXX") || error_file=/dev/null
  # The classifier reads the repo-relative path and finds the registry from its
  # working directory, so it runs from the tree under judgment; the cd is inside
  # a command substitution and never persists.
  classifier_output=$( cd "$tree_root" && node "$WORTHINESS_SELECTION_CLASSIFIER" "$relative_path" 2>"$error_file" ) || classifier_status=$?
  if [ "$classifier_status" -eq 7 ]; then
    _worthiness_selection_refusal=$(printf '%s' "$classifier_output" | jq -r '.error // empty' 2>/dev/null)
    [ -n "$_worthiness_selection_refusal" ] || _worthiness_selection_refusal='gaia-packages: the determinism classifier could not read the package descriptor. Next step: fix .gaia/packages.json or the package descriptor and retry.'
  elif [ "$classifier_status" -ne 0 ] && ! _worthiness_selection_file_does_not_parse "$classifier_status"; then
    _worthiness_selection_refusal=$(_worthiness_selection_cannot_run_reason 'determinism classifier' "$relative_path" "$classifier_status" "$error_file" "$WORTHINESS_SELECTION_CLASSIFIER" "$tree_root")
  fi
  [ "$error_file" = /dev/null ] || rm -f "$error_file"
  [ "$classifier_status" -eq 0 ] || return 0
  [ -n "$classifier_output" ] || return 0
  if ! classification=$(printf '%s' "$classifier_output" | jq -r '.classification // empty' 2>/dev/null); then
    _worthiness_selection_refusal="Worthiness presence gate: jq cannot read the determinism classifier's answer for $relative_path, so its tests cannot be checked for a worthiness verdict. Next step: retry."
    return 0
  fi
  case "$classification" in
    emergent | route | strict) _worthiness_selection_is_emergent=1 ;;
  esac
}

# Emit one record per test the presence check examines in <tree_root> against
# <base>: every test of an in-scope test file that changed, the exact renames,
# deletions, parse failures and files with no emitted tests skipped.
worthiness_selection_walk() {
  local tree_root="$1" base="$2" unreadable_file="${3:-}"
  local changed='' diff_status diff_path diff_new_path
  local path relative_path extractor_error_file extractor_status extractor_error_line refusal_status current_ndjson line is_old_format

  WORTHINESS_SELECTION_ERROR=''
  if [ -z "${WORTHINESS_SELECTION_ERE+set}" ] || [ -z "${WORTHINESS_SELECTION_CLASSIFIER+set}" ]; then
    WORTHINESS_SELECTION_ERROR='Worthiness selection: the caller did not set WORTHINESS_SELECTION_ERE and WORTHINESS_SELECTION_CLASSIFIER before the walk, so the tests in scope are unknown.'
    return 9
  fi

  # `-z` because the glob below matches a path literally: under git's default
  # core.quotePath a non-ASCII path comes back quoted and matches none of them.
  # `--name-status -M100%` reports an EXACT rename as `R100<NUL>old<NUL>new`,
  # skipped (identical content, nothing new to judge); every other status
  # carries one path, in scope at that path. A rename below 100% is reported as
  # D plus A, so its new path is in scope.
  while IFS= read -r -d '' diff_status; do
    IFS= read -r -d '' diff_path || break
    case "$diff_status" in
      R* | C*)
        IFS= read -r -d '' diff_new_path || break
        [ "$diff_status" = "R100" ] && continue
        diff_path="$diff_new_path"
        ;;
    esac
    changed="${changed}${diff_path}
"
  done < <(git -C "$tree_root" diff --name-status -z -M100% "${base}...HEAD" 2>/dev/null)
  [ -n "$changed" ] || return 0

  while IFS= read -r path; do
    [ -n "$path" ] || continue

    # The signal helper only emits for test files; a non-test file that slips
    # through emits nothing and drops out below. An empty ERE matches nothing.
    [ -n "$WORTHINESS_SELECTION_ERE" ] && [[ "$path" =~ $WORTHINESS_SELECTION_ERE ]] || continue

    relative_path=$(test_signals_repo_relative_path "$path")

    # A deletion leaves nothing to recompute. Tested against the tree, not the
    # process working directory: from a subdirectory a cwd test answers
    # "deleted" for every file and empties the scan into a clean pass.
    [ -f "$tree_root/$relative_path" ] || continue

    # The classifier decides membership: strict, emergent and route are in
    # scope (a strict test is in scope too; the review
    # judges it on honesty and worth).
    _worthiness_selection_classify "$relative_path" "$tree_root"
    if [ -n "$_worthiness_selection_refusal" ]; then
      WORTHINESS_SELECTION_ERROR="$_worthiness_selection_refusal"
      return 9
    fi
    [ "$_worthiness_selection_is_emergent" -eq 1 ] || continue

    # Run from the tree for the reason above: the helper reads the file at the
    # repo-relative path. Exit 7 (a story play it cannot follow) and exit 8 (an
    # old-format story file) refuse, because skipping would let an unreviewable
    # test through. A file that does not parse, such as one mid-edit, is skipped;
    # an extractor that cannot run refuses.
    extractor_error_file=$(mktemp "${TMPDIR:-/tmp}/worthiness-extractor-XXXXXX") || extractor_error_file=/dev/null
    extractor_status=0
    current_ndjson=$( cd "$tree_root" && test_signals_signals "$relative_path" 2>"$extractor_error_file" ) || extractor_status=$?
    refusal_status=0
    if [ "$extractor_status" = "$TEST_SIGNALS_UNRESOLVABLE_SHAPE_STATUS" ] || [ "$extractor_status" = "$TEST_SIGNALS_OLD_FORMAT_STATUS" ]; then
      extractor_error_line=$(head -n 1 "$extractor_error_file" 2>/dev/null || true)
      is_old_format=false
      [ "$extractor_status" != "$TEST_SIGNALS_OLD_FORMAT_STATUS" ] || is_old_format=true
      if [ -n "$unreadable_file" ] && jq -n -c --arg file "$relative_path" --arg reason "$extractor_error_line" \
        --argjson isOldFormat "$is_old_format" '{file: $file, reason: $reason, isOldFormat: $isOldFormat}' >>"$unreadable_file"; then
        [ "$extractor_error_file" = /dev/null ] || rm -f "$extractor_error_file"
        continue
      fi
      WORTHINESS_SELECTION_ERROR=$(test_signals_refusal_reason "$extractor_status" "$relative_path" "$extractor_error_line")
      refusal_status="$extractor_status"
    elif [ "$extractor_status" -ne 0 ] && ! _worthiness_selection_file_does_not_parse "$extractor_status"; then
      WORTHINESS_SELECTION_ERROR=$(_worthiness_selection_cannot_run_reason 'test-signal extractor' "$relative_path" "$extractor_status" "$extractor_error_file" "$(test_signals_signal_script)" "$tree_root")
      refusal_status=9
    fi
    [ "$extractor_error_file" = /dev/null ] || rm -f "$extractor_error_file"
    [ "$refusal_status" -eq 0 ] || return "$refusal_status"
    [ "$extractor_status" -eq 0 ] || continue
    [ -n "$current_ndjson" ] || continue

    while IFS= read -r line; do
      [ -n "$line" ] || continue
      printf '%s\t%s\n' "$relative_path" "$line"
    done <<EOF
$current_ndjson
EOF
  done <<EOF
$changed
EOF
  return 0
}
