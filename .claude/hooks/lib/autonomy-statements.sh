#!/usr/bin/env bash
# shellcheck shell=bash
#
# autonomy-gate.sh's Bash arm (gaia_autonomy_bash_gate, at the end) and the
# statement reading it uses to tie a write signal to the words it can act on.
# Sourced by that hook; defines functions and does no work at source time.
#
#   gaia_autonomy_statements <text>
#
# Fills the array AUTONOMY_STATEMENTS with the text's statements, split at the
# top-level `;`, `&&`, `||`, `&` and newline, and returns 0. A pipeline stays
# one statement: `ls <path> | xargs rm` hands the path to the writer. Returns 1,
# leaving the caller to read the text whole, whenever a word one statement
# names could reach another statement's writer through the shell itself:
#
#   - a statement or pipeline stage that binds or rebinds something a later
#     statement reads: an array assignment, an assignment followed by a
#     command word or a pipe, a loop, a conditional or case, a
#     function, a builtin that sets a variable, the working directory, an
#     alias or option, or `printf`/`print` with `-v` (BINDING_WORDS below);
#   - a first word that is quoted, escaped, expanded, or follows a redirect,
#     since the walk cannot then say which command runs;
#   - a group or subshell (`(`, `{`), a process substitution, a `${...}`,
#     `$((...))`, `$[...]` or `$'...'` expansion, any of which can assign or
#     run in the current shell;
#   - the last-argument parameter, `$_` or `${_}` (checked on the whole text,
#     so a backtick substitution cannot hide it), which carries a word from one
#     statement into the next;
#   - a text longer than 4096 characters: the per-character walk is quadratic,
#     and a gate that outruns the 10 s hook timeout lets the call through
#     unchecked, so the whole gate must finish well inside it on bash 3.2;
#   - a pipe or `|&` followed by a newline (past blanks and a comment), which
#     continues the pipeline across the line break;
#   - a heredoc, a `;;`, a comment, `<` or `{` inside a command substitution,
#     or a quote,
#     substitution or backtick left open.
#
# A statement made only of plain `NAME=value` or `NAME+=value` words splits
# like any other: gaia_autonomy_bash_gate expands its value into the later
# statements that name `$NAME` or `${NAME}` before checking them. A reassigned
# exported name (HOME, TMPDIR) also reaches a later program through its
# environment, which no reading of the text sees, the same as the whole-text
# read.
#
# Across the statements this returns, a protected word reaches a writer only
# through a file one statement writes and another reads, which two separate
# tool calls already allow.
#
# Why not split_command_segments (git-command-segments.sh): it refuses `>`,
# `$(`, globs and comments, which are the ordinary shapes this split exists
# to read.
#
# Bash 3.2 compatible.

# Each first word that makes the text unsplittable, space-delimited.
_GAIA_AUTONOMY_BINDING_WORDS=' for select case while until if then else elif fi do done esac in function time coproc ! [[ ]] read mapfile readarray getopts declare typeset local export readonly integer float vared zparseopts set unset let eval source . exec cd pushd popd alias unalias hash enable builtin command noglob nocorrect shopt setopt unsetopt trap emulate autoload repeat zstyle strftime zformat compgen '
_GAIA_AUTONOMY_MAXIMUM_CHARACTERS=4096
# shellcheck disable=SC2016 # a regex matching the literal `$_` or `${_}`, not an expansion
_GAIA_AUTONOMY_LAST_ARGUMENT_REGEX='\$\{?_([^A-Za-z0-9_]|$)'
_GAIA_AUTONOMY_ASSIGNMENT_REGEX='^[A-Za-z_][A-Za-z0-9_]*(\[|\+?=)'
_GAIA_AUTONOMY_PLAIN_ASSIGNMENT_REGEX='^[A-Za-z_][A-Za-z0-9_]*\+?='
_GAIA_AUTONOMY_VALUE_OPTION_REGEX='(^|[[:space:]])-[[:alnum:]]*v'

# _gaia_autonomy_first_word_binds <word>: rc 0 when the word is a binding word,
# an assignment, or empty.
_gaia_autonomy_first_word_binds() {
  [ -n "$1" ] || return 0
  [[ "$1" =~ $_GAIA_AUTONOMY_ASSIGNMENT_REGEX ]] && return 0
  case "$_GAIA_AUTONOMY_BINDING_WORDS" in *" $1 "*) return 0 ;; esac
  return 1
}

gaia_autonomy_statements() {
  local text="$1" length=${#1} index=0 character next stack='' top statement=''
  local at_start=1 in_word=0 collecting=0 first_word='' value_option_command=0 assignment_prefix=0 lookahead
  AUTONOMY_STATEMENTS=()
  [ "$length" -le "$_GAIA_AUTONOMY_MAXIMUM_CHARACTERS" ] || return 1
  ! [[ "$text" =~ $_GAIA_AUTONOMY_LAST_ARGUMENT_REGEX ]] || return 1
  while :; do
    character="${text:index:1}"
    next="${text:index+1:1}"
    if [ -n "$stack" ]; then
      [ "$index" -lt "$length" ] || return 1
      top="${stack:${#stack}-1:1}"
      case "$top" in
        "'")
          [ "$character" != "'" ] || stack="${stack%?}"
          ;;
        '`')
          case "$character" in
            \\) statement="$statement$character"; index=$((index + 1)); character="$next" ;;
            '`') stack="${stack%?}" ;;
          esac
          ;;
        '"' | '(')
          case "$character" in
            \\) statement="$statement$character"; index=$((index + 1)); character="$next" ;;
            '`') stack="$stack\`" ;;
            '$')
              case "$next" in
                '(')
                  [ "${text:index+2:1}" != '(' ] || return 1
                  stack="$stack("; statement="$statement$character"; index=$((index + 1)); character="$next"
                  ;;
                '{' | '[' | "'") return 1 ;;
              esac
              ;;
            '"')
              if [ "$top" = '"' ]; then stack="${stack%?}"; else stack="$stack\""; fi
              ;;
            *)
              if [ "$top" = '(' ]; then
                case "$character" in
                  "'") stack="$stack'" ;;
                  '(') stack="$stack(" ;;
                  ')') stack="${stack%?}" ;;
                  '#' | '<' | '{') return 1 ;;
                esac
              fi
              ;;
          esac
          ;;
      esac
      statement="$statement$character"
      index=$((index + 1))
      continue
    fi

    # Top level. A word ends at a blank or a separator; the first word of each
    # pipeline stage is checked once it ends.
    case "$character" in
      '' | ' ' | $'\t' | $'\n' | ';' | '&' | '|')
        if [ "$collecting" -eq 1 ]; then
          collecting=0
          if [[ "$first_word" =~ $_GAIA_AUTONOMY_PLAIN_ASSIGNMENT_REGEX ]]; then
            # The next word is read as the stage's first word again: another
            # assignment continues the statement, a command declines below.
            assignment_prefix=1
            at_start=1
          else
            [ "$assignment_prefix" -eq 0 ] || return 1
            ! _gaia_autonomy_first_word_binds "$first_word" || return 1
          fi
          case "$first_word" in printf | print) value_option_command=1 ;; esac
        fi
        in_word=0
        ;;
    esac
    case "$character" in
      '' | $'\n' | ';' | '&' | '|')
        case "$character" in
          ';') [ "$next" != ';' ] || return 1 ;;
          '&')
            # `>&`, `<&` and `&>` are redirects, not separators.
            if [ "${text:index-1:1}" = '>' ] || [ "${text:index-1:1}" = '<' ] || [ "$next" = '>' ]; then
              statement="$statement$character"; index=$((index + 1)); in_word=1; continue
            fi
            ;;
          '|')
            if [ "$next" != '|' ]; then
              [ "$assignment_prefix" -eq 0 ] || return 1
              # A pipe joins stages into one statement; `|&` pipes stderr too.
              [ "$next" != '&' ] || { statement="$statement$character"; index=$((index + 1)); character="$next"; }
              # A newline after the pipe (past blanks and one comment)
              # continues the pipeline, so the walk cannot split there:
              # return 1.
              lookahead=$((index + 1))
              while [ "$lookahead" -lt "$length" ] && [[ "${text:lookahead:1}" == [[:blank:]] ]]; do lookahead=$((lookahead + 1)); done
              if [ "${text:lookahead:1}" = '#' ]; then
                while [ "$lookahead" -lt "$length" ] && [ "${text:lookahead:1}" != $'\n' ]; do lookahead=$((lookahead + 1)); done
              fi
              [ "${text:lookahead:1}" != $'\n' ] || return 1
              statement="$statement$character"; index=$((index + 1)); at_start=1; continue
            fi
            ;;
        esac
        if [ "$value_option_command" -eq 1 ] && [[ "$statement" =~ $_GAIA_AUTONOMY_VALUE_OPTION_REGEX ]]; then
          return 1
        fi
        value_option_command=0
        assignment_prefix=0
        statement="${statement#"${statement%%[![:space:]]*}"}"
        statement="${statement%"${statement##*[![:space:]]}"}"
        [ -z "$statement" ] || AUTONOMY_STATEMENTS[${#AUTONOMY_STATEMENTS[@]}]="$statement"
        statement=''
        at_start=1
        [ "$index" -lt "$length" ] || return 0
        case "$character$next" in '&&' | '||') index=$((index + 1)) ;; esac
        index=$((index + 1))
        continue
        ;;
      ' ' | $'\t') ;;
      "'" | '"' | '`' | \\ | '$' | '<' | '>')
        [ "$collecting" -eq 0 ] && [ "$at_start" -eq 0 ] || return 1
        case "$character" in
          "'" | '"' | '`') stack="$stack$character" ;;
          \\) statement="$statement$character"; index=$((index + 1)); character="$next" ;;
          '$')
            case "$next" in
              '(')
                [ "${text:index+2:1}" != '(' ] || return 1
                stack="$stack("; statement="$statement$character"; index=$((index + 1)); character="$next"
                ;;
              '{' | '[' | "'" | '"') return 1 ;;
            esac
            ;;
          '<')
            case "$next" in
              '<')
                [ "${text:index+2:1}" = '<' ] || return 1
                statement="$statement<<"; index=$((index + 2))
                ;;
              '(') return 1 ;;
            esac
            ;;
          '>') [ "$next" != '(' ] || return 1 ;;
        esac
        in_word=1
        ;;
      '(' | ')') return 1 ;;
      '{' | '}') return 1 ;;
      '#')
        if [ "$in_word" -eq 0 ]; then
          # A comment runs to the end of the line; the newline is read next.
          while [ "$((index + 1))" -lt "$length" ] && [ "${text:index+1:1}" != $'\n' ]; do
            index=$((index + 1))
          done
          index=$((index + 1))
          continue
        fi
        [ "$collecting" -eq 0 ] || first_word="$first_word$character"
        ;;
      *)
        if [ "$at_start" -eq 1 ]; then
          at_start=0
          collecting=1
          first_word=''
        fi
        [ "$collecting" -eq 0 ] || first_word="$first_word$character"
        in_word=1
        ;;
    esac
    statement="$statement$character"
    index=$((index + 1))
  done
}

# _gaia_autonomy_statement_gate <text> <predicate> <deny>: call <deny> when the
# text writes a word <predicate> accepts, by the reading block-audit-loop-write.sh
# uses: a redirect target, or any word beside a write verb outside quotes; on an
# unsound reading, any blank-separated word beside any write spelling.
_gaia_autonomy_statement_gate() {
  local text="$1" predicate="$2" deny="$3" word target
  shell_scan "$text"
  if [ "$SCAN_SOUND" -eq 1 ]; then
    while IFS= read -r target; do
      [ -n "$target" ] || continue
      ! "$predicate" "$target" || "$deny"
    done <<<"$SCAN_TARGETS"
    if has_write_verb "$SCAN_BARE"; then
      for word in "${SCAN_WORDS[@]+"${SCAN_WORDS[@]}"}"; do
        ! "$predicate" "$word" || "$deny"
      done
    fi
  elif has_write_spelling "$text"; then
    # shellcheck disable=SC2086 # split into blank-separated words on purpose
    for word in $text; do
      ! "$predicate" "$word" || "$deny"
    done
  fi
}

# _gaia_autonomy_plain_assignments <statement>: rc 0 when every blank-separated
# word is a plain `NAME=value` or `NAME+=value`; on rc 0 fills
# _GAIA_AUTONOMY_ASSIGNED_NAMES, _GAIA_AUTONOMY_ASSIGNED_VALUES and
# _GAIA_AUTONOMY_ASSIGNED_APPENDS (1 for `+=`), one entry per word.
_gaia_autonomy_plain_assignments() {
  local -a words
  local word name
  _GAIA_AUTONOMY_ASSIGNED_NAMES=()
  _GAIA_AUTONOMY_ASSIGNED_VALUES=()
  _GAIA_AUTONOMY_ASSIGNED_APPENDS=()
  # shellcheck disable=SC2162 # words carry no backslash the split would eat
  read -ra words <<<"$1"
  [ "${#words[@]}" -gt 0 ] || return 1
  for word in ${words[@]+"${words[@]}"}; do
    [[ "$word" =~ $_GAIA_AUTONOMY_PLAIN_ASSIGNMENT_REGEX ]] || return 1
    name="${word%%=*}"
    if [ "${name%+}" != "$name" ]; then
      _GAIA_AUTONOMY_ASSIGNED_APPENDS[${#_GAIA_AUTONOMY_ASSIGNED_APPENDS[@]}]=1
      name="${name%+}"
    else
      _GAIA_AUTONOMY_ASSIGNED_APPENDS[${#_GAIA_AUTONOMY_ASSIGNED_APPENDS[@]}]=0
    fi
    _GAIA_AUTONOMY_ASSIGNED_NAMES[${#_GAIA_AUTONOMY_ASSIGNED_NAMES[@]}]="$name"
    _GAIA_AUTONOMY_ASSIGNED_VALUES[${#_GAIA_AUTONOMY_ASSIGNED_VALUES[@]}]="${word#*=}"
  done
}

# _gaia_autonomy_expand <statement>: sets AUTONOMY_EXPANDED to the statement
# with `$NAME` (not before another name character) and `${NAME}` replaced by
# the value the walk has bound to NAME. Parallel arrays, for bash 3.2.
_gaia_autonomy_expand() {
  local text="$1" index name value
  for ((index = 0; index < ${#_GAIA_AUTONOMY_BOUND_NAMES[@]}; index++)); do
    name="${_GAIA_AUTONOMY_BOUND_NAMES[index]}"
    value="${_GAIA_AUTONOMY_BOUND_VALUES[index]}"
    while [[ "$text" =~ ^(.*)\$\{$name\}(.*)$ ]]; do
      text="${BASH_REMATCH[1]}$value${BASH_REMATCH[2]}"
    done
    while [[ "$text" =~ ^(.*)\$$name(([^A-Za-z0-9_].*)?)$ ]]; do
      text="${BASH_REMATCH[1]}$value${BASH_REMATCH[2]}"
    done
  done
  AUTONOMY_EXPANDED="$text"
}

# _gaia_autonomy_bind <statement>: when the statement is only plain
# assignments, record each in the bound arrays (`+=` appends to the bound
# value, or to nothing when the name is unbound).
_gaia_autonomy_bind() {
  local index bound found value
  _gaia_autonomy_plain_assignments "$1" || return 0
  for ((index = 0; index < ${#_GAIA_AUTONOMY_ASSIGNED_NAMES[@]}; index++)); do
    value="${_GAIA_AUTONOMY_ASSIGNED_VALUES[index]}"
    found=-1
    for ((bound = 0; bound < ${#_GAIA_AUTONOMY_BOUND_NAMES[@]}; bound++)); do
      [ "${_GAIA_AUTONOMY_BOUND_NAMES[bound]}" != "${_GAIA_AUTONOMY_ASSIGNED_NAMES[index]}" ] || found=$bound
    done
    if [ "$found" -lt 0 ]; then
      _GAIA_AUTONOMY_BOUND_NAMES[${#_GAIA_AUTONOMY_BOUND_NAMES[@]}]="${_GAIA_AUTONOMY_ASSIGNED_NAMES[index]}"
      _GAIA_AUTONOMY_BOUND_VALUES[${#_GAIA_AUTONOMY_BOUND_VALUES[@]}]="$value"
    elif [ "${_GAIA_AUTONOMY_ASSIGNED_APPENDS[index]}" = 1 ]; then
      _GAIA_AUTONOMY_BOUND_VALUES[found]="${_GAIA_AUTONOMY_BOUND_VALUES[found]}$value"
    else
      _GAIA_AUTONOMY_BOUND_VALUES[found]="$value"
    fi
  done
}

# gaia_autonomy_bash_gate <command> <predicate> <deny>: the autonomy gate's Bash
# arm. Needs audit-loop-write-scan.sh and bash-write-target.sh loaded. Each
# statement is gated on its own, after a variable an earlier plain-assignment
# statement set is expanded into it; a text gaia_autonomy_statements cannot split
# is gated whole. A heredoc body the walker (verb-arming-walk.sh) proves is
# data is read masked, and an absent walker leaves the text
# whole, which refuses more, never less.
gaia_autonomy_bash_gate() {
  local text="$1" predicate="$2" deny="$3" statement expanded=''
  _GAIA_AUTONOMY_BOUND_NAMES=()
  _GAIA_AUTONOMY_BOUND_VALUES=()
  case "$text" in
    *'<<'*)
      # shellcheck source=/dev/null
      type gaia_verb_arm_view >/dev/null 2>&1 || . "${BASH_SOURCE[0]%/*}/verb-arming-walk.sh" 2>/dev/null || true
      ! type gaia_verb_arm_view >/dev/null 2>&1 || ! gaia_verb_arm_view "$text" || text="$GAIA_VERB_ARM_VIEW"
      ;;
  esac
  if gaia_autonomy_statements "$text"; then
    for statement in "${AUTONOMY_STATEMENTS[@]+"${AUTONOMY_STATEMENTS[@]}"}"; do
      _gaia_autonomy_expand "$statement"
      _gaia_autonomy_statement_gate "$AUTONOMY_EXPANDED" "$predicate" "$deny"
      expanded="$expanded$AUTONOMY_EXPANDED"$'\n'
      _gaia_autonomy_bind "$statement"
    done
  else
    _gaia_autonomy_statement_gate "$text" "$predicate" "$deny"
  fi
  ! gaia_bash_command_writes_target "$text" "$predicate" || "$deny"
  [ -z "$expanded" ] || ! gaia_bash_command_writes_target "$expanded" "$predicate" || "$deny"
}
