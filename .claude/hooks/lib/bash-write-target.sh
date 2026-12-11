#!/usr/bin/env bash
# Sourced library: find the file a shell command line writes.
#
# gaia_bash_command_writes_target walks the command's tokens and, for each
# recognised write shape, hands the named target to a caller-supplied predicate.
# The shapes: an output redirect (> or >>, spaced or glued to the target), every
# token after a program in write-programs.sh's GAIA_WRITE_OPERAND_PROGRAMS, a
# program in its GAIA_WRITE_IN_PLACE_PROGRAMS carrying -i (with or without a
# macOS '' backup suffix), and the last non-flag, non-redirect token after cp
# or mv (the destination). A quoted run is rejoined so a path with a space
# reaches the predicate whole.
#
# It is best-effort and biased toward allowing on ambiguity: Bash vectors are
# unbounded, so a shape it does not recognise passes. A command it cannot read
# in full (a read safe-read.sh reports unread, or a helper file that did not
# load) is no ambiguity: gaia_bash_command_writes_target reports a write
# without calling the predicate, so each guard treats it as a protected write.
# Every PreToolUse
# guard that sources it (grep the hooks for this file's name) gets a shape
# added here.
#
# It is detection only. Each guard keeps its own path rule (the predicate) and
# any exemption, because the guards differ in what they protect, whether they
# deny or ask, and which exemption markers they honour. Nothing here reads jq,
# prints, or exits.
#
# Sourced only; does no work at source time. Bash 3.2 compatible.

[ -n "${GAIA_BASH_WRITE_TARGET_SH:-}" ] && return 0
GAIA_BASH_WRITE_TARGET_SH=1

# Never trust safe-read functions inherited from the environment: a stand-in
# that reads nothing would pass for the real one. Drop them first, so a failed
# load leaves none and the caller reports it. declare -F, not compgen, which
# bash builds without programmable completion lack.
for _gaia_write_target_function_name in $(declare -F); do
  case "$_gaia_write_target_function_name" in
    gaia_safe_read_*) unset -f "$_gaia_write_target_function_name" ;;
  esac
done
unset _gaia_write_target_function_name
# shellcheck source=safe-read.sh
. "${BASH_SOURCE[0]%/*}/safe-read.sh" 2>/dev/null
# shellcheck source=write-programs.sh
# Never trust sets inherited from the environment: a preset value would
# narrow every detector. Unset first, so a failed load leaves them empty.
unset GAIA_WRITE_IN_PLACE_PROGRAMS GAIA_WRITE_INTERPRETER_PROGRAMS GAIA_WRITE_OPERAND_PROGRAMS
. "${BASH_SOURCE[0]%/*}/write-programs.sh" 2>/dev/null

# Print the token with one matching pair of surrounding quotes removed.
gaia_write_target_strip_quotes() {
  local text="$1"
  case "$text" in
    \"*\") text=${text#\"}; text=${text%\"} ;;
    \'*\') text=${text#\'}; text=${text%\'} ;;
  esac
  printf '%s' "$text"
}

# Rejoin tokens a quoted run split on whitespace, so a quoted path with a space
# reaches the predicate whole. Result lands in GAIA_WRITE_TARGET_JOINED.
#
# A quote opens only at the start of a word, right after an =, or right after a
# redirect >, so a mid-word closing quote or apostrophe stays inert and cannot
# pair with a later spaced argument. A quote still open when the line ends stays
# open for the next line (GAIA_WRITE_TARGET_QUOTE): the closing quote of a
# multi-line argument that begins its line would otherwise read as an opening
# one and pair with a later quote, swallowing the redirect or mv between them.
# The carry is trusted only when the quote eventually closes; the caller rescans
# with GAIA_WRITE_TARGET_CARRY=0 when it never does, where an unclosed word
# stands alone, since a stray word-start apostrophe in prose would otherwise
# swallow the rest of the command.
#
# The walk is linear in the line on bash 3.2: each word's quotes are found by
# pattern rather than read a character at a time, under LC_ALL=C (every quote
# and opener is ASCII), and a run is joined without rebuilding the line per
# run (_gaia_write_target_join_run). A walk that never closes reads to the end of the line, but
# only twice at most: in it no later word holds the quote it opened, so the
# next such walk must open the other quote, and a third has none left to open.
gaia_write_target_join_quoted() {
  local LC_ALL=C IFS=' '
  local words=("$@") total=$# start=0 stop quote
  # Cleared once copied: on bash 3.2 each function call made from here copies
  # the caller's positional parameters, which would make every call cost the
  # whole line.
  set --
  local final_quote="$GAIA_WRITE_TARGET_QUOTE"
  GAIA_WRITE_TARGET_JOINED=()
  while [ "$start" -lt "$total" ]; do
    quote=""
    [ "$start" -eq 0 ] && quote="$GAIA_WRITE_TARGET_QUOTE"
    stop=$start
    while [ "$stop" -lt "$total" ]; do
      # Only a quote character changes the quote state.
      case "${words[$stop]}" in
        *[\"\']*)
          _gaia_write_target_quote_after "${words[$stop]}" "$quote"
          quote="$_GAIA_WRITE_TARGET_QUOTE_AFTER"
          ;;
      esac
      [ -z "$quote" ] && break
      stop=$((stop + 1))
    done
    final_quote="$quote"
    if [ -n "$quote" ] && [ "$GAIA_WRITE_TARGET_CARRY" = 1 ]; then
      _gaia_write_target_join_run "$start" "$((total - 1))"
      GAIA_WRITE_TARGET_JOINED[${#GAIA_WRITE_TARGET_JOINED[@]}]="$_GAIA_WRITE_TARGET_RUN"
      start=$total
    elif [ -n "$quote" ]; then
      GAIA_WRITE_TARGET_JOINED[${#GAIA_WRITE_TARGET_JOINED[@]}]="${words[$start]}"
      start=$((start + 1))
    else
      _gaia_write_target_join_run "$start" "$stop"
      GAIA_WRITE_TARGET_JOINED[${#GAIA_WRITE_TARGET_JOINED[@]}]="$_GAIA_WRITE_TARGET_RUN"
      start=$((stop + 1))
    fi
  done
  GAIA_WRITE_TARGET_QUOTE="$final_quote"
}

# _gaia_write_target_join_run <first> <last>: set _GAIA_WRITE_TARGET_RUN to the
# words from <first> to <last> of gaia_write_target_join_quoted's `words`,
# joined by single spaces. A slice copies the whole array on every call, so
# one per run is quadratic in the line; a short run is appended word by word
# instead, and only a run longer than _GAIA_WRITE_TARGET_SLICE_WORDS is sliced,
# which bounds the slices to one per that many words.
_GAIA_WRITE_TARGET_SLICE_WORDS=64
_gaia_write_target_join_run() {
  local index="$1"
  if [ "$(($2 - $1))" -ge "$_GAIA_WRITE_TARGET_SLICE_WORDS" ]; then
    _GAIA_WRITE_TARGET_RUN="${words[*]:$1:$2-$1+1}"
    return 0
  fi
  _GAIA_WRITE_TARGET_RUN="${words[$index]}"
  while [ "$index" -lt "$2" ]; do
    index=$((index + 1))
    _GAIA_WRITE_TARGET_RUN="$_GAIA_WRITE_TARGET_RUN ${words[$index]}"
  done
}

# A `=` or `>` with a quote right after it: where a quote opens inside a word.
_GAIA_WRITE_TARGET_OPENER="[=>][\"']"

# _gaia_write_target_quote_after <word> <quote>: set _GAIA_WRITE_TARGET_QUOTE_AFTER
# to the quote still open after the word, entered with <quote> open (empty for
# none), by gaia_write_target_join_quoted's rule: inside a quote only that
# quote character closes it; outside, a quote opens only as the word's first
# character or right after `=` or `>`.
_gaia_write_target_quote_after() {
  local rest="$1" quote="$2" prefix at_word_start=1
  while :; do
    if [ -n "$quote" ]; then
      case "$rest" in
        *"$quote"*) rest="${rest#*"$quote"}" ;;
        *) break ;;
      esac
      quote=''
      at_word_start=0
      continue
    fi
    if [ "$at_word_start" -eq 1 ]; then
      at_word_start=0
      case "$rest" in
        \"* | \'*)
          quote="${rest:0:1}"
          rest="${rest:1}"
          continue
          ;;
      esac
    fi
    # shellcheck disable=SC2295 # a bracket expression, matched as a pattern
    prefix="${rest%%$_GAIA_WRITE_TARGET_OPENER*}"
    [ "${#prefix}" -lt "${#rest}" ] || break
    quote="${rest:${#prefix}+1:1}"
    rest="${rest:${#prefix}+2}"
  done
  _GAIA_WRITE_TARGET_QUOTE_AFTER="$quote"
}

# Return 0 when a token ends a statement, so a walk over the words after cp, mv,
# tee, sponge or sed stops there. A separator glued to a word is already split
# off as a ';' by the tokenizer; this covers one that stands alone and a
# trailing comment.
gaia_write_target_ends_statement() {
  case "$1" in
    ';' | '&&' | '||' | '|' | ')' | '&' | '#'*) return 0 ;;
  esac
  return 1
}

# Append one logical line's tokens to the caller's tokens array, then the ';'
# that ends the statement for the walk (none while a quote is still open, so a
# multi-line quoted argument stays one statement). A separator glued to the end of a word
# (target; target&& target| target) ) splits off as a ';', so the path reaches
# the predicate bare and a walk stops where the statement does. A word that is
# only separators stays whole, and >& is a redirect, not a separator.
gaia_write_target_tokenize_line() {
  local line_tokens word bare
  [ "$GAIA_WRITE_TARGET_CARRY" = 1 ] || GAIA_WRITE_TARGET_QUOTE=""
  gaia_safe_read_words "$1" || GAIA_WRITE_TARGET_UNREAD=1
  line_tokens=(${GAIA_SAFE_WORDS[@]+"${GAIA_SAFE_WORDS[@]}"})
  # A line with no quote and no quote carried in joins nothing: skip the walk.
  case "$GAIA_WRITE_TARGET_QUOTE$1" in
    *[\"\']*) gaia_write_target_join_quoted ${line_tokens[@]+"${line_tokens[@]}"} ;;
    *) GAIA_WRITE_TARGET_JOINED=(${line_tokens[@]+"${line_tokens[@]}"}) ;;
  esac
  for word in ${GAIA_WRITE_TARGET_JOINED[@]+"${GAIA_WRITE_TARGET_JOINED[@]}"}; do
    bare="$word"
    case "$word" in
      *[\<\>]\&) ;;
      *)
        while :; do
          case "$bare" in
            *\; | *\& | *\| | *\)) bare="${bare%?}" ;;
            *) break ;;
          esac
        done
        ;;
    esac
    if [ -z "$bare" ] || [ "$bare" = "$word" ]; then
      tokens[${#tokens[@]}]="$word"
    else
      tokens[${#tokens[@]}]="$bare"
      tokens[${#tokens[@]}]=';'
    fi
  done
  [ -n "$GAIA_WRITE_TARGET_QUOTE" ] || tokens[${#tokens[@]}]=';'
}

# Tokenize every line, not just the first: a write vector on line 2+ of a
# multi-line command (heredoc body, &&-joined block, newline-separated
# statements) must still be inspected. A trailing backslash continues the
# statement, so its line joins the next one before the ';' can end a walk short
# of a destination on the continuation. Fills the caller's tokens array.
gaia_write_target_tokenize_command() {
  local line continued=""
  local -a command_lines
  gaia_safe_read_lines "$1" || {
    GAIA_WRITE_TARGET_UNREAD=1
    return 0
  }
  command_lines=(${GAIA_SAFE_LINES[@]+"${GAIA_SAFE_LINES[@]}"})
  for line in ${command_lines[@]+"${command_lines[@]}"}; do
    line="$continued$line"
    continued=""
    case "$line" in
      *\\\\) ;;
      *\\)
        continued="${line%\\} "
        continue
        ;;
    esac
    gaia_write_target_tokenize_line "$line"
  done
  [ -z "$continued" ] || gaia_write_target_tokenize_line "$continued"
}

# Return 0 when a recognised write shape in the command line names a target the
# predicate function accepts (called with the raw token), or when the command
# could not be read; return 1 otherwise.
gaia_bash_command_writes_target() {
  local command_line="$1" predicate="$2"
  local tokens=() token_count i j token next target
  local following_token destination has_i found shape

  [ -n "${GAIA_WRITE_IN_PLACE_PROGRAMS:-}" ] && [ -n "${GAIA_WRITE_OPERAND_PROGRAMS:-}" ] || return 0
  local in_place="^($GAIA_WRITE_IN_PLACE_PROGRAMS)\$" operand="^($GAIA_WRITE_OPERAND_PROGRAMS)\$"
  GAIA_WRITE_TARGET_CARRY=1
  GAIA_WRITE_TARGET_QUOTE=""
  GAIA_WRITE_TARGET_UNREAD=0
  gaia_write_target_tokenize_command "$command_line"
  [ "$GAIA_WRITE_TARGET_UNREAD" -eq 0 ] || return 0
  if [ -n "$GAIA_WRITE_TARGET_QUOTE" ]; then
    GAIA_WRITE_TARGET_CARRY=0
    tokens=()
    gaia_write_target_tokenize_command "$command_line"
    [ "$GAIA_WRITE_TARGET_UNREAD" -eq 0 ] || return 0
  fi
  token_count=${#tokens[@]}

  i=0
  while [ "$i" -lt "$token_count" ]; do
    token="${tokens[$i]}"

    # The token's shape, named apart from the token, so a token that spells a
    # shape's name is read as the word it is.
    shape=other
    case "$token" in
      '>' | '>>') shape=redirect ;;
      '>'*) shape=glued-redirect ;;
      cp | mv) shape=copy ;;
      *)
        if [[ "$token" =~ $operand ]]; then
          shape=operand
        elif [[ "$token" =~ $in_place ]]; then
          shape=in-place
        fi
        ;;
    esac
    case "$shape" in
      redirect)
        next="${tokens[$((i + 1))]:-}"
        "$predicate" "$next" && return 0
        ;;
      glued-redirect)
        # No space after > or >>: operator and target land in one token.
        target="${token#>>}"
        target="${target#>}"
        "$predicate" "$target" && return 0
        ;;
      operand)
        j=$((i + 1))
        while [ "$j" -lt "$token_count" ]; do
          following_token="${tokens[$j]}"
          gaia_write_target_ends_statement "$following_token" && break
          "$predicate" "$following_token" && return 0
          j=$((j + 1))
        done
        ;;
      in-place)
        has_i=0
        found=0
        j=$((i + 1))
        while [ "$j" -lt "$token_count" ]; do
          following_token="${tokens[$j]}"
          gaia_write_target_ends_statement "$following_token" && break
          [[ "$following_token" == "-i" || "$following_token" == -i* ]] && has_i=1
          "$predicate" "$following_token" && found=1
          j=$((j + 1))
        done
        [ "$has_i" -eq 1 ] && [ "$found" -eq 1 ] && return 0
        ;;
      copy)
        destination=""
        j=$((i + 1))
        while [ "$j" -lt "$token_count" ]; do
          following_token="${tokens[$j]}"
          gaia_write_target_ends_statement "$following_token" && break
          case "$following_token" in
            -*) ;;
            # A redirect is no operand; a bare operator also owns the next token.
            [0-9]*[\<\>]* | [\<\>]* | '&>'*)
              case "$following_token" in
                *[\<\>] | *[\<\>]\& | '&>>') j=$((j + 1)) ;;
              esac
              ;;
            *) destination="$following_token" ;;
          esac
          j=$((j + 1))
        done
        "$predicate" "$destination" && return 0
        ;;
    esac

    # Nothing reads a token behind the walk, and on bash 3.2 reading element n
    # of an array walks the n before it, so drop each token once passed: every
    # read then starts near the head, and the walk stays linear.
    unset 'tokens[i]'
    i=$((i + 1))
  done

  return 1
}
