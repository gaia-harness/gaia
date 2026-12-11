#!/usr/bin/env bash
# shellcheck shell=bash
# shellcheck disable=SC2034 # the GAIA_SAFE_* results are read by the callers
#
# The one read primitive for the write readings (audit-loop-write-scan.sh,
# bash-write-target.sh, the autonomy gate's libraries and the guards that call
# them) and for the autonomy gate's clearance (autonomy-clearance.sh). Each of
# those callers reads "nothing found" as "no write", so a read that fails must
# never come back looking like an empty result. Two ways a read fails silently:
#
#   - Bash 3.2 writes a here-string to a temp file. When it cannot (a full
#     disk, a zero file-size limit) the read sees no input, and a loop over it
#     runs zero times.
#   - A filter in a pipe or a substitution (sed, tr, jq) that fails, or meets
#     input its locale rejects, prints nothing or part of its output.
#
# So the splits run in the shell, with no file, pipe or fork, and cannot fail
# to read; every external filter runs through gaia_safe_read_pipe, which tells
# "could not read" apart from an empty result. lint-safe-read.sh bans the bare
# shapes in the files it names.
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
#   gaia_safe_read_lines <text>
#       Fills GAIA_SAFE_LINES with the text's lines as a `while IFS= read -r`
#       loop over a here-string of it reads them: empty lines kept, and always
#       at least one line, so "a\n" gives "a" and "".
#   gaia_safe_read_pipe <text> <command> [argument...]
#       Runs the command on the text through a pipe under LC_ALL=C and sets
#       GAIA_SAFE_OUTPUT to its output, trailing newlines stripped as `$( )`
#       strips them. Returns 0 only when both sides of the pipe exit 0 and the
#       sentinel printed after them arrives. Returns 1, with GAIA_SAFE_OUTPUT
#       empty, on any other outcome and on a text that holds the sentinel
#       itself, which could otherwise forge it.
#
# The splits leave the caller's IFS and noglob state as they found them.
# Sourced; defines functions and does no work at source time. Bash 3.2
# compatible.

_GAIA_SAFE_READ_END=$'\036gaia-safe-read-end\036'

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

gaia_safe_read_pipe() {
  local text="$1" output
  shift
  GAIA_SAFE_OUTPUT=''
  case "$text" in *"$_GAIA_SAFE_READ_END"*) return 1 ;; esac
  output=$(
    printf '%s' "$text" | LC_ALL=C "$@"
    statuses="${PIPESTATUS[0]}:${PIPESTATUS[1]}"
    [ "$statuses" = 0:0 ] && printf '%s' "$_GAIA_SAFE_READ_END"
  ) || return 1
  case "$output" in *"$_GAIA_SAFE_READ_END") ;; *) return 1 ;; esac
  output="${output%"$_GAIA_SAFE_READ_END"}"
  while [[ "$output" == *$'\n' ]]; do output="${output%$'\n'}"; done
  GAIA_SAFE_OUTPUT="$output"
}
