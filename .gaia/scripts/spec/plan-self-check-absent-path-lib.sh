#!/usr/bin/env bash
# Sourced by plan-self-check-lib.sh: the absent-path rule, whose contract is in
# that file's header. Defines self_check_absent_path, its helpers and
# self_check_marked_new_paths (called by self_check_repo_wide), and runs nothing at
# source time; relies on plan-self-check-lib.sh's caller globals and on
# self_check_add.
# shellcheck disable=SC2154 # the globals are assigned by the sourcing script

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
  local row_stem section token main marked base basenames='' extensions=''
  main_root=$(self_check_main_root)
  for task_file in ${task_files[@]+"${task_files[@]}"}; do
    stem="$(basename "$task_file" .md)"
    rows="$rows$(self_check_path_tokens "$stem" "$main_root" "$task_file")"$'\n'
  done
  while IFS=$'\t' read -r row_stem section token main marked; do
    [ -n "$token" ] || continue
    case "$token" in
      */*) ;;
      *)
        [ -e "$repository_root/$token" ] || [ "$marked" = 1 ] || {
          [[ "$token" =~ [A-Za-z0-9_-]\.[A-Za-z][A-Za-z0-9]+$ ]] || continue
          [ -n "$basenames" ] || basenames=$'\n'$({ git -C "$repository_root" ls-files -z --cached --others --exclude-standard 2>/dev/null | tr '\0' '\n'; for task_file in ${task_files[@]+"${task_files[@]}"}; do find "$(dirname "$task_file")" -type f 2>/dev/null; done; } | awk -F/ 'NF { print $NF }')$'\n'
          case "$basenames" in *$'\n'"$token"$'\n'*) continue ;; esac
          # A dotted code identifier (console.error) or module stem (entry.client)
          # is shaped like a file name; its extension is one no file carries.
          [ -n "$extensions" ] || extensions=$'\n'$(awk 'match($0, /[^.]\.[A-Za-z][A-Za-z0-9]+$/) { print substr($0, RSTART + 2) }' <<<"$basenames" | sort -u)$'\n'
          case "$extensions" in *$'\n'"${token##*.}"$'\n'*) ;; *) continue ;; esac
        }
        ;;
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
