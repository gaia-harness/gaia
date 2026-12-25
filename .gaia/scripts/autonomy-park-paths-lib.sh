#!/usr/bin/env bash
# shellcheck shell=bash
#
# autonomy-park-paths-lib.sh: shortens local paths in the --detail text
# autonomy-park.sh posts on a pull request; STATE.md keeps the detail whole.
# Sourced; defines constants and functions and does no work at source time.
#
#   park_shorten_paths <detail> <main checkout root>
#
# Sets posted_detail to the text with paths under the main checkout made
# relative and the home folder written ~, also where a name spells either folder
# with `-` for every character but a letter or digit, as Claude Code names its
# project folders, or with `+` for each slash. Not caught: a path joined to the
# text before it by a character of PARK_PATH_JOINED, except after a flag such as
# -I or the scheme of a URL to a local file; one joined by `*`, `_` or `#` to
# text that holds a slash; a folder named alone with one of `~%+@-` right after
# it; one whose slashes are escaped or percent-encoded; one that spells either
# folder through a symlink with a space or another of PARK_PATH_DELIMITERS in
# it; a name spelled with `-` or `+` that a letter or digit stands right before,
# that spells a folder through a symlink neither HOME nor <main checkout root>
# is spelled with, or, with `-` outside a UTF-8 locale, a folder whose name is
# not plain ASCII; one of a folder right under the root, unless a slash stands
# before it; and a path under neither folder.

# The characters that end a path token in --detail text. The `]` comes first so
# it stays literal inside a bracket expression.
PARK_PATH_DELIMITERS='][[:space:]`"'\''=,:;()<>{}|'
# A character that makes the slash after it part of a longer path, a name or a
# URL. Any other one can stand right before a path. So can Markdown's `*`, `_`
# and `#`, unless the text they end holds a slash (src/__tests__/x; __tests__/x
# is cut, since it looks like closing emphasis), a one-letter compiler style flag
# (-I/path) after any of these, and the scheme of a URL to a local file (file://,
# vscode://file).
PARK_PATH_JOINED='[:alnum:]./~%+-'
PARK_PATH_START="(((^|[^*_#$PARK_PATH_JOINED])[*_#]*|(^|[$PARK_PATH_DELIMITERS])[^$PARK_PATH_DELIMITERS/]*[*_#])(-[A-Za-z])?|file://|://file)\$"
# What may stand right after a folder named with nothing under it: the end or a
# character no name holds, after any closing `*`, `_` or period.
PARK_PATH_END='^[*_.]*($|[^[:alnum:]*_./~%+@-])'

# cut_folder <folder> <under> <alone>: in posted_detail, write <under> for
# "<folder>/" and <alone> for a <folder> that ends a path. An occurrence inside a
# longer path or name, a relative path or a URL's path, is left as it is.
cut_folder() {
  local folder="$1" under="$2" alone="$3" kept="" rest="$posted_detail" before
  # An empty folder matches at every position and never uses up the text.
  [ -n "$folder" ] || return 0
  while [[ "$rest" == *"$folder"* ]]; do
    before=${rest%%"$folder"*}
    kept=$kept$before
    rest=${rest:$((${#before} + ${#folder}))}
    if [ -n "$kept" ] && ! [[ "$kept" =~ $PARK_PATH_START ]]; then
      kept=$kept$folder
    elif [[ "$rest" == /* ]]; then
      rest=${rest#/}
      kept=$kept$under
      # A removed prefix with nothing after it would leave no path at all.
      if [ -z "$under" ] && { [ -z "$rest" ] || [[ "$rest" =~ $PARK_PATH_END ]]; }; then
        kept=$kept./
      fi
    elif [ -z "$rest" ] || [[ "$rest" =~ $PARK_PATH_END ]]; then
      kept=$kept$alone
    else
      kept=$kept$folder
    fi
  done
  posted_detail=$kept$rest
}

# cut_joined_name <folder> <shown>: in posted_detail, write <shown> for each
# name that spells <folder> with `-` or `+`, as the header describes.
cut_joined_name() {
  local folder="$1" shown="$2" name kept rest before start='(^|[^[:alnum:]])$' end
  case "$folder" in /?*) ;; *) return 0 ;; esac
  # `-app` alone also reads as an option, or as the end of a name.
  case "$folder" in /*/*) ;; *) start='/$' ;; esac
  # The letters are listed because a range follows the locale.
  for name in "${folder//[!abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789]/-}" "${folder//\//+}"; do
    case "$name" in
      -*) end='^($|[^[:alnum:]])' ;;
      *) end="^[+/]|$PARK_PATH_END" ;;
    esac
    kept="" rest=$posted_detail
    while [[ "$rest" == *"$name"* ]]; do
      before=${rest%%"$name"*}
      kept=$kept$before
      rest=${rest:$((${#before} + ${#name}))}
      if [[ "$kept" =~ $start ]] && [[ "$rest" =~ $end ]]; then
        kept=$kept$shown
      else
        kept=$kept$name
      fi
    done
    posted_detail=$kept$rest
  done
}

# cut_by_identity <path>: cut_folder the nearest folder the path passes through
# that is the main checkout or the home folder under any spelling. Reads
# main_physical and home_folder.
cut_by_identity() {
  local folder="$1" parent
  # A URL's own slashes: file:///path, vscode://file/path.
  case "$folder" in //file/*) folder=${folder#//file} ;; esac
  while [[ "$folder" == //* ]]; do folder=${folder#/}; done
  # Closing punctuation stands after a folder named with nothing under it.
  while [[ "$folder" == *[![:alnum:]] ]] && [ ! -e "$folder" ]; do folder=${folder%?}; done
  folder=${folder%/}
  while [ -n "$folder" ]; do
    if [ "$folder" -ef "$main_physical" ]; then
      cut_folder "$folder" '' .
      return 0
    elif [ -n "$home_folder" ] && [ "$folder" -ef "$home_folder" ]; then
      cut_folder "$folder" \~/ \~
      return 0
    fi
    parent=${folder%/*}
    [ "$parent" != "$folder" ] || return 0
    folder=$parent
  done
}

park_shorten_paths() {
  local main_root_folder="$2" main_physical folder home_folder home_physical local_path
  posted_detail=$1
  main_physical="$(cd -P -- "$main_root_folder" 2>/dev/null && pwd -P)" || main_physical=$main_root_folder
  for folder in "$main_physical" "$main_root_folder"; do
    cut_folder "$folder" '' .
  done
  home_folder=${HOME:-}
  home_folder=${home_folder%/}
  case "$home_folder" in /?*) ;; *) home_folder='' ;; esac
  if [ -n "$home_folder" ]; then
    home_physical="$(cd -P -- "$home_folder" 2>/dev/null && pwd -P)" || home_physical=$home_folder
    for folder in "$home_physical" "$home_folder"; do
      cut_folder "$folder" \~/ \~
    done
  fi
  # A symlink gives either folder spellings the text cuts above cannot list,
  # so each folder a remaining path passes through is compared by identity.
  while IFS= read -r local_path; do
    cut_by_identity "$local_path"
  done < <(printf '%s\n' "$posted_detail" | grep -oE "/[^$PARK_PATH_DELIMITERS]*")
  # The main checkout first: it may stand under the home folder.
  for folder in "$main_physical" "$main_root_folder"; do
    cut_joined_name "$folder" .
  done
  [ -n "$home_folder" ] || return 0
  for folder in "$home_physical" "$home_folder"; do
    cut_joined_name "$folder" \~
  done
}
