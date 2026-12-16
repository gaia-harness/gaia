#!/usr/bin/env bash
# Shell-variable bindings for the read-side secret guard: which words a
# variable the command sets can hold, so a read through it is judged as a read
# of each word. Sourced by .claude/hooks/block-sensitive-read.sh beside
# lib/reader-operands.sh, whose _gaia_ro_emit calls _gaia_ro_emit_bound here
# and whose _gaia_ro_strip_quotes_to_reply this file calls. Does no work at
# source time.

# Shell variables the command binds to known words, so a read through a bare
# `$NAME` or `${NAME}` reference is judged the same as a read of each word; an
# operator form such as `${NAME%x}` is judged on its text alone. Two spellings bind: a
# `for NAME in WORD...` word list, and a `NAME=WORD` assignment. A variable set
# any other way (exported earlier, or by a command substitution) binds
# nothing, and a read through it is judged on its text alone. Parallel arrays,
# since bash 3.2 has no associative one; a name bound twice keeps both entries.
# Each binding's words are split and stripped of their enclosing quotes once,
# when bound, so a quoted empty word is stored as an empty element. Every
# binding's words share one array, and a binding owns the slice from its start
# index up to, not including, its end index.
_gaia_ro_bound_names=()
_gaia_ro_bound_starts=()
_gaia_ro_bound_ends=()
_gaia_ro_bound_words=()
_gaia_ro_bound_candidate_count=0

# Each read through a bound variable is judged once per bound word, at several
# forks a judgement, so a long literal list read a few times outlasts the
# hook's timeout, and a timed-out PreToolUse hook does not block. Past this
# many judgements in one command (200 words read three times takes about five
# seconds) the reader prints GAIA_READER_UNJUDGED in place of the words, which
# the hook denies.
GAIA_READER_MAX_BOUND_CANDIDATES=600
GAIA_READER_UNJUDGED='<bound words past the judging limit>'

# gaia_reader_bind_variables <command-text>: record the bindings above. It reads
# the whole command before the caller splits it, because a loop's word list and
# the body that reads its variable land in different segments.
gaia_reader_bind_variables() {
  local rest newline=$'\n'
  local separator='(^|[[:space:];&|(])'
  local name_pattern='([A-Za-z_][A-Za-z0-9_]*)'
  local loop_pattern="${separator}for[[:space:]]+${name_pattern}[[:space:]]+in([^;&|()${newline}]*)"
  local assignment_pattern="${separator}${name_pattern}=([^[:space:];&|()]+)"
  local pattern references reference_rest name word
  local words=()

  _gaia_ro_bound_names=()
  _gaia_ro_bound_starts=()
  _gaia_ro_bound_ends=()
  _gaia_ro_bound_words=()
  _gaia_ro_bound_candidate_count=0
  # A command with no `$` reads through no variable.
  case "$1" in
    *'$'*) ;;
    *) return 0 ;;
  esac
  for pattern in "$loop_pattern" "$assignment_pattern"; do
    rest="$1"
    while [[ "$rest" =~ $pattern ]]; do
      name=${BASH_REMATCH[2]}
      rest=${rest#*"${BASH_REMATCH[0]}"}
      # read -a rather than an unquoted split, which would pathname-expand a
      # glob word against the working directory. A process substitution, not a
      # here-string: bash 3.2 fails a here-string it cannot write a temp file
      # for, and under errexit that exits the hook non-zero, which lets the
      # call through.
      read -r -a words < <(printf '%s\n' "${BASH_REMATCH[3]}")
      _gaia_ro_bound_names+=("$name")
      _gaia_ro_bound_starts+=("${#_gaia_ro_bound_words[@]}")
      for word in ${words[@]+"${words[@]}"}; do
        _gaia_ro_strip_quotes_to_reply "$word"
        _gaia_ro_bound_words+=("$REPLY")
      done
      _gaia_ro_bound_ends+=("${#_gaia_ro_bound_words[@]}")
      # Every reference to the name counts once per word of this binding,
      # read or not, so the count bounds the judgements from above.
      references=0
      reference_rest="$1"
      while [[ "$reference_rest" =~ \$(\{${name}\}|${name}([^A-Za-z0-9_]|$)) ]]; do
        references=$((references + 1))
        reference_rest=${reference_rest#*"${BASH_REMATCH[0]}"}
      done
      _gaia_ro_bound_candidate_count=$((_gaia_ro_bound_candidate_count + references * ${#words[@]}))
    done
  done
}

# Print the operand once per word of each bound variable it references, the
# reference replaced by the word.
_gaia_ro_emit_bound() {
  local operand="$1" index=0 word_index name word candidate

  while [ "$index" -lt "${#_gaia_ro_bound_names[@]}" ]; do
    name=${_gaia_ro_bound_names[$index]}
    if [[ "$operand" =~ \$(\{${name}\}|${name}([^A-Za-z0-9_]|$)) ]]; then
      if [ "$_gaia_ro_bound_candidate_count" -gt "$GAIA_READER_MAX_BOUND_CANDIDATES" ]; then
        printf '%s\n' "$GAIA_READER_UNJUDGED"
        return 0
      fi
      word_index=${_gaia_ro_bound_starts[$index]}
      while [ "$word_index" -lt "${_gaia_ro_bound_ends[$index]}" ]; do
        word=${_gaia_ro_bound_words[$word_index]}
        candidate=${operand//"\${${name}}"/$word}
        candidate=${candidate//"\$${name}"/$word}
        [ -z "$candidate" ] || printf '%s\n' "$candidate"
        word_index=$((word_index + 1))
      done
    fi
    index=$((index + 1))
  done
}
