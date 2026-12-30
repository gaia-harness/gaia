# shellcheck shell=bash
#
# The check subcommand of audit-fix-verify.sh: input validation, the judgment
# of the fixer's delta, and the error log every finding is written to. Sourced
# only by audit-fix-verify.sh from its own directory, so a pinned copy sources
# the pinned library. That script's header owns the input and output shapes and
# the error kinds; ENFORCEMENT_PATHS is in audit-fix-verify-state-lib.sh.
#
# Reads the caller's option globals and TEMPORARY_DIRECTORY, and calls
# the helpers of audit-fix-verify-state-lib.sh and audit-triage-lib.sh's
# _GAIA_REPO_RELATIVE_PATH_JQ and gaia_requirement_quote_failure.

# shellcheck disable=SC2154  # the option globals are set by audit-fix-verify.sh, which sources this file

ERRORS_FILE=''
add_error() {
  local detail="$2"
  detail=${detail//$'\t'/ }
  detail=${detail//$'\n'/ }
  printf '%s\t%s\n' "$1" "$detail" >>"$ERRORS_FILE"
  printf '%s: %s\n' "$1" "$detail" >&2
}

has_errors() { [ -s "$ERRORS_FILE" ]; }

# Prints a declared-paths file's non-empty lines. A file written without a
# trailing newline (the Write tool's) still ends its last path, so two files
# read in turn never fuse into one path.
read_declared_paths() {
  local declared_line
  while IFS= read -r declared_line || [ -n "$declared_line" ]; do
    [ -z "$declared_line" ] || printf '%s\n' "$declared_line"
  done <"$1"
  return 0
}

# Reads paths on stdin and reports each one that is empty, absolute, starts
# with a dash, or carries a `..` segment.
validate_paths() {
  local label="$1" file_path
  while IFS= read -r file_path; do
    case "$file_path" in
      '' | /* | -*)
        add_error bad-input "path in $label is empty, absolute or starts with a dash: $file_path"
        continue
        ;;
    esac
    case "/$file_path/" in
      */../*) add_error bad-input "path in $label has a .. segment: $file_path" ;;
    esac
  done
}

finish_check() {
  jq -Rn --argjson round "$ROUND" --argjson attempt "$ATTEMPT" \
    '[inputs | split("\t") | {kind: .[0], detail: (.[1:] | join("\t"))}] as $errors
     | {schema: 1, round: $round, attempt: $attempt, pass: ($errors | length == 0), errors: $errors}' \
    <"$ERRORS_FILE" | _atomic_write "$OUTPUT_FILE" || {
    printf 'audit-fix-verify: cannot write %s\n' "$OUTPUT_FILE" >&2
    exit 1
  }
  if has_errors; then exit 1; fi
  exit 0
}

# check_requirements: a requirement-quote error for each result carrying a
# `requirement` that fails any condition audit-fix-verify.sh's header states
# for it. The file is read at the baseline HEAD, never in the working tree the
# fixer edits, and a requirement in a path the fixer declared or changed is
# refused: a fixer cannot write the rule its own dispute rests on. Needs
# $TEMPORARY_DIRECTORY/declared and d_all, which command_check writes first.
check_requirements() {
  local baseline_head requirement_content
  baseline_head="$(jq -r '.head' "$BASELINE_FILE")"
  requirement_content="$TEMPORARY_DIRECTORY/requirement-content"
  local requirement_result result_label requirement_label requirement_failure requirement_path requirement_line requirement_quote
  while IFS= read -r requirement_result; do
    [ -n "$requirement_result" ] || continue
    result_label="$(jq -r '"\(.path):\(.line)"' <<<"$requirement_result")"
    requirement_label="$(jq -r '.requirement | if type == "object" then "\(.path):\(.line)" else "?" end' <<<"$requirement_result")"
    requirement_failure="$(jq -r "$_GAIA_REPO_RELATIVE_PATH_JQ"'
      if .disposition != "disputed" or ((.reason | type == "string" and startswith("conflicts with requirement:")) | not)
        then "the result is not disputed with a reason starting conflicts with requirement:"
      elif (.requirement | type) != "object" then "requirement is not an object"
      elif (.requirement.path | repo_relative_path | not) then "the requirement path is not repo-relative"
      elif (.requirement.line | type) != "number" or .requirement.line < 1 or (.requirement.line | floor) != .requirement.line
        then "the requirement line is not a positive integer"
      elif (.requirement.quote | type) != "string" or .requirement.quote == "" then "the requirement quote is empty"
      else "" end' <<<"$requirement_result")" || requirement_failure='the requirement does not parse'
    if [ -z "$requirement_failure" ]; then
      requirement_path="$(jq -r '.requirement.path' <<<"$requirement_result")"
      requirement_line="$(jq -r '.requirement.line' <<<"$requirement_result")"
      requirement_quote="$(jq -r '.requirement.quote' <<<"$requirement_result")"
      if grep -Fxq -- "$requirement_path" "$TEMPORARY_DIRECTORY/declared" "$TEMPORARY_DIRECTORY/d_all"; then
        requirement_failure='the requirement path is one the fixer declared or changed'
      elif ! git -C "$ROOT" cat-file blob "$baseline_head:$requirement_path" >"$requirement_content" 2>/dev/null; then
        requirement_failure='the requirement file is not in the baseline HEAD'
      else
        requirement_failure="$(gaia_requirement_quote_failure "$requirement_content" "$requirement_line" "$requirement_quote")" && requirement_failure=''
      fi
    fi
    [ -z "$requirement_failure" ] || add_error requirement-quote "$result_label: requirement $requirement_label: $requirement_failure"
  done < <(jq -c '.results[] | select(type == "object" and has("requirement"))' "$RESULT" 2>/dev/null)
}

command_check() {
  local file_path input_label dispositions_ok=1 result_ok=1 baseline_ok=1 input_spec extra_declared_file protected_path sha
  if [ -z "$ROOT" ] || [ -z "$OUTPUT_FILE" ] || [ -z "$DISPOSITIONS_FILE" ] || [ -z "$DISPOSITIONS_SHA" ] || [ -z "$BASELINE_FILE" ] ||
    [ -z "$BASELINE_SHA" ] || [ -z "$RESULT" ] || ! _is_uint "$ROUND" || ! _is_uint "$ATTEMPT"; then
    die_usage 'check is missing a required option (or --round/--attempt is not an integer)'
  fi
  TEMPORARY_DIRECTORY="$(mktemp -d "${TMPDIR:-/tmp}/audit-fix-verify-check.XXXXXX")" || exit 1
  ERRORS_FILE="$TEMPORARY_DIRECTORY/errs"
  : >"$ERRORS_FILE"

  # Input validation. Anything wrong here ends the check before the delta is
  # computed: a file the fixer could have altered is never analysed.
  for input_spec in "$DISPOSITIONS_FILE:dispositions:$DISPOSITIONS_SHA" "$BASELINE_FILE:baseline:$BASELINE_SHA"; do
    sha="${input_spec##*:}"
    input_spec="${input_spec%:*}"
    input_label="${input_spec##*:}"
    input_spec="${input_spec%:*}"
    if [ ! -r "$input_spec" ]; then
      add_error bad-input "$input_label file unreadable: $input_spec"
    elif [ "$(_sha256 <"$input_spec")" != "$sha" ]; then
      add_error bad-input "$input_label file digest differs from the recorded digest: $input_spec"
      [ "$input_label" = dispositions ] && dispositions_ok=0 || baseline_ok=0
    fi
  done
  if [ ! -r "$RESULT" ]; then
    add_error bad-input "result file unreadable: $RESULT"
    result_ok=0
  fi
  [ -r "$DISPOSITIONS_FILE" ] || dispositions_ok=0
  [ -r "$BASELINE_FILE" ] || baseline_ok=0

  if [ "$dispositions_ok" = 1 ]; then
    if ! jq -e 'type == "object"' "$DISPOSITIONS_FILE" >/dev/null 2>&1; then
      add_error bad-input "dispositions file does not parse as a JSON object: $DISPOSITIONS_FILE"
      dispositions_ok=0
    elif ! jq -e --argjson round "$ROUND" '.round == $round' "$DISPOSITIONS_FILE" >/dev/null 2>&1; then
      add_error bad-input "dispositions file carries the wrong round (want $ROUND)"
      dispositions_ok=0
    elif ! jq -e '(.entries | type == "array") and all(.entries[]; type == "object" and (.path | type == "string"))
        and ((.enforcement_paths_allowed // []) | type == "array")
        and all((.enforcement_paths_allowed // [])[]; type == "string")' "$DISPOSITIONS_FILE" >/dev/null 2>&1; then
      add_error bad-input "dispositions file has the wrong shape: $DISPOSITIONS_FILE"
      dispositions_ok=0
    fi
  fi
  if [ "$result_ok" = 1 ]; then
    if ! jq -e 'type == "object"' "$RESULT" >/dev/null 2>&1; then
      add_error bad-input "result file does not parse as a JSON object: $RESULT"
      result_ok=0
    elif ! jq -e --argjson round "$ROUND" '.round == $round' "$RESULT" >/dev/null 2>&1; then
      add_error bad-input "result file carries the wrong round (want $ROUND)"
      result_ok=0
    elif ! jq -e --argjson attempt "$ATTEMPT" '.attempt == $attempt' "$RESULT" >/dev/null 2>&1; then
      add_error bad-input "result attempt differs from --attempt $ATTEMPT"
      result_ok=0
    elif ! jq -e '(.results | type == "array")
        and all(.results[]; type == "object" and ((.changed_paths // []) | type == "array")
          and all((.changed_paths // [])[]; type == "string"))
        and ((.changed_paths // []) | type == "array") and all((.changed_paths // [])[]; type == "string")
        and ((.reverted_paths // []) | type == "array") and all((.reverted_paths // [])[]; type == "string")' \
      "$RESULT" >/dev/null 2>&1; then
      add_error bad-input "result file has the wrong shape: $RESULT"
      result_ok=0
    fi
  fi
  if [ "$baseline_ok" = 1 ]; then
    if ! jq -e 'type == "object"' "$BASELINE_FILE" >/dev/null 2>&1; then
      add_error bad-input "baseline file does not parse as a JSON object: $BASELINE_FILE"
      baseline_ok=0
    elif ! jq -e --argjson round "$ROUND" '.round == $round' "$BASELINE_FILE" >/dev/null 2>&1; then
      add_error bad-input "baseline file carries the wrong round (want $ROUND)"
      baseline_ok=0
    elif ! jq -e '(.head | type == "string") and (.index_digest | type == "string")
        and (.dirty | type == "object") and (.untracked | type == "array")
        and all(.untracked[]; type == "string")' "$BASELINE_FILE" >/dev/null 2>&1; then
      add_error bad-input "baseline file has the wrong shape: $BASELINE_FILE"
      baseline_ok=0
    elif ! _verify_pin "$BASELINE_FILE"; then
      add_error bad-input "the verifier files beside this script differ from the digest pinned in the baseline (or it records none): $BASELINE_FILE"
      baseline_ok=0
    fi
  fi

  if [ "$dispositions_ok" = 1 ]; then
    jq -r '.entries[].path, (.enforcement_paths_allowed // [])[]' "$DISPOSITIONS_FILE" | validate_paths dispositions
    jq -r '(.enforcement_paths_allowed // [])[]' "$DISPOSITIONS_FILE" >"$TEMPORARY_DIRECTORY/allowed"
    while IFS= read -r file_path; do
      jq -e --arg file_path "$file_path" '[.entries[] | select(.disposition == "fix" and .path == $file_path)] | length > 0' "$DISPOSITIONS_FILE" >/dev/null 2>&1 ||
        add_error bad-input "enforcement_paths_allowed names a path no fix entry names: $file_path"
    done <"$TEMPORARY_DIRECTORY/allowed"
  fi
  if [ "$result_ok" = 1 ]; then
    jq -r '(.changed_paths // [])[], (.results[] | (.changed_paths // [])[]), (.reverted_paths // [])[], (.results[].path | select(type == "string"))' \
      "$RESULT" | validate_paths result
  fi
  if [ "$baseline_ok" = 1 ]; then
    jq -r '(.dirty | keys[]), .untracked[]' "$BASELINE_FILE" | validate_paths baseline
  fi
  : >"$TEMPORARY_DIRECTORY/extra"
  while IFS= read -r extra_declared_file; do
    [ -n "$extra_declared_file" ] || continue
    if [ ! -r "$extra_declared_file" ]; then
      add_error bad-input "extra-declared file unreadable: $extra_declared_file"
      continue
    fi
    read_declared_paths "$extra_declared_file" | validate_paths extra-declared
    read_declared_paths "$extra_declared_file" >>"$TEMPORARY_DIRECTORY/extra"
  done <<EOF
$EXTRA_DECLARED_FILES
EOF

  if has_errors; then finish_check; fi

  if ! snapshot_state "$TEMPORARY_DIRECTORY/cur"; then
    add_error bad-input "cannot read repo state in $ROOT (or a path contains a newline)"
    finish_check
  fi
  compute_delta "$BASELINE_FILE" "$TEMPORARY_DIRECTORY/cur" || {
    add_error bad-input "cannot compute the delta from $BASELINE_FILE"
    finish_check
  }
  [ "$(cat "$TEMPORARY_DIRECTORY/cur/head")" = "$(jq -r '.head' "$BASELINE_FILE")" ] ||
    add_error head-moved "HEAD is $(cat "$TEMPORARY_DIRECTORY/cur/head"), baseline recorded $(jq -r '.head' "$BASELINE_FILE")"
  [ "$(cat "$TEMPORARY_DIRECTORY/cur/index_digest")" = "$(jq -r '.index_digest' "$BASELINE_FILE")" ] ||
    add_error index-changed 'the index differs from the baseline index digest'

  while IFS= read -r file_path; do
    [ -n "$file_path" ] && add_error missing-disposition "$file_path"
  done < <(jq -r --slurpfile result "$RESULT" '
    ($result[0].results) as $results
    | .entries[] | select(.disposition == "fix") as $fix_entry
    | select([$results[] | select(.member == $fix_entry.member and .finding_class == $fix_entry.finding_class
        and .path == $fix_entry.path and .line == $fix_entry.line
        and (.disposition == "fixed" or .disposition == "disputed" or .disposition == "cannot_fix"))] | length == 0)
    | "\($fix_entry.member) \($fix_entry.finding_class) \($fix_entry.path) \($fix_entry.line)"' "$DISPOSITIONS_FILE")

  jq -r '(.changed_paths // [])[], (.results[] | (.changed_paths // [])[])' "$RESULT" |
    cat - "$TEMPORARY_DIRECTORY/extra" | LC_ALL=C sort -u >"$TEMPORARY_DIRECTORY/declared"
  jq -r '(.reverted_paths // [])[]' "$RESULT" | LC_ALL=C sort -u >"$TEMPORARY_DIRECTORY/reverted"
  # The files a result for a test-value entry lists as changed and no result for
  # another entry does, less every weak test's own file.
  jq -r --slurpfile dispositions "$DISPOSITIONS_FILE" '
    def key: [.member, .finding_class, .path, .line];
    [$dispositions[0].entries[] | select(.disposition == "fix" and .reason == "test-value")] as $weak
    | ($weak | map(key)) as $keys
    | [.results[] | . as $result | {is_weak: any($keys[]; . == ($result | key)), file: ($result.changed_paths // [])[]}] as $changes
    | [$changes[] | select(.is_weak) | .file] - [$changes[] | select(.is_weak | not) | .file] - [$weak[].path]
    | unique[]' "$RESULT" >"$TEMPORARY_DIRECTORY/weak-fix-files" ||
    add_error bad-input "cannot read which files the fix of a weak test changed: $RESULT"

  cat "$TEMPORARY_DIRECTORY/cur/d_mod" "$TEMPORARY_DIRECTORY/cur/d_unt" | LC_ALL=C sort -u >"$TEMPORARY_DIRECTORY/d_au"
  LC_ALL=C comm -23 "$TEMPORARY_DIRECTORY/d_au" "$TEMPORARY_DIRECTORY/declared" >"$TEMPORARY_DIRECTORY/undeclared"
  while IFS= read -r file_path; do
    [ -n "$file_path" ] && add_error undeclared-path "$file_path"
  done <"$TEMPORARY_DIRECTORY/undeclared"
  LC_ALL=C comm -23 "$TEMPORARY_DIRECTORY/cur/d_rev" "$TEMPORARY_DIRECTORY/reverted" >"$TEMPORARY_DIRECTORY/unrev"
  while IFS= read -r file_path; do
    [ -n "$file_path" ] && add_error undeclared-revert "$file_path"
  done <"$TEMPORARY_DIRECTORY/unrev"

  cat "$TEMPORARY_DIRECTORY/cur/d_mod" "$TEMPORARY_DIRECTORY/cur/d_rev" "$TEMPORARY_DIRECTORY/cur/d_unt" | LC_ALL=C sort -u >"$TEMPORARY_DIRECTORY/d_all"
  check_requirements
  check_test_deletions
  while IFS= read -r file_path; do
    [ -n "$file_path" ] || continue
    for protected_path in "${ENFORCEMENT_PATHS[@]}"; do
      if [ "$file_path" = "$protected_path" ] && ! grep -Fxq -- "$file_path" "$TEMPORARY_DIRECTORY/allowed" 2>/dev/null; then
        add_error enforcement-path "$file_path"
      fi
    done
  done <"$TEMPORARY_DIRECTORY/d_all"

  finish_check
}
