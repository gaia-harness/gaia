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
#     `$((...))`, `$[...]` or `$'...'` expansion, any of which can assign or run in the current shell;
#   - the last-argument parameter, `$_` or `${_}` (checked on the whole text,
#     so a backtick substitution cannot hide it), which carries a word from one
#     statement into the next;
#   - a text longer than 4096 characters: the per-character walk is quadratic,
#     and a scan that outruns the gate's deadline is refused, so the whole scan
#     must finish well inside it on bash 3.2;
#   - a pipe or `|&` followed by a newline (past blanks and a comment), which
#     continues the pipeline across the line break;
#   - a heredoc, a `;;`, a comment, `<` or `{` inside a command substitution,
#     or a quote,
#     substitution or backtick left open.
#
# A statement made only of plain `NAME=value` or `NAME+=value` words splits
# like any other: gaia_autonomy_bash_gate expands its value into the later
# statements that name `$NAME` (or a `${NAME}` followed by a character that is
# not part of a name, first rewritten to `$NAME`) before checking them, once
# for every value the name was bound to, up to _GAIA_AUTONOMY_MAXIMUM_BOUND_VALUES
# and _GAIA_AUTONOMY_MAXIMUM_EXPANSIONS and _GAIA_AUTONOMY_MAXIMUM_CHARACTERS of
# expanded text, past any of which the text is read whole. A reassigned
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

# _GAIA_AUTONOMY_JOINED_PAREN_REGEX: a word holding a `(` joined to the
# character before it, not a `$(`, `<(`, `>(`, `=(` or `name()`: a zsh glob
# group or qualifier, or a bash extglob (`CLAUDE.(md|x)`, `!(x)`), which
# protected_glob (autonomy-protected-glob.sh) widens.
_GAIA_AUTONOMY_JOINED_PAREN_REGEX='[^[:space:];&|<>]*[^[:space:];&|()<>$=`]\(([^)]|$)[^[:space:];&|]*'

# _gaia_autonomy_statement_gate <text> <predicate> <deny>: call <deny> when the
# text writes a word <predicate> accepts, by the reading block-audit-loop-write.sh
# uses: a redirect target, or any word beside a write verb (scan_has_write_verb); on an
# unsound reading, any blank-separated word when the text holds any write
# spelling or the write scan cannot run. On a sound reading,
# _GAIA_AUTONOMY_WRITE_POSITION tells the predicate (is_protected in
# autonomy-gate.sh) that each word it is handed is a redirect target or stands
# beside a write verb, and, when the bare text holds no glob character and no
# joined `(`, _GAIA_AUTONOMY_WORDS_LITERAL tells it that every glob character
# in the words was quoted. A target list safe-read.sh cannot read, or a joined
# `(` word beside a write that holds a quoted span, sets _GAIA_AUTONOMY_UNREAD
# for gaia_autonomy_bash_gate.
_gaia_autonomy_statement_gate() {
  local text="$1" predicate="$2" deny="$3" word target glob_was_off=0 words quoted='' index character head_text body head_count word_index
  local -a targets
  shell_scan "$text"
  if [ "$SCAN_SOUND" -eq 1 ]; then
    _GAIA_AUTONOMY_WORDS_LITERAL=1
    _GAIA_AUTONOMY_WRITE_POSITION=1
    case "$SCAN_BARE" in *[\*\?\[\{]*) _GAIA_AUTONOMY_WORDS_LITERAL=0 ;; esac
    [[ ! "$SCAN_BARE" =~ $_GAIA_AUTONOMY_JOINED_PAREN_REGEX ]] || _GAIA_AUTONOMY_WORDS_LITERAL=0
    if gaia_safe_read_lines "$SCAN_TARGETS"; then
      targets=(${GAIA_SAFE_LINES[@]+"${GAIA_SAFE_LINES[@]}"})
      for target in ${targets[@]+"${targets[@]}"}; do
        [ -n "$target" ] || continue
        ! "$predicate" "$target" || "$deny"
      done
    else
      _GAIA_AUTONOMY_UNREAD=1
    fi
    if scan_has_write_verb; then
      for word in "${SCAN_WORDS[@]+"${SCAN_WORDS[@]}"}"; do
        ! "$predicate" "$word" || "$deny"
      done
      # The scan splits a word at its `(`, so the bare text gives it whole.
      words=$SCAN_BARE
      while [[ "$words" =~ $_GAIA_AUTONOMY_JOINED_PAREN_REGEX ]]; do
        # The predicate runs `=~` matches of its own, which reset BASH_REMATCH.
        word=${BASH_REMATCH[0]}
        words=${words#*"$word"}
        # A quoted span shows here as Q, which hides the letters the group
        # joins (`"CLAUDE".(md|)` reads `Q.(md|)`), so the word cannot be read.
        # A literal Q counts too, which only refuses more.
        case "$word" in *Q*) _GAIA_AUTONOMY_UNREAD=1 ;; esac
        ! "$predicate" "$word" || "$deny"
      done
    fi
    _GAIA_AUTONOMY_WORDS_LITERAL=0
    _GAIA_AUTONOMY_WRITE_POSITION=0
  elif has_write_spelling "$text"; then
    # Split with pathname expansion off: a bare `*` in the text (a heredoc's
    # `export * from`) would otherwise expand to the hook's working directory,
    # whose CLAUDE.md then reads as a protected target the command never names.
    # The words after the first line holding `<<` are read as a heredoc body, prose
    # (`x = 2 * 3`, a `* ` bullet) far more often than a file list.
    head_text=$text
    case "$text" in
      *'<<'*$'\n'*)
        body=${text#*'<<'}
        body=${body#*$'\n'}
        head_text=${text%"$body"}
        ;;
    esac
    case $- in *f*) glob_was_off=1 ;; esac
    set -f
    # shellcheck disable=SC2206 # split into blank-separated words on purpose
    words=($head_text)
    head_count=${#words[@]}
    # shellcheck disable=SC2206 # split into blank-separated words on purpose
    [ "$head_text" = "$text" ] || words=(${words[@]+"${words[@]}"} $body)
    [ "$glob_was_off" -eq 1 ] || set +f
    # A lone `*` inside quotes or a heredoc body is prose (`"export * from"`),
    # so it is read only outside them. The quotes are followed across words: a
    # backslash escapes the next character outside single quotes.
    for ((word_index = 0; word_index < ${#words[@]}; word_index++)); do
      word=${words[word_index]}
      if [ -z "$quoted" ] && [ "$word_index" -lt "$head_count" ]; then
        ! "$predicate" "$word" || "$deny"
      elif [ "$word" != '*' ]; then
        ! "$predicate" "$word" || "$deny"
      fi
      case "$word" in
        *[\'\"\\]*)
          index=0
          while [ "$index" -lt "${#word}" ]; do
            character=${word:index:1}
            if [ "$quoted" = "'" ]; then
              [ "$character" != "'" ] || quoted=''
            elif [ "$character" = "\\" ]; then
              index=$((index + 1))
            elif [ "$quoted" = '"' ]; then
              [ "$character" != '"' ] || quoted=''
            elif [ "$character" = "'" ] || [ "$character" = '"' ]; then
              quoted=$character
            fi
            index=$((index + 1))
          done
          ;;
      esac
    done
  fi
}

# gaia_autonomy_bash_gate <command> <predicate> <deny> <deny-unverified>: the
# autonomy gate's Bash arm; <deny-unverified> is for a command it stops reading
# at a cap, or with a part it could not read (_GAIA_AUTONOMY_UNREAD), and in
# which no reading finds a protected path, so it runs last. Needs
# audit-loop-write-scan.sh, bash-write-target.sh and autonomy-assignments.sh
# loaded. Each statement is gated on its own, after a variable an earlier
# plain-assignment statement set is expanded into it; a text
# gaia_autonomy_statements cannot split, or past an expansion cap, is gated
# whole, its assignment values and the words
# naming them included (_gaia_autonomy_assigned_values_gate), so the whole
# reading refuses more, never less: the suite runs every Bash deny case through
# it. A heredoc body the walker (verb-arming-walk.sh) proves is data is read
# masked, and an absent walker leaves the text whole.
gaia_autonomy_bash_gate() {
  local text="$1" predicate="$2" deny="$3" deny_unverified="$4" statement expansion expanded='' whole=0 unverified=0
  _GAIA_AUTONOMY_UNREAD=0
  _GAIA_AUTONOMY_BOUND_NAMES=()
  _GAIA_AUTONOMY_BOUND_VALUES=()
  case "$text" in
    *'<<'*)
      # shellcheck source=/dev/null
      type gaia_verb_arm_view >/dev/null 2>&1 || . "${BASH_SOURCE[0]%/*}/verb-arming-walk.sh" 2>/dev/null || true
      ! type gaia_verb_arm_view >/dev/null 2>&1 || ! gaia_verb_arm_view "$text" || text="$GAIA_VERB_ARM_VIEW"
      ;;
  esac
  _gaia_autonomy_unbrace "$text"
  if gaia_autonomy_statements "$AUTONOMY_UNBRACED"; then
    for statement in "${AUTONOMY_STATEMENTS[@]+"${AUTONOMY_STATEMENTS[@]}"}"; do
      if ! _gaia_autonomy_expansions "$statement"; then
        whole=1
        break
      fi
      for expansion in "${_GAIA_AUTONOMY_EXPANSIONS[@]+"${_GAIA_AUTONOMY_EXPANSIONS[@]}"}"; do
        _gaia_autonomy_statement_gate "$expansion" "$predicate" "$deny"
        expanded="$expanded$expansion"$'\n'
      done
      if [ "${#expanded}" -gt "$_GAIA_AUTONOMY_MAXIMUM_CHARACTERS" ]; then
        whole=1
        break
      fi
      if ! _gaia_autonomy_bind "$statement"; then
        whole=1
        break
      fi
    done
  else
    whole=1
  fi
  if [ "$whole" -eq 1 ]; then
    _gaia_autonomy_statement_gate "$text" "$predicate" "$deny"
    _gaia_autonomy_assigned_values_gate "$text" "$predicate" "$deny" || unverified=1
  fi
  ! gaia_bash_command_writes_target "$text" "$predicate" || "$deny"
  [ -z "$expanded" ] || ! gaia_bash_command_writes_target "$expanded" "$predicate" || "$deny"
  [ "$unverified" -eq 0 ] || "$deny_unverified"
  [ "$_GAIA_AUTONOMY_UNREAD" -eq 0 ] || "$deny_unverified"
}
