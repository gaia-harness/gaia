#!/usr/bin/env bash
# shellcheck shell=bash
#
# The autonomy gate's clearance: an early allow, ahead of the Bash arm
# (gaia_autonomy_bash_gate, autonomy-statements.sh), for a command no deny
# path of that arm can fire on once its inert cat heredoc bodies are dropped
# (C1). The arm reads a command statement by statement, binding and expanding
# every plain assignment, which on bash 3.2 costs seconds on a long text that
# writes nothing. Sourced by autonomy-gate.sh after the arm's libraries, whose
# detectors it calls; defines functions and does no work at source time.
#
#   gaia_autonomy_cleared <command>
#
# rc 0 only when _gaia_autonomy_clearance, run in a subshell, prints exactly
# CLEAR, which it does as its last act. A detector that reports a write, a
# read the primitive (safe-read.sh) reports unread, an unset variable, a
# missing function or a crash leaves no token, and the caller runs the full
# arm: a case this file misses costs a refusal, never an allow.
#
# CLEARANCE. Both of these hold, on the command text as the arm receives it,
# inert cat heredocs dropped (C1):
#
#   C1, no write in the text. has_write_spelling finds nothing; every
#       shell_scan redirect target and every gaia_bash_command_writes_target
#       operand is the literal /dev/null; and has_write_verb finds nothing in
#       shell_scan's bare text. This holds for the raw text and, when
#       gaia_autonomy_statements splits it, for its statements joined by
#       newlines, with no gaia_bash_command_writes_target operand in any one
#       statement either. The arm's heredoc view (gaia_verb_arm_view) is not
#       built: a text it could mask is not cleared, so every cleared text is the
#       one the arm reads, with one exception. Every check here runs on the
#       text with each inert cat heredoc dropped (_gaia_autonomy_clearance_mask
#       states when one is inert): such a body only prints, cannot expand, and
#       sits in no quote, substitution, compound command or pipe that could run
#       it, in a text with no command that rebinds `cat`, under a PATH of
#       absolute entries only, so dropping it hides
#       no write. The arm walks such a body with a view
#       whose cost grows steeply with its length, past the gate's deadline on a
#       few hundred lines, and its detectors read body lines such as `> text`
#       as redirects; so here the clearance can allow a command the arm would
#       refuse.
#   C2, no write assembled by an expansion. For every name the text assigns
#       (NAME= or NAME+=, anywhere), each `$NAME` and `${NAME}` has a blank, a
#       separator, a quote or the text's edge on each side. Every value the
#       arm's binder could give the name (each assignment's value, also cut at
#       each `;`, `&` or `|`, and each `+=` value appended to every earlier one,
#       up to _GAIA_AUTONOMY_MAXIMUM_BOUND_VALUES) is non-empty, starts with no
#       `-`, ends with no `=`, holds no quote or backslash, names no assigned
#       name, has a last path segment outside write-programs.sh's sets, and
#       passes C1 on its own.
#
# WHY THIS IS NEVER WEAKER THAN THE ARM, inert cat heredocs apart (C1). The
# arm denies only through a write a detector finds: in the text, in a
# statement after the binder expands it, or in an assigned value its
# whole-text reading checks, which runs only when
# has_write_spelling finds a write in the text. C1 runs every one of those
# detectors, on each form of the text the arm hands them, with a predicate that
# accepts any operand but /dev/null, which names no guarded spelling and so is
# never a path the arm's predicate accepts. The forms matter: a quote in a
# comment can swallow a later write in the raw text, and a verb glued to a
# separator (`rm;`) matches only once the statements are split. A quote in a
# heredoc body can too, which the arm sees through only by masking the body.
# It masks one only under a `cat` redirect to a file or a `tee` file operand:
# has_write_verb finds the `tee`, and _gaia_autonomy_clearance_unmasked refuses
# the redirect. No detector pattern holds a quote, and the value holds
# none, so a match the expansion could add either lies inside the value, which
# C1 on the value rules out, or crosses a blank or separator beside it, where
# it needs the value to be a write program, an in-place or inline-code flag,
# or an empty word closing the gap between the two, all refused. A value
# ending in `=` would open a quote that follows it for
# gaia_write_target_join_quoted, regrouping the words after it; a `$` in the
# value could carry another assigned name in. So the expanded statements hold
# no write a detector finds either.
#
# Bash 3.2 compatible.

# The characters that may stand beside an expansion C2 allows, quotes apart.
_GAIA_AUTONOMY_CLEARANCE_BOUNDARY=$' \t\n;&|()`<'

# _gaia_autonomy_clearance_operand <word>: rc 0 for every operand but the
# literal /dev/null, the one operand C1 lets stand, and only while it names no
# guarded spelling.
_gaia_autonomy_clearance_operand() {
  [ "$(gaia_write_target_strip_quotes "${1-}")" = /dev/null ] || return 0
  gaia_autonomy_names_guarded_spelling /dev/null
}

# _gaia_autonomy_clearance_finds_none <detector> [argument...]: rc 0 only when
# the detector returns exactly 1, its "no write". Any other status (a write, a
# detector that is not defined, a crash) is not a clearance.
_gaia_autonomy_clearance_finds_none() {
  local status=0
  "$@" || status=$?
  [ "$status" -eq 1 ]
}

# _gaia_autonomy_clearance_reads_only <text>: rc 0 when C1 holds for the text.
_gaia_autonomy_clearance_reads_only() {
  local target
  _gaia_autonomy_clearance_finds_none has_write_spelling "$1" || return 1
  _gaia_autonomy_clearance_finds_none gaia_bash_command_writes_target "$1" _gaia_autonomy_clearance_operand || return 1
  shell_scan "$1" || return 1
  gaia_safe_read_lines "$SCAN_TARGETS" || return 1
  for target in ${GAIA_SAFE_LINES[@]+"${GAIA_SAFE_LINES[@]}"}; do
    [ -z "$target" ] || _gaia_autonomy_clearance_finds_none _gaia_autonomy_clearance_operand "$target" || return 1
  done
  _gaia_autonomy_clearance_finds_none has_write_verb "$SCAN_BARE"
}

# _gaia_autonomy_clearance_unmasked <text>: rc 0 when the arm's heredoc view
# cannot mask a `cat` body in the text: no line that could open one holds a
# redirect the walker (verb-arming-walk.sh, sourced for its pattern alone, no
# walk) would take for a file. A pattern that did not load is not a clearance;
# it is unset first, so an inherited value cannot stand in for the walker's.
#
# The walker reads one opener line: it starts at a newline with `cat`, `tee`, or
# the mkdir, rm or touch that heads their `&&` chain, and runs past a newline
# only through a quote or a trailing backslash. So a line starting that way is
# tested alone, with its `<<`; once it holds a quote (a quoted delimiter apart),
# a backtick or a trailing backslash, it and every later line are tested as one
# string, since the pattern's blank class also matches a newline.
_gaia_autonomy_clearance_unmasked() {
  local line stripped shorter spanning=0 tail=''
  local opener='^[[:blank:]]*((cat|tee)[[:blank:]]|(mkdir|rm|touch)([[:blank:]&\\]|$))'
  local delimiter='<<-?[[:blank:]]*('\''[A-Za-z0-9_.-]+'\''|"[A-Za-z0-9_.-]+"|\\[A-Za-z0-9_.-]+)'
  case "$1" in *'<<'*) ;; *) return 0 ;; esac
  unset _GAIA_VA_REDIRECT_REGEX
  # shellcheck source=/dev/null
  . "${BASH_SOURCE[0]%/*}/verb-arming-walk.sh" 2>/dev/null || return 1
  [ -n "${_GAIA_VA_REDIRECT_REGEX:-}" ] || return 1
  gaia_safe_read_lines "$1" || return 1
  for line in ${GAIA_SAFE_LINES[@]+"${GAIA_SAFE_LINES[@]}"}; do
    if [ "$spanning" -eq 0 ]; then
      [[ "$line" =~ $opener ]] || continue
      stripped="$line"
      # A removal that changes nothing would loop until the gate's deadline; the
      # delimiter it leaves in place only widens what is tested.
      while [[ "$stripped" =~ $delimiter ]]; do
        shorter="${stripped/"${BASH_REMATCH[0]}"/}"
        [ "$shorter" != "$stripped" ] || break
        stripped="$shorter"
      done
      case "$stripped" in
        *[\'\"\`]* | *\\) spanning=1 ;;
        *)
          case "$line" in *'<<'*) ;; *) continue ;; esac
          ! [[ "$line" =~ $_GAIA_VA_REDIRECT_REGEX ]] || return 1
          continue
          ;;
      esac
    fi
    tail+="$line"$'\n'
  done
  ! [[ "$tail" =~ $_GAIA_VA_REDIRECT_REGEX ]]
}

# _gaia_autonomy_clearance_arm_forms <text>: rc 0 when C1 holds for the
# statements gaia_autonomy_bash_gate reads, built here as it builds them. A
# splitter that declines (status 1) leaves the arm no statements; any other
# failure is not a clearance.
_gaia_autonomy_clearance_arm_forms() {
  local statement joined='' status=0
  _gaia_autonomy_unbrace "$1"
  gaia_autonomy_statements "$AUTONOMY_UNBRACED" || status=$?
  [ "$status" -ne 1 ] || return 0
  [ "$status" -eq 0 ] || return 1
  # One statement at a time, so a quote one leaves open for the tokenizer cannot
  # swallow a later one's write.
  for statement in ${AUTONOMY_STATEMENTS[@]+"${AUTONOMY_STATEMENTS[@]}"}; do
    _gaia_autonomy_clearance_finds_none gaia_bash_command_writes_target "$statement" _gaia_autonomy_clearance_operand || return 1
    joined="$joined$statement"$'\n'
  done
  [ -z "$joined" ] || _gaia_autonomy_clearance_reads_only "${joined%$'\n'}"
}

# _gaia_autonomy_clearance_is_boundary <character> [quotes]: rc 0 when the
# character may stand beside an expansion (the start or end of the text when
# empty); with a second argument, a quote counts too.
_gaia_autonomy_clearance_is_boundary() {
  [ -n "$1" ] || return 0
  case "$_GAIA_AUTONOMY_CLEARANCE_BOUNDARY" in *"$1"*) return 0 ;; esac
  [ -n "${2-}" ] || return 1
  case "$1" in \" | \') return 0 ;; esac
  return 1
}

# _gaia_autonomy_clearance_whole_words <text>: rc 0 when every occurrence of
# `$NAME` (not followed by a name character) and `${NAME}`, for each name in
# _GAIA_AUTONOMY_CLEARANCE_NAMES, stands as a whole word. It splits the text
# once and walks one line at a time: on bash 3.2 each pattern cut costs time in
# proportion to the string, and a newline is a boundary, so a line's edge reads
# as the text's edge does.
_gaia_autonomy_clearance_whole_words() {
  local line name reference
  gaia_safe_read_lines "$1" || return 1
  for line in ${GAIA_SAFE_LINES[@]+"${GAIA_SAFE_LINES[@]}"}; do
    case "$line" in *'$'*) ;; *) continue ;; esac
    for name in ${_GAIA_AUTONOMY_CLEARANCE_NAMES[@]+"${_GAIA_AUTONOMY_CLEARANCE_NAMES[@]}"}; do
      for reference in "\$$name" "\${$name}"; do
        case "$line" in *"$reference"*) _gaia_autonomy_clearance_whole_words_in_line "$line" "$reference" || return 1 ;; esac
      done
    done
  done
}

_gaia_autonomy_clearance_whole_words_in_line() {
  local rest="$1" reference="$2" before previous='' next
  while [[ "$rest" == *"$reference"* ]]; do
    before="${rest%%"$reference"*}"
    rest="${rest#*"$reference"}"
    [ -z "$before" ] || previous="${before:${#before}-1:1}"
    next="${rest:0:1}"
    if [ "${reference:1:1}" = '{' ] || [[ "$next" != [A-Za-z0-9_] ]]; then
      _gaia_autonomy_clearance_is_boundary "$previous" quotes || return 1
      _gaia_autonomy_clearance_is_boundary "$next" quotes || return 1
    fi
    previous="${reference:${#reference}-1:1}"
  done
}

# _gaia_autonomy_clearance_value_shaped <value>: rc 0 when one bound value
# meets C2's value conditions other than C1, the assigned names read from
# _GAIA_AUTONOMY_CLEARANCE_NAMES.
_gaia_autonomy_clearance_value_shaped() {
  local value="$1" name programs
  [ -n "$value" ] || return 1
  case "$value" in -* | *= | *\"* | *\'* | *\\*) return 1 ;; esac
  for name in ${_GAIA_AUTONOMY_CLEARANCE_NAMES[@]+"${_GAIA_AUTONOMY_CLEARANCE_NAMES[@]}"}; do
    case "$value" in *"\$$name"* | *"\${$name"*) return 1 ;; esac
  done
  [ -n "${GAIA_WRITE_IN_PLACE_PROGRAMS:-}" ] && [ -n "${GAIA_WRITE_INTERPRETER_PROGRAMS:-}" ] &&
    [ -n "${GAIA_WRITE_OPERAND_PROGRAMS:-}" ] || return 1
  programs="^($GAIA_WRITE_IN_PLACE_PROGRAMS|$GAIA_WRITE_INTERPRETER_PROGRAMS|$GAIA_WRITE_OPERAND_PROGRAMS)\$"
  ! [[ "${value##*/}" =~ $programs ]]
}

# _gaia_autonomy_clearance_bind <name> <value> <append>: record one more value
# the binder could give the name, and for `+=` that value appended to every
# value the name already holds. rc 1 past the bound-value cap.
_gaia_autonomy_clearance_bind() {
  local name="$1" value="$2" index count=${#_GAIA_AUTONOMY_CLEARANCE_BOUND_NAMES[@]}
  if [ "$3" = 1 ]; then
    for ((index = 0; index < count; index++)); do
      [ "${_GAIA_AUTONOMY_CLEARANCE_BOUND_NAMES[index]}" = "$name" ] || continue
      _GAIA_AUTONOMY_CLEARANCE_BOUND_NAMES[${#_GAIA_AUTONOMY_CLEARANCE_BOUND_NAMES[@]}]="$name"
      _GAIA_AUTONOMY_CLEARANCE_BOUND_VALUES[${#_GAIA_AUTONOMY_CLEARANCE_BOUND_VALUES[@]}]="${_GAIA_AUTONOMY_CLEARANCE_BOUND_VALUES[index]}$value"
    done
  fi
  _GAIA_AUTONOMY_CLEARANCE_BOUND_NAMES[${#_GAIA_AUTONOMY_CLEARANCE_BOUND_NAMES[@]}]="$name"
  _GAIA_AUTONOMY_CLEARANCE_BOUND_VALUES[${#_GAIA_AUTONOMY_CLEARANCE_BOUND_VALUES[@]}]="$value"
  [ "${#_GAIA_AUTONOMY_CLEARANCE_BOUND_NAMES[@]}" -le "$_GAIA_AUTONOMY_MAXIMUM_BOUND_VALUES" ]
}

# _gaia_autonomy_clearance_assignments <text>: fill the bound names and values
# with every assignment the binder could read in the text: one starting a
# blank-separated word or following a `;`, `&` or `|` inside one, its value
# taken whole and cut at each such separator. rc 1 past the cap.
_gaia_autonomy_clearance_assignments() {
  local word rest value cut name append known
  local assignment='^([A-Za-z_][A-Za-z0-9_]*)(\+?)=(.*)$'
  _GAIA_AUTONOMY_CLEARANCE_NAMES=()
  _GAIA_AUTONOMY_CLEARANCE_BOUND_NAMES=()
  _GAIA_AUTONOMY_CLEARANCE_BOUND_VALUES=()
  gaia_safe_read_all_words "$1" || return 1
  for word in ${GAIA_SAFE_WORDS[@]+"${GAIA_SAFE_WORDS[@]}"}; do
    [[ "$word" == *=* ]] || continue
    rest="$word"
    while :; do
      if [[ "$rest" =~ $assignment ]]; then
        name="${BASH_REMATCH[1]}"
        append=0
        [ -z "${BASH_REMATCH[2]}" ] || append=1
        value="${BASH_REMATCH[3]}"
        known=0
        for cut in "${_GAIA_AUTONOMY_CLEARANCE_NAMES[@]+"${_GAIA_AUTONOMY_CLEARANCE_NAMES[@]}"}"; do
          [ "$cut" != "$name" ] || known=1
        done
        [ "$known" -eq 1 ] || _GAIA_AUTONOMY_CLEARANCE_NAMES[${#_GAIA_AUTONOMY_CLEARANCE_NAMES[@]}]="$name"
        _gaia_autonomy_clearance_bind "$name" "$value" "$append" || return 1
        cut="$value"
        while [[ "$cut" == *[\;\&\|]* ]]; do
          cut="${cut%[;&|]*}"
          _gaia_autonomy_clearance_bind "$name" "$cut" "$append" || return 1
        done
      fi
      [[ "$rest" == *[\;\&\|]* ]] || break
      rest="${rest#*[;&|]}"
    done
  done
}

# _gaia_autonomy_clearance_mask_scan <line>: carry the shell state across one
# line the mask keeps: `quote` (the open quote, or empty), `starts` (one entry
# per open `$(`, the at_start it was opened under), `at_start` (the next word
# is a command word; not read from a line _gaia_autonomy_clearance_mask keeps
# unscanned) and `continued` (the line ends in a backslash outside
# quotes). rc 1 on a shape it does not follow (a backtick, `$'`, a `$(` inside
# double quotes, a `<<` outside quotes, a parenthesis that opens no `$(` or
# closes nothing, an if, loop, case or select keyword, `function`, a brace, a
# continuation that could split a command word, or a command word
# _gaia_autonomy_clearance_mask_flush refuses), which keeps the whole text
# unmasked.
_gaia_autonomy_clearance_mask_scan() {
  local line="$1" index=0 length=${#1} character word='' in_word=0
  # dirty and prefix: the word holds a quote, escape or `$`, and what preceded
  # it. suffix: the word goes on from a substitution or an earlier line's quote.
  local dirty=0 prefix='' suffix=0 previous
  [ -n "$quote" ] || [ "$continued" -eq 1 ] || at_start=1
  [ -z "$quote" ] || in_word=1 suffix=1
  continued=0
  while [ "$index" -lt "$length" ]; do
    character="${line:index:1}"
    if [ "$quote" = "'" ]; then
      [ "$character" != "'" ] || quote=''
    elif [ "$quote" = '"' ]; then
      case "$character" in
        \\) index=$((index + 1)) ;;
        \") quote='' ;;
        \`) return 1 ;;
        \$) [ "${line:index+1:1}" != '(' ] || return 1 ;;
      esac
    else
      case "$character" in
        \\ | \' | \" | \$) [ "$dirty" -eq 1 ] || { dirty=1 prefix="$word"; } ;;
      esac
      case "$character" in
        \\)
          if [ "$((index + 1))" -ge "$length" ]; then
            # Only between two words after the command word.
            [ "$in_word" -eq 0 ] && [ "$at_start" -eq 0 ] || return 1
            continued=1
            break
          fi
          index=$((index + 1))
          in_word=1
          ;;
        \') quote="'" in_word=1 ;;
        \") quote='"' in_word=1 ;;
        \`) return 1 ;;
        \#) [ "$in_word" -eq 1 ] || break ;;
        \$)
          [ "${line:index+1:1}" != "'" ] || return 1
          word+="$character" in_word=1
          ;;
        '<')
          [ "${line:index+1:1}" != '<' ] || return 1
          word+="$character" in_word=1
          ;;
        '(' | ')' | ' ' | $'\t' | ';' | '&' | '|')
          previous="$word"
          _gaia_autonomy_clearance_mask_flush || return 1
          case "$character" in
            '(')
              case "$previous" in *\$) ;; *) return 1 ;; esac
              starts+="$at_start"
              at_start=1
              ;;
            ')')
              [ -n "$starts" ] || return 1
              at_start="${starts:${#starts}-1:1}"
              starts="${starts%?}"
              in_word=1 suffix=1
              ;;
            # sanctioned copy of .claude/hooks/lib/verb-arming-live-view.sh#GAIA_VERB_ARM_COMMAND_SEPARATORS
            ';' | '&' | '|') at_start=1 ;;
          esac
          ;;
        *) word+="$character" in_word=1 ;;
      esac
    fi
    index=$((index + 1))
  done
  _gaia_autonomy_clearance_mask_flush
}

# _gaia_autonomy_clearance_mask_flush: end the word mask_scan holds in its
# locals. A command word is refused when it could rebind what a later `cat`
# runs: a PATH assignment, a binding word (autonomy-statements.sh; `cd` apart,
# which assigns nothing, and the mask drops nothing under a PATH entry the
# working directory could move), `printf` or
# `print` (their -v assigns), `shift` (zsh reads its argument as arithmetic,
# which can assign), or a word whose spelling is not the literal one (quoted,
# escaped, expanded, globbed or behind a redirect).
_gaia_autonomy_clearance_mask_flush() {
  local leading="$word"
  _gaia_autonomy_clearance_mask_word "$word" || return 1
  if [ "$in_word" -eq 1 ] && [ "$suffix" -eq 0 ] && [ "$at_start" -eq 1 ]; then
    [ "$dirty" -eq 0 ] || leading="$prefix"
    if [[ "$leading" =~ $_GAIA_AUTONOMY_PLAIN_ASSIGNMENT_REGEX ]]; then
      case "$leading" in PATH=* | PATH+=* | path=* | path+=*) return 1 ;; esac
    else
      [ "$dirty" -eq 0 ] || return 1
      case "$word" in
        '[' | cd) ;;
        - | printf | print | shift | *[\<\>\*\?\[\{\}]*) return 1 ;;
        *) _gaia_autonomy_clearance_finds_none _gaia_autonomy_first_word_binds "$word" || return 1 ;;
      esac
      at_start=0
    fi
  fi
  word='' in_word=0 dirty=0 prefix='' suffix=0
}

# _gaia_autonomy_clearance_mask_word <word>: rc 1 on an if, loop, case or
# select keyword, `function` or a brace. A word only matches its spelling,
# never its role, so it is refused wherever it stands rather than counted: an
# argument spelled `fi`, or a case arm's `)`, would balance a count while the
# compound command is still open.
_gaia_autonomy_clearance_mask_word() {
  case "$1" in
    'if' | 'then' | 'else' | 'elif' | 'fi' | 'for' | 'while' | 'until' | 'do' | 'done' | 'case' | 'esac' | 'select' | 'function' | '{' | '}') return 1 ;;
  esac
}

# _gaia_autonomy_clearance_mask <text>: set _GAIA_AUTONOMY_CLEARANCE_MASKED to
# the text with each inert cat heredoc dropped, opener and delimiter lines
# included, or to the text unchanged when any bare cat heredoc is not inert or
# any line falls outside what the mask follows. A heredoc is inert when its
# opener line is a bare `cat <<DELIM` or `cat <<-DELIM` (the delimiter quoted
# or not) with nothing else on it, opened outside every quote, parenthesis and
# compound command and after no continuation backslash; when, under an
# unquoted delimiter, its body holds no `$`, backtick or backslash; and when a
# delimiter line closes it. Nothing is dropped when PATH has a relative or empty
# entry, or when a line outside the bodies
# could rebind `cat`, since the body would then run: one mask_scan refuses, or,
# with continued lines joined, a BASH_CMDS or BASH_ALIASES spelling, an `=`
# after a `${` that is more than a plain `${NAME}`, a `$[` or `$NAME[`
# subscript (arithmetic, which can assign PATH), or a `{NAME}>` redirect (which
# assigns NAME), or any `PS4` spelling. A line that only sets errexit, nounset,
# errtrace or pipefail is kept unscanned: `set` is otherwise a binding word.
# xtrace is not among them, since tracing expands PS4 before each command, which
# can rebind `cat`. rc 1 when the text cannot be read.
_gaia_autonomy_clearance_mask() {
  local opener='^[[:blank:]]*cat[[:blank:]]+<<(-?)[[:blank:]]*('\''([A-Za-z0-9_.-]+)'\''|"([A-Za-z0-9_.-]+)"|\\([A-Za-z0-9_.-]+)|([A-Za-z0-9_.-]+))[[:blank:]]*$'
  local options_only='^[[:blank:]]*set([[:blank:]]+(-[euEo]+|errexit|nounset|pipefail))+[[:blank:]]*$'
  local braced='\$\{[_[:alnum:]]*(=|[^}_[:alnum:]].*=)'
  local subscripted='\$[]_#+=~^@*?!$[:alnum:]-]*\['
  local descriptor='(^|[^$])\{[_[:alnum:]]+(\[[^]]*\])?\}[<>]'
  local -a lines
  local count index=0 end line body delimiter strip_tabs literal masked='' joined=''
  local quote='' starts='' continued=0 at_start=1
  _GAIA_AUTONOMY_CLEARANCE_MASKED="$1"
  case "$1" in *'<<'*) ;; *) return 0 ;; esac
  # A relative or empty PATH entry resolves against the working directory, so a
  # `cd`, here or in an earlier command, could pick the file `cat` runs.
  case ":${PATH-}" in *:[!/]* | *:) return 0 ;; esac
  gaia_safe_read_lines "$1" || return 1
  lines=(${GAIA_SAFE_LINES[@]+"${GAIA_SAFE_LINES[@]}"})
  count=${#lines[@]}
  while [ "$index" -lt "$count" ]; do
    line="${lines[index]}"
    if [ -z "$quote" ] && [ -z "$starts" ] && [ "$continued" -eq 0 ] && [[ "$line" =~ $opener ]]; then
      strip_tabs="${BASH_REMATCH[1]}"
      delimiter="${BASH_REMATCH[3]}${BASH_REMATCH[4]}${BASH_REMATCH[5]}${BASH_REMATCH[6]}"
      literal=1
      [ -z "${BASH_REMATCH[6]}" ] || literal=0
      for ((end = index + 1; end < count; end++)); do
        body="${lines[end]}"
        [ -z "$strip_tabs" ] || body="${body#"${body%%[!$'\t']*}"}"
        [ "$body" != "$delimiter" ] || break
        [ "$literal" -eq 1 ] && continue
        case "$body" in *[\$\`\\]*) return 0 ;; esac
      done
      [ "$end" -lt "$count" ] || return 0
      index=$((end + 1))
      continue
    fi
    if [ -n "$quote" ] || [ "$continued" -eq 1 ] || ! [[ "$line" =~ $options_only ]]; then
      _gaia_autonomy_clearance_mask_scan "$line" || return 0
    fi
    masked+="$line"$'\n'
    case "$line" in *\\) joined+="${line%\\}" ;; *) joined+="$line"$'\n' ;; esac
    index=$((index + 1))
  done
  case "$joined" in *BASH_CMDS* | *BASH_ALIASES* | *PS4*) return 0 ;; esac
  ! [[ "$joined" =~ $braced || "$joined" =~ $subscripted || "$joined" =~ $descriptor ]] || return 0
  _GAIA_AUTONOMY_CLEARANCE_MASKED="${masked%$'\n'}"
}

# _gaia_autonomy_clearance <command>: print CLEAR when the command meets C1
# and C2, as the last thing it does; print nothing otherwise. The cheap
# refusals run first, then C1's detectors, and the arm's statements, whose walk
# costs the most, last: a command this declines pays the full arm too, inside
# the same deadline.
_gaia_autonomy_clearance() {
  local text='' value
  _gaia_autonomy_clearance_mask "$1" || return 0
  text="$_GAIA_AUTONOMY_CLEARANCE_MASKED"
  _gaia_autonomy_clearance_unmasked "$text" || return 0
  _gaia_autonomy_clearance_assignments "$text" || return 0
  [ "${#_GAIA_AUTONOMY_CLEARANCE_NAMES[@]}" -eq 0 ] || _gaia_autonomy_clearance_whole_words "$text" || return 0
  for value in "${_GAIA_AUTONOMY_CLEARANCE_BOUND_VALUES[@]+"${_GAIA_AUTONOMY_CLEARANCE_BOUND_VALUES[@]}"}"; do
    _gaia_autonomy_clearance_value_shaped "$value" || return 0
  done
  _gaia_autonomy_clearance_reads_only "$text" || return 0
  for value in "${_GAIA_AUTONOMY_CLEARANCE_BOUND_VALUES[@]+"${_GAIA_AUTONOMY_CLEARANCE_BOUND_VALUES[@]}"}"; do
    _gaia_autonomy_clearance_reads_only "$value" || return 0
  done
  _gaia_autonomy_clearance_arm_forms "$text" || return 0
  printf 'CLEAR'
}

gaia_autonomy_cleared() {
  local token
  token=$(set -u; _gaia_autonomy_clearance "$1" 2>/dev/null) || return 1
  [ "$token" = CLEAR ]
}
