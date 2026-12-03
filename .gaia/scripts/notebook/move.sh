#!/usr/bin/env bash
# move.sh: the one-time move of research from its pre-notebook location into
# the notebook, plus the auto-memory report and repoint that go with it. Run
# from the main checkout.
#
# Usage: move.sh <run|check|memory-report|memory-repoint>
#
#   run              register and rename every research item into the
#                    notebook, then write the move-complete marker. Prints a
#                    report on stdout.
#   check            exit 3 while the move is pending, else 0.
#   memory-report    list the auto-memory files that name an old location.
#   memory-repoint   rewrite exactly the old prefix in exactly those
#                    files; refuses a symlink; runs no part of the move.
#
# Exit: 0 ok, 2 usage, 3 (check only) move pending, 9 refused (a precondition
# failed; nothing moved), 1 any other failure, or a status passed through from
# the notebook or lock library (for example 4 corrupt catalog, 75 lock
# timeout). After a 1 a re-run converges:
# every step is idempotent and the marker is written last.
#
# Never deletes: items move by rename (never copy), a both-present collision
# keeps both copies, and this file calls no rm. The marker is written last. A
# rename is atomic on one device, which the device check enforces because mv
# across devices silently copies and then deletes.
#
# This is the one non-library script that may name the old root, and it
# reaches the catalog only through the sourced library functions.
# The move body runs by name through the lock helpers, which shellcheck cannot follow.
# shellcheck disable=SC2329
set -uo pipefail

_move_script_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=SCRIPTDIR/notebook-lib.sh
. "${_move_script_directory}/notebook-lib.sh" || {
  echo "move: cannot load the notebook library; nothing moved" >&2
  exit 1
}

_MOVE_COMMAND="bash .gaia/scripts/notebook/move.sh"

_move_usage() {
  printf 'usage: move.sh {run | check | memory-report | memory-repoint}\n' >&2
  return 2
}

_move_refuse() {
  printf 'move: refused: %s\n' "$1" >&2
}

# Device id of a path. GNU stat takes -c, BSD stat takes -f; GNU's -f means
# filesystem status and would print an unrelated number, so -c is tried first.
_move_device_id() {
  local path="$1" identifier
  if identifier="$(stat -c %d -- "$path" 2>/dev/null)" && [[ "$identifier" =~ ^[0-9]+$ ]]; then
    printf '%s\n' "$identifier"
    return 0
  fi
  if identifier="$(stat -f %d -- "$path" 2>/dev/null)" && [[ "$identifier" =~ ^[0-9]+$ ]]; then
    printf '%s\n' "$identifier"
    return 0
  fi
  return 1
}

# Prints the entry names directly under a directory, dotfiles included.
_move_entry_names() {
  local directory="$1" entry
  [ -d "$directory" ] || return 0
  find "$directory" -mindepth 1 -maxdepth 1 -print | LC_ALL=C sort | while IFS= read -r entry; do
    printf '%s\n' "${entry##*/}"
  done
}

_move_names_old_prefix() {
  local file="$1" prefix
  prefix="$(gaia_notebook_legacy_prefix research)" || return 2
  grep -qIF -- "$prefix" "$file" 2>/dev/null
}

# Regular files directly under the auto-memory folder that name an old prefix.
_move_memory_files() {
  local memory_directory entry
  memory_directory="$(gaia_notebook_memory_directory)" || return 0
  [ -d "$memory_directory" ] || return 0
  while IFS= read -r entry; do
    [ -n "$entry" ] || continue
    [ -f "$memory_directory/$entry" ] && [ ! -L "$memory_directory/$entry" ] || continue
    if _move_names_old_prefix "$memory_directory/$entry"; then
      printf '%s\n' "$memory_directory/$entry"
    fi
  done < <(_move_entry_names "$memory_directory")
}

_move_memory_report() {
  _move_memory_files
}

_move_memory_repoint() {
  local memory_directory entry prefix
  memory_directory="$(gaia_notebook_memory_directory)" || return 1
  [ -d "$memory_directory" ] || return 0
  # A symlink naming an old prefix through its target is refused whole, before
  # any write, so the human sees the refusal rather than a half-repointed set.
  while IFS= read -r entry; do
    [ -n "$entry" ] || continue
    if [ -L "$memory_directory/$entry" ] && _move_names_old_prefix "$memory_directory/$entry"; then
      _move_refuse "$memory_directory/$entry is a symlink that names an old location; replace it with a regular file or repoint its target by hand, then re-run. Nothing was changed."
      return 9
    fi
  done < <(_move_entry_names "$memory_directory")
  prefix="$(gaia_notebook_legacy_prefix research)" || return 1
  local file content rewritten
  while IFS= read -r file; do
    [ -n "$file" ] || continue
    # Read the file whole and write it back through the same inode, keeping its
    # mode; the trailing x guards a final newline against command substitution.
    content="$(cat -- "$file"; printf x)"
    content="${content%x}"
    rewritten="$(printf '%s' "$content" | sed -e "s#${prefix//./\\.}#.notebook/research/#g"; printf x)"
    rewritten="${rewritten%x}"
    printf '%s' "$rewritten" > "$file" || return 1
    printf 'move: repointed %s\n' "$file"
  done < <(_move_memory_files)
}

# ---- run: preconditions ------------------------------------------------------

# Each check prints its cause and fix on stderr and returns 1 when it fails.

_move_check_main_checkout() {
  local tree_root
  tree_root="$(gaia_resolve_tree_root "${GAIA_NOTEBOOK_TREE:-}")" || tree_root=""
  if [ -z "$tree_root" ] || [ "$tree_root" != "$main_root" ]; then
    _move_refuse "run from the main checkout, not a linked worktree. Fix: cd to $main_root and run: $_MOVE_COMMAND run"
    return 1
  fi
}

_move_check_gitignore() {
  if ! _gaia_git -C "$main_root" check-ignore -q .notebook 2>/dev/null; then
    _move_refuse "$main_root does not ignore .notebook. Fix: add the line .notebook to its .gitignore, then re-run: $_MOVE_COMMAND run"
    return 1
  fi
}

# Every linked worktree's HEAD must carry the library, or a session in it would
# keep writing to the old locations after the move.
_move_check_worktrees() {
  local line worktree_path="" head="" branch="" prunable=0 offenders=0
  local porcelain
  porcelain="$(_gaia_git -C "$main_root" worktree list --porcelain 2>/dev/null)" || {
    _move_refuse "cannot list the linked worktrees of $main_root. Fix: check the repository state with git worktree list, then re-run."
    return 1
  }
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      "worktree "*)
        worktree_path="${line#worktree }"; head=""; branch=""; prunable=0
        ;;
      "HEAD "*) head="${line#HEAD }" ;;
      "branch "*) branch="${line#branch refs/heads/}" ;;
      detached) branch="(detached HEAD)" ;;
      "prunable"*) prunable=1 ;;
      "")
        if _move_worktree_is_offender "$worktree_path" "$head" "$branch" "$prunable"; then offenders=1; fi
        worktree_path=""
        ;;
    esac
  done <<EOF_PORCELAIN
$porcelain

EOF_PORCELAIN
  [ "$offenders" -eq 0 ]
}

_move_worktree_is_offender() {
  local worktree_path="$1" head="$2" branch="$3" prunable="$4" physical
  [ -n "$worktree_path" ] || return 1
  [ "$prunable" -eq 0 ] || return 1
  physical="$(cd -- "$worktree_path" 2>/dev/null && pwd -P)" || physical="$worktree_path"
  [ "$physical" != "$main_root" ] || return 1
  if [ -n "$head" ] && _gaia_git -C "$main_root" cat-file -e "$head:.gaia/scripts/notebook/notebook-lib.sh" 2>/dev/null; then
    return 1
  fi
  printf 'move: refused: worktree %s (branch %s) has no notebook library at its HEAD. Fix: catch that branch up with main, or remove the worktree, then re-run: %s run\n' \
    "$worktree_path" "${branch:-unknown}" "$_MOVE_COMMAND" >&2
  return 0
}

_move_check_devices() {
  local main_device root_device
  main_device="$(_move_device_id "$main_root")" || {
    _move_refuse "cannot read the device id of $main_root. Fix: install a stat that supports -c or -f, then re-run."
    return 1
  }
  [ -d "$research_root" ] || return 0
  root_device="$(_move_device_id "$research_root")" || {
    _move_refuse "cannot read the device id of $research_root. Fix: check the folder is readable, then re-run."
    return 1
  }
  if [ "$root_device" != "$main_device" ]; then
    _move_refuse "$research_root is on a different device than $main_root/.notebook, and mv across devices copies then deletes. Fix: put them on one device, then re-run: $_MOVE_COMMAND run"
    return 1
  fi
}

# ---- run: steps ----------------------------------------------------------------

_move_fold_research() {
  local name
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    [ -d "$research_root/$name" ] && [ ! -L "$research_root/$name" ] || continue
    gaia_notebook_valid_id research "$name" 2>/dev/null || continue
    gaia_notebook_register research "$name" untagged "" || return 1
  done < <(_move_entry_names "$research_root")
}

# Moves one item by rename. Sets move_result to moved, collision or failed.
_move_item() {
  local source_path="$1" destination_path="$2"
  if [ -e "$destination_path" ] || [ -L "$destination_path" ]; then
    move_result=collision
    return 0
  fi
  if mv -- "$source_path" "$destination_path"; then
    move_result=moved
    return 0
  fi
  move_result=failed
  return 1
}

_move_note_left() {
  report_lines="${report_lines}move: left in place: ${1#"$main_root/"} ($2)"$'\n'
}

_move_note_collision() {
  report_lines="${report_lines}move: collision, both copies kept (the notebook copy is untouched): ${1#"$main_root/"}"$'\n'
  collision_count=$((collision_count + 1))
}

_move_rename_research() {
  local name destination_directory moved_folders=0 moved_files=0
  [ -d "$research_root" ] || return 0
  destination_directory="$notebook_root/research"
  mkdir -p -- "$destination_directory" || return 1
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    case "$name" in
      .*) _move_note_left "$research_root/$name" "dotfile"; continue ;;
    esac
    if [ -L "$research_root/$name" ]; then
      _move_note_left "$research_root/$name" "symlink"
      continue
    fi
    if [ -d "$research_root/$name" ] && ! gaia_notebook_valid_id research "$name" 2>/dev/null; then
      _move_note_left "$research_root/$name" "name is not a valid research slug"
      continue
    fi
    if [ ! -d "$research_root/$name" ] && [ ! -f "$research_root/$name" ]; then
      _move_note_left "$research_root/$name" "not a regular file or folder"
      continue
    fi
    _move_item "$research_root/$name" "$destination_directory/$name" || {
      printf 'move: could not rename %s into the notebook; re-run to converge\n' "$research_root/$name" >&2
      return 1
    }
    if [ "$move_result" = collision ]; then
      _move_note_collision "$research_root/$name"
    elif [ -d "$destination_directory/$name" ]; then
      moved_folders=$((moved_folders + 1))
    else
      moved_files=$((moved_files + 1))
      report_lines="${report_lines}move: loose research file moved: research/$name"$'\n'
    fi
  done < <(_move_entry_names "$research_root")
  report_lines="${report_lines}move: moved research folders: $moved_folders"$'\n'
  report_lines="${report_lines}move: moved loose research files: $moved_files"$'\n'
}

# Lists text files that name an old prefix, under the run states and inside the
# moved notebook, so the human can repoint them.
_move_report_stale_references() {
  local prefix file state_directory
  prefix="$(gaia_notebook_legacy_prefix research)" || return 1
  state_directory="$main_root/.gaia/local/runs"
  if [ -d "$state_directory" ]; then
    while IFS= read -r file; do
      [ -n "$file" ] || continue
      if grep -qIF -e "$prefix" -- "$file" 2>/dev/null; then
        report_lines="${report_lines}move: run state names an old location: ${file#"$main_root/"}"$'\n'
      fi
    done < <(find "$state_directory" -name STATE.md -type f -print | LC_ALL=C sort)
  fi
  if [ -d "$notebook_root" ]; then
    while IFS= read -r file; do
      [ -n "$file" ] || continue
      report_lines="${report_lines}move: notebook file names an old location: ${file#"$main_root/"}"$'\n'
    done < <(grep -rIlF -e "$prefix" -- "$notebook_root" 2>/dev/null | LC_ALL=C sort)
  fi
}

_move_body() {
  local memory_file memory_count=0 marker
  report_lines=""
  collision_count=0

  _move_fold_research || return 1
  _move_rename_research || return 1

  marker="$(gaia_notebook_move_state)" || return 1
  if [ "$marker" != "done" ]; then
    gaia_notebook_set_move_complete || return 1
  fi

  _move_report_stale_references || return 1
  printf '%s' "$report_lines"
  printf 'move: collisions: %s\n' "$collision_count"
  while IFS= read -r memory_file; do
    [ -n "$memory_file" ] || continue
    printf 'move: memory file names an old location: %s\n' "$memory_file"
    memory_count=$((memory_count + 1))
  done < <(_move_memory_files)
  if [ "$memory_count" -gt 0 ]; then
    printf 'move: to repoint those memory files, run: %s memory-repoint\n' "$_MOVE_COMMAND"
  fi
  printf 'move: complete\n'
}

_move_run() {
  [ "$#" -eq 0 ] || { _move_usage; return 2; }
  command -v jq >/dev/null 2>&1 || { echo "move: jq is required and was not found on PATH" >&2; return 1; }
  main_root="$(_gaia_notebook_main)" || { _move_refuse "the main checkout does not resolve from here. Fix: run from inside the repository's main checkout."; return 9; }
  notebook_root="$main_root/.notebook"
  research_root="$(gaia_notebook_legacy_root research "$main_root")"

  _move_check_main_checkout || return 9
  _move_check_gitignore || return 9
  _move_check_worktrees || return 9
  _move_check_devices || return 9

  gaia_notebook_with_catalog_lock _move_body
}

_move_check() {
  local state
  state="$(gaia_notebook_move_state)" || return $?
  if [ "$state" = pending ]; then
    printf 'move: pending. Next step: from the main checkout, run: %s run\n' "$_MOVE_COMMAND" >&2
    return 3
  fi
  return 0
}

_move_main() {
  local verb="${1:-}"
  [ "$#" -ge 1 ] && shift
  case "$verb" in
    run) _move_run "$@" ;;
    check) [ "$#" -eq 0 ] || { _move_usage; return 2; }; _move_check ;;
    memory-report) [ "$#" -eq 0 ] || { _move_usage; return 2; }; _move_memory_report ;;
    memory-repoint) [ "$#" -eq 0 ] || { _move_usage; return 2; }; _move_memory_repoint ;;
    *) _move_usage ;;
  esac
}

_move_main "$@"
exit $?
