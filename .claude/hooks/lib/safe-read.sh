#!/usr/bin/env bash
# shellcheck shell=bash
# shellcheck disable=SC2034 # the GAIA_SAFE_* results are read by the callers
#
# In-shell splits and strips of text. They run with no file, pipe or fork,
# which is faster than a here-string read loop.
#
#   gaia_safe_read_words <text>
#       Fills GAIA_SAFE_WORDS with the words of the text's first line, split at
#       blanks as `read -r -a` splits them: backslashes kept, no globbing.
#   gaia_safe_read_all_words <text>
#       The same over the whole text, newlines splitting words too.
#   gaia_safe_read_fields <text> <separators>
#       Fills GAIA_SAFE_FIELDS with the text split at any of the separator
#       characters, as an IFS split of them: no globbing, and the empty fields
#       between adjacent non-blank separators kept.
#   gaia_safe_read_segments <text>
#       Fills GAIA_SAFE_FIELDS with the segments, in order, left when the text
#       is cut at newlines and at `$(` ; & | ( ) and backtick. A `$` is dropped
#       only as part of `$(`. A segment can be empty, so a caller skips one with
#       no words.
#   gaia_safe_strip <text> <characters>
#       Sets GAIA_SAFE_STRIPPED to the text with every one of the characters
#       removed.
#   gaia_safe_strip_quotes <word>
#       gaia_safe_strip of `"` and `'`.
#   gaia_safe_strip_quotes_and_backslashes <text>
#       gaia_safe_strip of the bytes bash's quote removal drops: `"`, `'` and `\`.
#   gaia_safe_strip_quote_bytes_or_refuse <text>
#       gaia_safe_strip_quotes_and_backslashes for a blocking hook: when the
#       split fails it exits 2, naming the calling hook. Inside $(...) that ends
#       only the subshell, so such a caller adds `|| exit 2`.
#   gaia_safe_splice_continuations <text>
#       Sets GAIA_SAFE_STRIPPED to the text with every backslash-newline
#       removed, as bash removes a line continuation.
#   gaia_safe_read_lines <text>
#       Fills GAIA_SAFE_LINES with the text's lines as a `while IFS= read -r`
#       loop over a here-string of it reads them: empty lines kept, and always
#       at least one line, so "a\n" gives "a" and "".
#
# The splits leave the caller's IFS and noglob state as they found them.
# Sourced; defines functions and does no work at source time. Bash 3.2
# compatible.

gaia_safe_read_words() {
  # In a multibyte locale bash 3.2 cuts at the first newline in time quadratic
  # in the text; a newline byte is part of no multibyte character, so the cut
  # runs on bytes, and only when there is a newline to cut at.
  local LC_ALL=C
  local IFS=$' \t\n' line="$1" glob_was_off=0
  case "$line" in *$'\n'*) line="${line%%$'\n'*}" ;; esac
  case $- in *f*) glob_was_off=1 ;; esac
  set -f
  # shellcheck disable=SC2206 # split at blanks on purpose, globbing off
  GAIA_SAFE_WORDS=($line)
  [ "$glob_was_off" -eq 1 ] || set +f
}

gaia_safe_read_all_words() {
  local IFS=$' \t\n' glob_was_off=0
  case $- in *f*) glob_was_off=1 ;; esac
  set -f
  # shellcheck disable=SC2206 # split at blanks on purpose, globbing off
  GAIA_SAFE_WORDS=($1)
  [ "$glob_was_off" -eq 1 ] || set +f
}

gaia_safe_read_fields() {
  local IFS="$2" glob_was_off=0
  case $- in *f*) glob_was_off=1 ;; esac
  set -f
  # shellcheck disable=SC2206 # split at the separators on purpose, globbing off
  GAIA_SAFE_FIELDS=($1)
  [ "$glob_was_off" -eq 1 ] || set +f
}

# Here and in gaia_safe_strip, not `${text//.../...}`: on bash 3.2 its
# time grows far faster than the text when the pattern matches often, seconds at
# a few kilobytes. An IFS split's does not.
gaia_safe_read_segments() {
  local LC_ALL=C piece joined position=0
  local -a pieces=()
  # `$(` is two characters, which an IFS split cannot cut at, so the text is
  # first cut at every `(` and the `$` before each one dropped. An IFS split
  # drops the empty field after a final separator, so a `(` is added at the
  # end: a text ending in `$(` then loses that `$` too.
  gaia_safe_read_fields "$1(" '(' || return 1
  local field_count=${#GAIA_SAFE_FIELDS[@]}
  for piece in ${GAIA_SAFE_FIELDS[@]+"${GAIA_SAFE_FIELDS[@]}"}; do
    position=$((position + 1))
    if [ "$position" -lt "$field_count" ]; then
      case "$piece" in *'$') piece="${piece%?}" ;; esac
    fi
    pieces[${#pieces[@]}]="$piece"
  done
  local IFS=$'\n'
  joined="${pieces[*]-}"
  gaia_safe_read_fields "$joined" $';&|`)\n'
}

gaia_safe_strip() {
  local LC_ALL=C
  gaia_safe_read_fields "$1" "$2" || return 1
  local IFS=''
  GAIA_SAFE_STRIPPED="${GAIA_SAFE_FIELDS[*]-}"
}

gaia_safe_strip_quotes() {
  GAIA_SAFE_STRIPPED="$1"
  case "$1" in *[\"\']*) ;; *) return 0 ;; esac
  gaia_safe_strip "$1" "\"'"
}

gaia_safe_strip_quotes_and_backslashes() {
  gaia_safe_strip "$1" "\"'\\"
}

gaia_safe_strip_quote_bytes_or_refuse() {
  gaia_safe_strip_quotes_and_backslashes "$1" && return 0
  local hook_path="${BASH_SOURCE[1]}"
  printf 'BLOCKED: %s cannot split this command, so it cannot be checked. Retry the call; if it is refused again, stop and report it.\n' "${hook_path##*/}" >&2
  exit 2
}

# A two-character match, which an IFS split cannot make. In the C locale
# bash 3.2 runs the substitution several times faster than in a UTF-8 one.
gaia_safe_splice_continuations() {
  local LC_ALL=C
  GAIA_SAFE_STRIPPED=${1//\\$'\n'/}
}

gaia_safe_read_lines() {
  local rest="$1" glob_was_off=0
  GAIA_SAFE_LINES=()
  # A split at IFS newlines drops empty lines, so it serves only a text with
  # none but a final one: no blank line and no leading newline. It is linear
  # on bash 3.2; any other text takes the chunked walk below.
  case "$rest" in
    $'\n'* | *$'\n\n'*) ;;
    *)
      local IFS=$'\n'
      case $- in *f*) glob_was_off=1 ;; esac
      set -f
      # shellcheck disable=SC2206 # split at newlines on purpose, globbing off
      GAIA_SAFE_LINES=($rest)
      [ "$glob_was_off" -eq 1 ] || set +f
      case "$rest" in '' | *$'\n') GAIA_SAFE_LINES[${#GAIA_SAFE_LINES[@]}]='' ;; esac
      return 0
      ;;
  esac
  # Each cut copies the string it cuts, and in a multibyte locale bash 3.2
  # converts that whole string first, so the walk cuts bytes (a newline byte is
  # part of no multibyte character) of one chunk at a time, never of the rest
  # of the text.
  local LC_ALL=C pending='' offset=0
  while [ "$offset" -lt "${#rest}" ]; do
    pending="$pending${rest:offset:4096}"
    offset=$((offset + 4096))
    while [[ "$pending" == *$'\n'* ]]; do
      GAIA_SAFE_LINES[${#GAIA_SAFE_LINES[@]}]="${pending%%$'\n'*}"
      pending="${pending#*$'\n'}"
    done
  done
  GAIA_SAFE_LINES[${#GAIA_SAFE_LINES[@]}]="$pending"
}
