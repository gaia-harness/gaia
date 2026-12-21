# shellcheck shell=bash
# The _gaia_reaper_row_* fields and the other lowercase globals are set by
# state-reaper-lib.sh.
# shellcheck disable=SC2154
#
# Candidate enumeration and per-class reaping over state-reaper-lib.sh, whose
# header owns the retention vocabulary these functions execute.
#
# Callers load the registry (gaia_reaper_load_registry) and take a snapshot
# (gaia_reaper_snapshot) first: a candidate is processed only when the loaded
# registry classifies it to the row being reaped, so with no registry loaded
# nothing is a candidate, and with no snapshot every liveness-dependent class
# reads disabled. The entry points gaia_reaper_reap_row and gaia_reaper_reap_key
# return 0 and print `removed <path>`, `refused <path>: <reason>` and
# `skipped <row-id>: <reason>` lines; paths are relative to .gaia/local.

_gaia_reaper_classes_directory="${BASH_SOURCE[0]%/*}"
[ "$_gaia_reaper_classes_directory" = "${BASH_SOURCE[0]}" ] && _gaia_reaper_classes_directory="."
# shellcheck source=/dev/null
. "$_gaia_reaper_classes_directory/state-reaper-lib.sh"
unset _gaia_reaper_classes_directory

# _gaia_reaper_kind_into <absolute-path>: sets _gaia_reaper_kind.
_gaia_reaper_kind_into() {
  if [ -L "$1" ]; then _gaia_reaper_kind='link'; elif [ -d "$1" ]; then _gaia_reaper_kind='dir'; else _gaia_reaper_kind='file'; fi
}

# _gaia_reaper_line_in <needle> <newline-list>
_gaia_reaper_line_in() {
  case "
${2-}
" in *"
$1
"*) return 0 ;; esac
  return 1
}

# _gaia_reaper_real_directory <local-root> <relative-directory>: rc 0 when
# the directory exists with no symlink from .gaia/local down to it.
_gaia_reaper_real_directory() {
  [ -z "$2" ] && return 0
  _gaia_registry_sweep_contained "$1" "$2" && [ -d "$1/$2" ] && [ ! -L "$1/$2" ]
}

# _gaia_reaper_walk_alternative <local-root> <alternative>: every path at the
# alternative's own depth that its pattern matches. A prefix alternative
# without a placeholder yields its direct children; one with a placeholder
# yields the paths at the placeholder's depth.
_gaia_reaper_walk_alternative() {
  local local_root="$1" pattern="${2%/}" tail head base depth base_depth slashes absolute relative
  while [ "${pattern#*<*>}" != "$pattern" ]; do
    pattern="${pattern%%<*}*${pattern#*>}"
  done
  if [ "$_gaia_reaper_row_match" = prefix ]; then
    if [ "${pattern#*\*}" = "$pattern" ]; then
      pattern="$pattern/*"
    else
      tail="${pattern#*\*}"
      pattern="${pattern%%\**}*${tail%%/*}"
    fi
  fi
  head="${pattern%%[*?[]*}"
  case "$head" in */*) base="${head%/*}" ;; *) base="" ;; esac
  slashes="${pattern//[!\/]/}"
  depth=$((${#slashes} + 1))
  base_depth=0
  if [ -n "$base" ]; then
    slashes="${base//[!\/]/}"
    base_depth=$((${#slashes} + 1))
  fi
  _gaia_reaper_real_directory "$local_root" "$base" || return 0
  while IFS= read -r -d '' absolute; do
    relative="${absolute#"$local_root"/}"
    if [ "$_gaia_reaper_row_match" = exact ]; then
      [ "$relative" = "$pattern" ] && printf '%s\n' "$relative"
    else
      # shellcheck disable=SC2254
      case "$relative" in $pattern) printf '%s\n' "$relative" ;; esac
    fi
  done < <(find -P "$local_root${base:+/$base}" -mindepth $((depth - base_depth)) -maxdepth $((depth - base_depth)) -print0 2>/dev/null)
}

# _gaia_reaper_walk_nested <local-root> <row-directory> <live-keys>: the
# topmost paths under the row directory that are not live. The walk descends
# only into a strict ancestor of a live key, so a candidate never holds
# another key's folder.
_gaia_reaper_walk_nested() {
  local local_root="$1" row_directory="$2" live_keys="$3" prefix absolute key live_key descend
  local -a queue=("")
  while [ "${#queue[@]}" -gt 0 ]; do
    prefix="${queue[0]}"
    queue=("${queue[@]:1}")
    while IFS= read -r -d '' absolute; do
      key="${prefix:+$prefix/}${absolute##*/}"
      if ! gaia_reaper_path_live "$key" "$live_keys"; then
        printf '%s/%s\n' "$row_directory" "$key"
        continue
      fi
      if [ ! -d "$absolute" ] || [ -L "$absolute" ]; then continue; fi
      descend=0
      while IFS= read -r live_key; do
        case "$live_key" in "$key"/*) descend=1 ;; esac
      done <<<"$live_keys"
      [ "$descend" = 1 ] && queue+=("$key")
    done < <(find -P "$local_root/$row_directory${prefix:+/$prefix}" -mindepth 1 -maxdepth 1 -print0 2>/dev/null)
  done
}

# _gaia_reaper_walk_files <local-root> <row-directory>: every non-directory
# under a normalized-file row.
_gaia_reaper_walk_files() {
  local local_root="$1" row_directory="$2" root absolute
  root="$local_root/$row_directory"
  find -P "$root" -mindepth 1 ! -type d -print0 2>/dev/null | while IFS= read -r -d '' absolute; do
    printf '%s\n' "${absolute#"$local_root"/}"
  done
}

# gaia_reaper_candidates <local-root> <row-json>: the row's candidates,
# classification-filtered. A normalized-path row yields only its topmost
# non-live paths, so it needs the snapshot and yields nothing without it.
gaia_reaper_candidates() {
  local local_root="${1%/}" row_json="${2-}" row_directory raw relative alternative live_keys
  _gaia_reaper_row_fields "$row_json" || return 0
  [ "$_gaia_reaper_row_root" = local ] || return 0
  [ -d "$local_root" ] && [ ! -L "$local_root" ] || return 0
  row_directory="${_gaia_reaper_row_path%%|*}"
  row_directory="${row_directory%/}"
  case "$_gaia_reaper_row_class:$_gaia_reaper_row_key" in
    branch-spent:normalized-path)
      _gaia_reaper_real_directory "$local_root" "$row_directory" || return 0
      live_keys="$(gaia_reaper_live_keys normalize)" || return 0
      raw="$(_gaia_reaper_walk_nested "$local_root" "$row_directory" "$live_keys")"
      ;;
    branch-spent:normalized-file)
      _gaia_reaper_real_directory "$local_root" "$row_directory" || return 0
      raw="$(_gaia_reaper_walk_files "$local_root" "$row_directory")"
      ;;
    *)
      raw=""
      _gaia_reaper_split_alternatives "$_gaia_reaper_row_path"
      for alternative in "${_gaia_reaper_alternatives[@]}"; do
        raw="$raw$(_gaia_reaper_walk_alternative "$local_root" "$alternative")
"
      done
      ;;
  esac
  while IFS= read -r relative; do
    [ -n "$relative" ] || continue
    _gaia_reaper_kind_into "$local_root/$relative"
    _gaia_reaper_classify_into "$relative" "$_gaia_reaper_kind"
    [ "$_gaia_reaper_class_of" = "$_gaia_reaper_row_id" ] || continue
    if [ "$_gaia_reaper_kind" = dir ] && _gaia_reaper_holds_other_rows "$relative" "$_gaia_reaper_row_id"; then
      continue
    fi
    printf '%s\n' "$relative"
  done <<<"$raw"
}

# _gaia_reaper_remove_and_tidy <local-root> <row-json> <row-directory>
# <relative-path>...: safe removal, then `rmdir` of each emptied parent up to,
# never including, the row directory.
_gaia_reaper_remove_and_tidy() {
  local local_root="$1" row_json="$2" row_directory="$3" output line parent
  shift 3
  [ "$#" -gt 0 ] || return 0
  output="$(gaia_reaper_safe_remove "$local_root" "$row_json" "$@")"
  [ -n "$output" ] && printf '%s\n' "$output"
  while IFS= read -r line; do
    case "$line" in "removed "*) ;; *) continue ;; esac
    parent="${line#removed }"
    while :; do
      parent="${parent%/*}"
      case "$parent" in "$row_directory"/?*) ;; *) break ;; esac
      [ -L "$local_root/$parent" ] && break
      rmdir "$local_root/$parent" 2>/dev/null || break
    done
  done <<<"$output"
}

# _gaia_reaper_recheck_branches <main-root> <row-id>: the pre-delete
# re-snapshot of refs and the worktree list.
_gaia_reaper_recheck_branches() {
  _gaia_reaper_refresh_git "$1"
  [ -n "${GAIA_REAPER_BRANCHES_OK-}" ] && return 0
  printf 'skipped %s: the branch refs or the worktree list could not be re-read before deleting\n' "$2"
  return 1
}

# _gaia_reaper_reap_branch_spent <main-root> <local-root> <row-json>: a
# normalized-file dot-temp has no key and ages out under the row's days; every
# keyed candidate is re-checked against a fresh snapshot before deletion.
_gaia_reaper_reap_branch_spent() {
  local main_root="$1" local_root="$2" row_json="$3" row_directory candidates relative key window live_keys function_name
  local -a keyed=() removable=()
  row_directory="${_gaia_reaper_row_path%%|*}"
  row_directory="${row_directory%/}"
  candidates="$(gaia_reaper_candidates "$local_root" "$row_json")"
  function_name=normalize
  if gaia_reaper_key_is_slug "$_gaia_reaper_row_key"; then function_name=slug; fi
  live_keys="$(gaia_reaper_live_keys "$function_name")" || return 0
  if [ "$_gaia_reaper_row_key" = line-branch ]; then
    _gaia_reaper_reap_lines "$main_root" "$local_root" "$candidates" "$live_keys"
    return 0
  fi
  while IFS= read -r relative; do
    [ -n "$relative" ] || continue
    window="$_gaia_reaper_row_days"
    if [ "$_gaia_reaper_row_key" = normalized-file ]; then
      case "${relative##*/}" in
        .*)
          gaia_reaper_entry_older_than "$local_root/$relative" "$window" && removable+=("$relative")
          continue
          ;;
      esac
    fi
    key="$(gaia_reaper_entry_key "$row_json" "$relative")" || continue
    _gaia_reaper_key_live "$function_name" "$key" "$live_keys" && continue
    case "$key" in session-*/*) ;; session-*) [ -n "$_gaia_reaper_row_session_days" ] && window="$_gaia_reaper_row_session_days" ;; esac
    gaia_reaper_entry_older_than "$local_root/$relative" "$window" && keyed+=("$relative")
  done <<<"$candidates"
  # gaia:maintainer-only:start
  # Archiving takes as long as tarring every candidate's runs, so it runs
  # before the re-check rather than between the re-check and the delete; the
  # delete's own archive call then skips the stamps saved here and picks up
  # only what was written since.
  if [ "${#keyed[@]}" -gt 0 ]; then
    local -a archived=()
    for relative in "${keyed[@]}"; do
      if gaia_reaper_archive_runs "$local_root" "$relative"; then
        archived+=("$relative")
      else
        printf 'refused %s: its audit runs could not be archived\n' "$relative"
      fi
    done
    keyed=(${archived[@]+"${archived[@]}"})
  fi
  # gaia:maintainer-only:end
  if [ "${#keyed[@]}" -gt 0 ]; then
    _gaia_reaper_recheck_branches "$main_root" "$_gaia_reaper_row_id" || return 0
    live_keys="$(gaia_reaper_live_keys "$function_name")" || return 0
    for relative in "${keyed[@]}"; do
      key="$(gaia_reaper_entry_key "$row_json" "$relative")" || continue
      _gaia_reaper_key_live "$function_name" "$key" "$live_keys" || removable+=("$relative")
    done
  fi
  [ "${#removable[@]}" -gt 0 ] || return 0
  _gaia_reaper_remove_and_tidy "$local_root" "$row_json" "$row_directory" "${removable[@]}"
}

# _gaia_reaper_spent_branches <file> <live-keys>: a JSON array of the file's
# distinct `branch` values that map to no live key, the empty branch included.
_gaia_reaper_spent_branches() {
  local branch key spent="[]"
  while IFS= read -r branch; do
    key="$(gaia_branch_normalize "$branch")"
    [ -n "$key" ] && gaia_reaper_path_live "$key" "$2" && continue
    spent="$(jq -c -n --argjson spent "$spent" --arg branch "$branch" '$spent + [$branch]')" || return 1
  done < <(jq -R -r 'fromjson? | select(type == "object" and (.branch | type) == "string") | .branch' "$1" 2>/dev/null | sort -u)
  printf '%s\n' "$spent"
}

# _GAIA_REAPER_SPENT_LINE_JQ: spent_line holds for a raw line that parses to an
# object whose `branch` is in $spent and whose `time` is older than $days.
# shellcheck disable=SC2016
_GAIA_REAPER_SPENT_LINE_JQ='
def spent_line: (fromjson? // null) | type == "object" and (.branch | type) == "string" and (.branch | IN($spent[]))
  and ((.time | if type == "string" then (try fromdateiso8601 catch null) else null end) as $time
       | $time != null and $time < (now - $days * 86400));
'

# _gaia_reaper_reap_lines <main-root> <local-root> <candidates> <live-keys>:
# the line-branch key. The spent branches are re-read against a fresh snapshot
# before the rewrite. The writer appends with no lock, so the rewrite goes
# through a temporary sibling renamed over the file, and only when the file's
# size has not changed since it was read. An append landing between that check
# and the rename is still lost: the check narrows the window, and closing it
# would need a lock the writer also takes.
_gaia_reaper_reap_lines() {
  local main_root="$1" local_root="$2" relative="${3%%$'\n'*}" target spent size temporary dropped entry
  [ -n "$relative" ] || return 0
  target="$local_root/$relative"
  [ -f "$target" ] && [ ! -L "$target" ] || return 0
  spent="$(_gaia_reaper_spent_branches "$target" "$4")" || return 0
  [ "$spent" != "[]" ] || return 0
  _gaia_reaper_recheck_branches "$main_root" "$_gaia_reaper_row_id" || return 0
  spent="$(_gaia_reaper_spent_branches "$target" "$(gaia_reaper_live_keys normalize)")" || return 0
  [ "$spent" != "[]" ] || return 0
  size="$(wc -c <"$target" | tr -d ' ')"
  dropped="$(jq -R -r --argjson spent "$spent" --argjson days "$_gaia_reaper_row_days" \
    "$_GAIA_REAPER_SPENT_LINE_JQ"'select(spent_line) | fromjson | "\(.time) \(.branch)"' "$target" 2>/dev/null)" || return 0
  [ -n "$dropped" ] || return 0
  temporary="$target.reap.$$"
  if ! jq -R -r --argjson spent "$spent" --argjson days "$_gaia_reaper_row_days" \
    "$_GAIA_REAPER_SPENT_LINE_JQ"'select(spent_line | not)' "$target" >"$temporary" 2>/dev/null; then
    rm -f "$temporary" 2>/dev/null
    return 0
  fi
  if [ "$(wc -c <"$target" | tr -d ' ')" != "$size" ]; then
    rm -f "$temporary" 2>/dev/null
    printf 'skipped %s: the file grew while it was read\n' "$_gaia_reaper_row_id"
    return 0
  fi
  if ! mv -f "$temporary" "$target" 2>/dev/null; then
    rm -f "$temporary" 2>/dev/null
    printf 'skipped %s: the rewritten file could not replace the old one\n' "$_gaia_reaper_row_id"
    return 0
  fi
  while IFS= read -r entry; do
    printf 'removed %s: entry %s\n' "$relative" "$entry"
  done <<<"$dropped"
}

# _gaia_reaper_key_live <normalize|slug> <key> <live-keys>: slugs never nest,
# so they compare by equality; normalized keys compare by path nesting.
_gaia_reaper_key_live() {
  if [ "$1" = slug ]; then _gaia_reaper_line_in "$2" "$3"; else gaia_reaper_path_live "$2" "$3"; fi
}

# _gaia_reaper_age_filters_pass <absolute-path>: the row's `types` and
# `names` filters. A symlink never passes an explicit `types` list.
_gaia_reaper_age_filters_pass() {
  local name glob
  _gaia_reaper_kind_into "$1"
  if [ -n "$_gaia_reaper_row_types" ]; then
    [ "$_gaia_reaper_kind" != link ] || return 1
    case ",$_gaia_reaper_row_types," in *",$_gaia_reaper_kind,"*) ;; *) return 1 ;; esac
  fi
  [ -n "$_gaia_reaper_row_names" ] || return 0
  name="${1##*/}"
  local rest="$_gaia_reaper_row_names"
  while :; do
    glob="${rest%%$'\036'*}"
    # shellcheck disable=SC2254
    case "$name" in $glob) return 0 ;; esac
    [ "$rest" = "$glob" ] && break
    rest="${rest#*$'\036'}"
  done
  return 1
}

# gaia_reaper_reap_row <main-root> <row-json>: applies the row's class with
# the current snapshot. rc 0 always.
gaia_reaper_reap_row() {
  local main_root="${1%/}" row_json="${2-}" local_root reason candidates relative
  local -a spent=()
  _gaia_reaper_row_fields "$row_json" || return 0
  if ! reason="$(gaia_reaper_row_check "$row_json")"; then
    printf 'skipped %s: %s\n' "${_gaia_reaper_row_id:-unnamed row}" "$reason"
    return 0
  fi
  [ "$_gaia_reaper_row_root" = local ] || return 0
  local_root="$main_root/.gaia/local"
  [ -d "$local_root" ] && [ ! -L "$local_root" ] || return 0
  case "$_gaia_reaper_row_class" in
    keep | owned) return 0 ;;
    branch-spent)
      if [ -z "${GAIA_REAPER_BRANCHES_OK-}" ]; then
        printf 'skipped %s: the branch refs or the worktree list could not be read\n' "$_gaia_reaper_row_id"
        return 0
      fi
      _gaia_reaper_reap_branch_spent "$main_root" "$local_root" "$row_json"
      return 0
      ;;
    tree-gone)
      if [ -z "${GAIA_REAPER_TREES_OK-}" ]; then
        printf 'skipped %s: the worktree list could not be read or keyed\n' "$_gaia_reaper_row_id"
        return 0
      fi
      ;;
  esac
  candidates="$(gaia_reaper_candidates "$local_root" "$row_json")"
  while IFS= read -r relative; do
    [ -n "$relative" ] || continue
    case "$_gaia_reaper_row_class" in
      age)
        _gaia_reaper_age_filters_pass "$local_root/$relative" || continue
        gaia_reaper_entry_older_than "$local_root/$relative" "$_gaia_reaper_row_days" || continue
        ;;
      tree-gone) _gaia_reaper_line_in "${relative##*/}" "$GAIA_REAPER_LIVE_TREE_KEYS" && continue ;;
    esac
    spent+=("$relative")
  done <<<"$candidates"
  [ "${#spent[@]}" -gt 0 ] || return 0
  if [ "$_gaia_reaper_row_class" = tree-gone ]; then
    _gaia_reaper_refresh_git "$main_root"
    if [ -z "${GAIA_REAPER_TREES_OK-}" ]; then
      printf 'skipped %s: the worktree list could not be re-read before deleting\n' "$_gaia_reaper_row_id"
      return 0
    fi
    local -a still_spent=()
    for relative in "${spent[@]}"; do
      _gaia_reaper_line_in "${relative##*/}" "$GAIA_REAPER_LIVE_TREE_KEYS" || still_spent+=("$relative")
    done
    [ "${#still_spent[@]}" -gt 0 ] || return 0
    spent=("${still_spent[@]}")
  fi
  gaia_reaper_safe_remove "$local_root" "$row_json" "${spent[@]}"
  return 0
}

# gaia_reaper_reap_key <main-root> <row-json> <key>: removes one branch key's
# entries from one branch-spent row with no age check (the post-merge
# cleanup). The caller maps its branch through the row's writer function.
gaia_reaper_reap_key() {
  local main_root="${1%/}" row_json="${2-}" key="${3-}" local_root row_directory live_keys candidates relative target
  local -a matched=()
  _gaia_reaper_row_fields "$row_json" || return 0
  local row_id="$_gaia_reaper_row_id"
  if [ "$_gaia_reaper_row_class" != branch-spent ] || [ "$_gaia_reaper_row_root" != local ]; then
    printf 'skipped %s: not a branch-spent row of .gaia/local\n' "$row_id"
    return 0
  fi
  local_root="$main_root/.gaia/local"
  [ -d "$local_root" ] && [ ! -L "$local_root" ] || return 0
  _gaia_reaper_refresh_git "$main_root"
  if [ -z "${GAIA_REAPER_BRANCHES_OK-}" ] || [ -z "${GAIA_REAPER_TREES_OK-}" ]; then
    printf 'skipped %s: the branch refs or the worktree list could not be read\n' "$row_id"
    return 0
  fi
  row_directory="${_gaia_reaper_row_path%%|*}"
  row_directory="${row_directory%/}"
  if gaia_reaper_key_is_slug "$_gaia_reaper_row_key"; then
    live_keys="$(gaia_reaper_live_keys slug)" || return 0
    if [ -z "$key" ] || _gaia_reaper_line_in "$key" "$live_keys"; then
      printf 'skipped %s: %s is live\n' "$row_id" "$key"
      return 0
    fi
    candidates="$(gaia_reaper_candidates "$local_root" "$row_json")"
    while IFS= read -r relative; do
      [ -n "$relative" ] || continue
      [ "$(gaia_reaper_entry_key "$row_json" "$relative")" = "$key" ] && matched+=("$relative")
    done <<<"$candidates"
    [ "${#matched[@]}" -gt 0 ] && gaia_reaper_safe_remove "$local_root" "$row_json" "${matched[@]}"
    return 0
  fi
  live_keys="$(gaia_reaper_live_keys normalize)" || return 0
  if gaia_reaper_path_live "$key" "$live_keys"; then
    printf 'skipped %s: %s is live or holds a live key\n' "$row_id" "$key"
    return 0
  fi
  case "$_gaia_reaper_row_key" in
    normalized-path) target="$row_directory/$key" ;;
    normalized-file) target="$row_directory/$key.json" ;;
    *) return 0 ;;
  esac
  [ -e "$local_root/$target" ] || [ -L "$local_root/$target" ] || return 0
  _gaia_reaper_kind_into "$local_root/$target"
  _gaia_reaper_classify_into "$target" "$_gaia_reaper_kind"
  [ "$_gaia_reaper_class_of" = "$row_id" ] || return 0
  [ "$(gaia_reaper_entry_key "$row_json" "$target")" = "$key" ] || return 0
  _gaia_reaper_remove_and_tidy "$local_root" "$row_json" "$row_directory" "$target"
}
