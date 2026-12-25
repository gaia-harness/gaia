#!/usr/bin/env bash
# Quote and comment reading for the read-side secret guard.
#
# Sourced by lib/reader-operands.sh, whose callers also source lib/safe-read.sh
# and lib/reader-programs.sh before calling gaia_reader_cut_comment. Does no
# work at source time.

# The quote the text read so far leaves open; whether the last token read is a
# piece of a longer quoted string, with a quote open before it or after it; and
# that token without its quoting, any quote that is itself quoted text kept.
_gaia_ro_open_quote=''
_gaia_ro_in_quoted_string=0
_gaia_ro_unquoted=''

# Read one token's quotes. The text is taken in short pieces, because each cut
# copies what is left of it: over the whole text, the time bash 3.2 needs grows
# with the square of its length. Clear _gaia_ro_open_quote before each walk.
_gaia_ro_track_quotes() {
  local text="$1" rest before run_length
  local opened_before=$_gaia_ro_open_quote

  _gaia_ro_unquoted=''
  while [ -n "$text" ]; do
    rest=${text:0:200}
    text=${text:200}
    # A backslash stays in one piece with the character it escapes: only an odd
    # run of them at the end escapes the character after the cut.
    before=${rest##*[!\\]}
    if [ $((${#before} % 2)) -eq 1 ]; then
      rest+=${text:0:1}
      text=${text:1}
    fi
    while :; do
      case "$_gaia_ro_open_quote" in
        \') before=${rest%%\'*} ;;
        \") before=${rest%%[\"\\]*} ;;
        *) before=${rest%%[\"\'\\]*} ;;
      esac
      _gaia_ro_unquoted+=$before
      [ "$before" != "$rest" ] || break
      rest=${rest:${#before}}
      case "$rest" in
        \\*)
          # A run of backslashes at once, with the character an odd one escapes.
          before=${rest%%[!\\]*}
          run_length=$((${#before} + ${#before} % 2))
          _gaia_ro_unquoted+=${rest:0:run_length}
          rest=${rest:run_length - 1}
          ;;
        *) if [ -n "$_gaia_ro_open_quote" ]; then _gaia_ro_open_quote=''; else _gaia_ro_open_quote=${rest:0:1}; fi ;;
      esac
      rest=${rest:1}
    done
  done

  _gaia_ro_in_quoted_string=0
  if [ -n "$opened_before$_gaia_ro_open_quote" ]; then _gaia_ro_in_quoted_string=1; fi
}

# Sets GAIA_READER_STRIPPED to the segment's words ahead of its trailing comment,
# the first word that starts with `#` outside quotes, read from the quote its
# command leaves open, and GAIA_READER_HAS_COMMENT to 1. A segment with no
# comment is left as it is. A `#` after an escaped blank starts no comment.
# Returns 1 when the split fails, for the caller to deny.
GAIA_READER_HAS_COMMENT=0
gaia_reader_cut_comment() {
  local word before previous=''
  local -a kept=()
  GAIA_READER_STRIPPED=$1
  GAIA_READER_HAS_COMMENT=0
  case "$1" in '#'* | *[[:blank:]]'#'*) ;; *) return 0 ;; esac
  gaia_safe_read_words "$1" || return 1
  # shellcheck disable=SC2154 # set by lib/reader-programs.sh
  _gaia_ro_open_quote=$_gaia_ro_command_quote
  for word in ${GAIA_SAFE_WORDS[@]+"${GAIA_SAFE_WORDS[@]}"}; do
    if [ -z "$_gaia_ro_open_quote" ]; then
      before=${previous##*[!\\]}
      case "$word" in
        '#'*)
          if [ $((${#before} % 2)) -eq 0 ]; then
            GAIA_READER_HAS_COMMENT=1
            break
          fi
          ;;
      esac
    fi
    case "$word" in *[\"\']*) _gaia_ro_track_quotes "$word" ;; esac
    kept[${#kept[@]}]=$word
    previous=$word
  done
  [ "$GAIA_READER_HAS_COMMENT" -eq 1 ] || return 0
  local IFS=' '
  GAIA_READER_STRIPPED="${kept[*]-}"
}

# Strip one matching pair of surrounding quotes from a token, into
# GAIA_READER_STRIPPED: the walk strips every word of a command, and a fork for
# each adds seconds to a long one. PUBLIC, under the gaia_reader_ prefix: the
# hook and the path predicates in lib/sensitive-paths.sh call it too, so a token
# reaches the predicate in the same shape whichever arm produced it. It is one
# definition so a correction here (escaped quotes, a backtick pair, nesting)
# reaches every caller.
GAIA_READER_STRIPPED=''
gaia_reader_set_stripped() {
  GAIA_READER_STRIPPED="$1"
  case "$GAIA_READER_STRIPPED" in
    \"*\") GAIA_READER_STRIPPED=${GAIA_READER_STRIPPED#\"}; GAIA_READER_STRIPPED=${GAIA_READER_STRIPPED%\"} ;;
    \'*\') GAIA_READER_STRIPPED=${GAIA_READER_STRIPPED#\'}; GAIA_READER_STRIPPED=${GAIA_READER_STRIPPED%\'} ;;
  esac
}

# The same, printed. Keep it last in this file: the hook probes for it to prove
# the whole file loaded.
gaia_reader_strip_quotes() {
  gaia_reader_set_stripped "$1"
  printf '%s' "$GAIA_READER_STRIPPED"
}
