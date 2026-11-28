#!/usr/bin/env bash
# Sourced by plan-verify.sh: three mechanical self-check rules over a plan
# folder, owned here. Defines self_check and self_check_* helpers and runs
# nothing at source time. Relies on the caller's globals (readme,
# task_files, repository_root, script_directory, failures), calls
# readme_phase_stems, files_to_touch_rows and task_phases_of from plan-verify-lib.sh
# read-only, and reports an operational problem through the caller's fail().
# shellcheck disable=SC2154 # the globals are assigned by the sourcing script
#
# Rule tokens: same-phase-overlap, repo-wide-check, absent-path.
#
# Flag line, on stderr with no plan-verify: prefix, one per distinct rule and
# subject, in rule order then first-seen order, each counted as a failure:
#   self-check: <rule>: <subject>: <detail>
# Stale waiver line, on stderr, not a failure:
#   self-check: stale waiver: <the waiver line, trimmed>
#
# Waiver grammar: a README line inside the `## Audit notes` section (that
# heading to the next `## ` heading), after optional leading whitespace:
#   - self-check waiver: <rule> <subject>: <reason>
# It clears a flag when it starts with exactly
# `- self-check waiver: <rule> <subject>:` (a literal prefix, not a regex) and
# the text after that colon, trimmed, is non-empty. A waiver whose prefix
# matches no current flag prints the stale line. A matching waiver with an
# empty reason clears nothing and is not reported stale.
#
# same-phase-overlap: a path two or more distinct tasks of one phase declare
#   as the lead path of a `## Files to touch` line (a later path on a line is
#   context and never counts). Subject `phase-<n> <path>`, detail the sorted
#   task stems. Two tasks of one phase run beside each other, so both edit one
#   file in one working tree.
# repo-wide-check: only for a task whose README phase row names two or more
#   stems. Each backtick span on a line under its `## Acceptance criteria`
#   heading (fenced lines skipped) is split on whitespace and is repo-wide when
#   it is `pnpm run <name>` or `pnpm <name>` with <name> a key of the root
#   package.json scripts, or `pnpm exec <tool>` or `npx <tool>` with <tool> in
#   self_check_repo_wide_tools and no argument naming an existing path other
#   than `.` (an argument starting with `-` is never a path). An argument
#   naming a path some task doc of the plan marks (new) in Files to touch also
#   counts as a path, since the command is scoped to a file the task creates. Subject
#   `<stem> \`<span>\``. A sibling's concurrent edit breaks a whole-tree
#   command, which belongs in the phase gate.
# absent-path: a path in a task doc's `## Files to touch` or `## Read first`
#   lines that does not exist and that no task doc marks (new). Path token:
#   after removing <repository_root>/, then <main checkout root>/ and
#   RESOLVED_ROOT/ (a token that followed the main root is checked there), a
#   backtick span holding a `/` and a space and ending in an extension is one
#   token, and the rest splits on every character outside [A-Za-z0-9_./@+$-].
#   A token loses a leading ./ and trailing dots, is skipped when it starts
#   with / or holds //, and is kept only when it ends in .<alphanumeric> with
#   a character before that final dot in its last segment, and, holding no /,
#   only when it exists at the repository root or has a letter-led extension of
#   two or more characters. A token with a .. segment is
#   flagged `outside the repository`. The (new) marker is a parenthetical
#   `(new)` or `(new; ...)` directly after a token occurrence (after an
#   optional closing backtick and blanks) on a Files to touch line; it marks
#   that token only, never `Create <path>`, never a Read first line. A marked
#   path that exists is flagged on the marking task; a path some task marks is
#   exempt in every task doc; any other absent path is flagged. Subject
#   `<stem> <path>`.
# Honest limits: directory paths and extensionless files are not checked; a
#   path holding a space is one token only inside backticks; a slashless token
#   absent at the root is flagged only when its extension starts with a
#   letter and has two or more characters (so `a.ts` is, `e.g` is not); a backtick span that wraps
#   across lines is not read; a Read first path only a sibling task of the
#   same phase creates is left to the decomposition review.
# No list of file extensions lives here: the token rule is a pattern, so the
# duplicate value-set check has nothing to compare.

self_check_repo_wide_tools=(tsc eslint vitest playwright stylelint 'react-router typegen')

# Records one flag unless the rule and subject are already recorded.
self_check_add() {
  local index=0
  while [ "$index" -lt "${#self_check_flag_rules[@]}" ]; do
    if [ "${self_check_flag_rules[$index]}" = "$1" ] && [ "${self_check_flag_subjects[$index]}" = "$2" ]; then
      return 0
    fi
    index=$((index + 1))
  done
  self_check_flag_rules+=("$1")
  self_check_flag_subjects+=("$2")
  self_check_flag_details+=("$3")
  self_check_flag_cleared+=(0)
}

# Prints the README lines of the Audit notes section that start a waiver, trimmed.
self_check_waiver_lines() {
  awk '
    index($0, "## Audit notes") == 1 { inside = 1; next }
    inside && /^## / { inside = 0 }
    inside {
      text = $0
      sub(/^[ \t]+/, "", text)
      sub(/[ \t\r]+$/, "", text)
      if (index(text, "- self-check waiver: ") == 1) print text
    }' "$readme"
}

self_check_overlap() {
  local phase path tasks sorted
  while IFS=$'\t' read -r phase path tasks; do
    [ -n "$phase" ] || continue
    sorted=$(tr ' ' '\n' <<<"$tasks" | LC_ALL=C sort | paste -sd, - | sed 's/,/, /g')
    self_check_add same-phase-overlap "phase-$phase $path" "$sorted"
  done < <(awk -F'\t' '
    $5 == "lead" {
      key = $1 "\t" $4
      stem = $2
      sub(/\.md$/, "", stem)
      if (!(key in known)) { known[key] = 1; order[++count] = key }
      if (!((key SUBSEP stem) in paired)) {
        paired[key SUBSEP stem] = 1
        tasks[key] = tasks[key] (tasks[key] == "" ? "" : " ") stem
        number[key]++
      }
    }
    END {
      for (position = 1; position <= count; position++) {
        key = order[position]
        if (number[key] >= 2) print key "\t" tasks[key]
      }
    }' <<<"$1")
}

# Succeeds when the root package.json has a script named $1.
self_check_is_script() {
  if [ "$self_check_scripts_loaded" -eq 0 ]; then
    self_check_scripts_loaded=1
    if [ -f "$repository_root/package.json" ]; then
      if command -v jq >/dev/null 2>&1; then
        self_check_scripts=$(jq -r '(.scripts // {}) | keys[]' "$repository_root/package.json" 2>/dev/null) || self_check_scripts=''
      else
        fail "cannot read the root package.json scripts for the self-check rules (is jq installed?)"
      fi
    fi
  fi
  grep -qxF -- "$1" <<<"$self_check_scripts"
}

# Succeeds when backtick span $1 is a repo-wide command.
self_check_is_repo_wide() {
  local -a words
  local name='' argument_start='' tool_entry first second consumed argument stripped
  read -r -a words <<<"$1"
  case "${words[0]:-}" in
    pnpm)
      case "${words[1]:-}" in
        '' | -*) return 1 ;;
        exec) argument_start=2 ;;
        run) name="${words[2]:-}" ;;
        *) name="${words[1]}" ;;
      esac
      ;;
    npx) argument_start=1 ;;
    *) return 1 ;;
  esac
  if [ -z "$argument_start" ]; then
    [ -n "$name" ] || return 1
    self_check_is_script "$name"
    return
  fi
  first="${words[$argument_start]:-}"
  second="${words[$((argument_start + 1))]:-}"
  consumed=0
  for tool_entry in "${self_check_repo_wide_tools[@]}"; do
    if [ "$tool_entry" = "$first $second" ]; then
      consumed=2
    elif [ "$tool_entry" = "$first" ]; then
      consumed=1
    fi
    [ "$consumed" -eq 0 ] || break
  done
  [ "$consumed" -gt 0 ] || return 1
  for argument in ${words[@]+"${words[@]:$((argument_start + consumed))}"}; do
    case "$argument" in -*) continue ;; esac
    stripped="${argument#./}"
    [ -n "$stripped" ] && [ "$stripped" != . ] || continue
    [ ! -e "$repository_root/$stripped" ] || return 1
    case "$self_check_new_paths" in *$'\n'"$stripped"$'\n'*) return 1 ;; esac
  done
  return 0
}

# Prints each backtick span on the lines under a task doc's Acceptance criteria heading.
self_check_criteria_spans() {
  awk '
    { text = $0; sub(/^[ \t]+/, "", text) }
    text ~ /^```/ { fenced = !fenced; next }
    fenced { next }
    $0 ~ /^## / {
      heading = tolower($0)
      sub(/^## +/, "", heading)
      sub(/[ \t\r]+$/, "", heading)
      inside = (heading == "acceptance criteria")
      next
    }
    inside {
      count = split($0, parts, "`")
      for (position = 2; position < count; position += 2) print parts[position]
    }' "$1"
}

self_check_repo_wide() {
  local task_file task_stem phase phase_count span trimmed
  self_check_new_paths=$'\n'$(self_check_marked_new_paths)$'\n'
  for task_file in ${task_files[@]+"${task_files[@]}"}; do
    task_stem="${task_file##*/}"
    task_stem="${task_stem%.md}"
    phase=$(task_phases_of "$task_stem" "$1")
    [ -n "$phase" ] && [ "$(grep -c . <<<"$phase")" -eq 1 ] || continue
    phase_count=$(awk -F'\t' -v phase="$phase" '$1 == phase { count++ } END { print count + 0 }' <<<"$1")
    [ "$phase_count" -ge 2 ] || continue
    while IFS= read -r span; do
      trimmed="${span#"${span%%[![:space:]]*}"}"
      trimmed="${trimmed%"${trimmed##*[![:space:]]}"}"
      [ -n "$trimmed" ] || continue
      self_check_is_repo_wide "$trimmed" || continue
      self_check_add repo-wide-check "$task_stem \`$trimmed\`" \
        "a repo-wide command in a task of phase-$phase, which runs $phase_count tasks; scope it to this task's own files or move it to the phase gate"
    done < <(self_check_criteria_spans "$task_file")
  done
}

# Prints each path some task doc marks (new) in Files to touch, one per line.
self_check_marked_new_paths() {
  local task_file
  for task_file in ${task_files[@]+"${task_files[@]}"}; do
    self_check_path_tokens "$(basename "$task_file" .md)" "$repository_root" "$task_file"
  done | awk -F'\t' '$5 == 1 { print $3 }'
}

# Prints the main checkout root, or the repository root when it cannot be resolved.
self_check_main_root() {
  local resolved=''
  if [ -f "$script_directory/../main-root-lib.sh" ]; then
    resolved=$(
      # shellcheck source=.gaia/scripts/main-root-lib.sh
      . "$script_directory/../main-root-lib.sh" && gaia_resolve_main_root "$repository_root" 2>/dev/null
    ) || resolved=''
  fi
  [ -n "$resolved" ] || resolved="$repository_root"
  printf '%s\n' "$resolved"
}

# Prints <stem> TAB <F|R> TAB <token> TAB <main 0|1> TAB <marked 0|1> for each
# path token in a task doc's Files to touch (F) and Read first (R) lines.
self_check_path_tokens() {
  awk -v stem="$1" -v root="$repository_root" -v main_root="$2" '
    function strip_all(text, prefix, replacement,   position) {
      if (prefix == "") return text
      while ((position = index(text, prefix)) > 0)
        text = substr(text, 1, position - 1) replacement substr(text, position + length(prefix))
      return text
    }
    function emit(token, end_position, skip_backtick,   main, marked, rest, segment) {
      main = 0
      if (index(token, sentinel) == 1) { main = 1; token = substr(token, length(sentinel) + 1) }
      sub(/^\.\//, "", token)
      sub(/\.+$/, "", token)
      if (token ~ /^\// || index(token, "//") > 0) return
      if (token !~ /\.[A-Za-z0-9]+$/) return
      segment = token
      sub(/^.*\//, "", segment)
      if (segment !~ /^.+\.[A-Za-z0-9]+$/) return
      marked = 0
      if (section == "F") {
        rest = substr(line_text, end_position + 1)
        if (skip_backtick && substr(rest, 1, 1) == "`") rest = substr(rest, 2)
        sub(/^[ \t]+/, "", rest)
        if (substr(rest, 1, 5) == "(new)" || substr(rest, 1, 5) == "(new;") marked = 1
      }
      print stem "\t" section "\t" token "\t" main "\t" marked
    }
    function scan(raw,   text, size, position, character, offset, span, start) {
      text = strip_all(raw, root "/", "")
      if (main_root != "" && main_root != root) text = strip_all(text, main_root "/", sentinel)
      text = strip_all(text, "RESOLVED_ROOT/", "")
      line_text = text
      size = length(text)
      position = 1
      while (position <= size) {
        character = substr(text, position, 1)
        if (character == "`") {
          offset = index(substr(text, position + 1), "`")
          if (offset > 0) {
            span = substr(text, position + 1, offset - 1)
            if (index(span, "/") > 0 && index(span, " ") > 0 && span ~ /\.[A-Za-z0-9]+$/) {
              emit(span, position + offset, 0)
              position = position + offset + 1
              continue
            }
          }
          position++
          continue
        }
        if (character ~ token_class) {
          start = position
          while (position <= size && substr(text, position, 1) ~ token_class) position++
          emit(substr(text, start, position - start), position - 1, 1)
          continue
        }
        position++
      }
    }
    BEGIN { sentinel = "MAINROOTSENTINEL_"; token_class = "[A-Za-z0-9_./@+$-]" }
    /^#+[ \t]+Files to touch/ { section = "F"; next }
    /^#+[ \t]+Read first/ { section = "R"; next }
    /^#+[ \t]/ { section = ""; next }
    section != "" { scan($0) }' "$3"
}

self_check_absent_path() {
  local main_root task_file stem rows='' kept='' marked_set=$'\n'
  local row_stem section token main marked base
  main_root=$(self_check_main_root)
  for task_file in ${task_files[@]+"${task_files[@]}"}; do
    stem="$(basename "$task_file" .md)"
    rows="$rows$(self_check_path_tokens "$stem" "$main_root" "$task_file")"$'\n'
  done
  while IFS=$'\t' read -r row_stem section token main marked; do
    [ -n "$token" ] || continue
    case "$token" in
      */*) ;;
      *) [ -e "$repository_root/$token" ] || [[ "$token" =~ [A-Za-z0-9_-]\.[A-Za-z][A-Za-z0-9]+$ ]] || continue ;;
    esac
    kept="$kept$row_stem"$'\t'"$section"$'\t'"$token"$'\t'"$main"$'\t'"$marked"$'\n'
    if [ "$marked" = 1 ]; then marked_set="$marked_set$token"$'\n'; fi
  done <<<"$rows"
  while IFS=$'\t' read -r row_stem section token main marked; do
    [ -n "$token" ] || continue
    case "/$token/" in
      */../*)
        self_check_add absent-path "$row_stem $token" "outside the repository"
        continue
        ;;
    esac
    base="$repository_root"
    [ "$main" != 1 ] || base="$main_root"
    if [ -e "$base/$token" ]; then
      [ "$marked" != 1 ] || self_check_add absent-path "$row_stem $token" "marked (new), but it already exists"
    else
      case "$marked_set" in *$'\n'"$token"$'\n'*) continue ;; esac
      self_check_add absent-path "$row_stem $token" "absent, and no task doc marks it (new)"
    fi
  done <<<"$kept"
}

# Applies the waivers to the recorded flags, then prints the uncleared flags
# (each a failure) and the stale waivers.
self_check_report() {
  local waiver prefix reason matched index stale='' count
  count="${#self_check_flag_rules[@]}"
  while IFS= read -r waiver; do
    [ -n "$waiver" ] || continue
    matched=0
    index=0
    while [ "$index" -lt "$count" ]; do
      prefix="- self-check waiver: ${self_check_flag_rules[$index]} ${self_check_flag_subjects[$index]}:"
      if [ "${waiver#"$prefix"}" != "$waiver" ]; then
        matched=1
        reason="${waiver#"$prefix"}"
        reason="${reason#"${reason%%[![:space:]]*}"}"
        reason="${reason%"${reason##*[![:space:]]}"}"
        [ -z "$reason" ] || self_check_flag_cleared[index]=1
      fi
      index=$((index + 1))
    done
    [ "$matched" -eq 1 ] || stale="$stale$waiver"$'\n'
  done < <(self_check_waiver_lines)
  index=0
  while [ "$index" -lt "$count" ]; do
    if [ "${self_check_flag_cleared[$index]}" -eq 0 ]; then
      printf 'self-check: %s: %s: %s\n' "${self_check_flag_rules[$index]}" "${self_check_flag_subjects[$index]}" "${self_check_flag_details[$index]}" >&2
      failures=$((failures + 1))
    fi
    index=$((index + 1))
  done
  while IFS= read -r waiver; do
    [ -z "$waiver" ] || printf 'self-check: stale waiver: %s\n' "$waiver" >&2
  done <<<"$stale"
}

self_check() {
  local stems_text
  [ -f "$readme" ] || return 0
  self_check_flag_rules=()
  self_check_flag_subjects=()
  self_check_flag_details=()
  self_check_flag_cleared=()
  self_check_scripts=''
  self_check_scripts_loaded=0
  stems_text=$(readme_phase_stems "$readme")
  if [ -n "$stems_text" ]; then
    self_check_overlap "$(files_to_touch_rows "$stems_text")"
    self_check_repo_wide "$stems_text"
  fi
  self_check_absent_path
  self_check_report
}
