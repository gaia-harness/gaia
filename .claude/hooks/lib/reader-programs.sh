#!/usr/bin/env bash
# The readers that take a program or a pattern beside their files (sed, awk,
# perl, less, diff): which of their words are text and which are paths. The same
# question for what follows a `<`, which a program also uses to compare.
#
# Sourced by .claude/hooks/block-sensitive-read.sh after lib/reader-operands.sh,
# which calls it for every reader outside the grep family and for every `<`, and
# whose quote, redirect and emit functions it uses. Does no work at source time.
#
# A caller passes the full command to gaia_reader_set_command before it asks for
# the operands of a segment: the split into segments cuts a program at `;` and
# `(`, so the call that opens a file can sit in a later segment than the file's
# name.
#
# This file sets the operand walk's shared variables, which the linter cannot see
# from here.
# shellcheck disable=SC2034,SC2154

# Which programs open a file or run a command, by what the program itself says.
# sed: the `e` command or the `e` flag of `s`; `r`, `R`, `w` and `W` name their
# file in the next word, so _gaia_ro_plain_operands reads those.
_gaia_ro_sed_opens_pattern=$'([\'"/|#@{;0-9]|[\'"/0-9;{!][[:space:]]+|[\'{;,][[:space:]]*[$][[:space:]]*)[gpiImM0-9]*e[gpiImM0-9]*[\'"]?([[:space:];}]|$)'
_gaia_ro_awk_opens_pattern=$'getline[^;}\n]*<|[|]&?[[:space:]]*getline|print[^;}\n]*([|]&?|>)[[:space:]]*[\\]?"|system[[:space:]]*[(]|ARGV|@(include|load)'
_gaia_ro_perl_opens_pattern=$'`|ARGV|(IO|File)::|(^|[^[:alnum:]_$@%/.-])(qx|(sys)?open[[:space:]]*[(]?[[:space:]]*((my|our|local)[[:space:]]*)?[$*]?[[:alnum:]_{}]+[[:space:]]*,|(do|require|system|exec|glob|read_file|slurp|path|copy|move)[[:space:]]*[(]?[[:space:]]*([\\]?["\'$]|q))'

# gaia_reader_set_command <text>: the full command the next segments come from.
_gaia_ro_command=''
_gaia_ro_opens_known=' '
_gaia_ro_opens_files=0
gaia_reader_set_command() {
  _gaia_ro_command="$1"
  _gaia_ro_opens_known=' '
}

# Set _gaia_ro_opens_files for a command word. One answer is kept per reader,
# because the pattern reads the whole command and segments can alternate readers.
_gaia_ro_find_openers() {
  local opens_pattern
  _gaia_ro_opens_files=0
  case "$1" in
    sed) opens_pattern=$_gaia_ro_sed_opens_pattern ;;
    awk) opens_pattern=$_gaia_ro_awk_opens_pattern ;;
    perl) opens_pattern=$_gaia_ro_perl_opens_pattern ;;
    *) return 0 ;;
  esac
  case "$_gaia_ro_opens_known" in
    *" $1=0 "*) return 0 ;;
    *" $1=1 "*) _gaia_ro_opens_files=1; return 0 ;;
  esac
  [[ ! "$_gaia_ro_command" =~ $opens_pattern ]] || _gaia_ro_opens_files=1
  _gaia_ro_opens_known+="$1=$_gaia_ro_opens_files "
}

# Whether a word is judged as text: in a program that opens files, only a whole
# pattern of its own (`/Secrets/`), which names no file.
_gaia_ro_whole_pattern=$'^[\'"]?/[^/]*/([^[:alnum:]_./*"$].*)?$'
_gaia_ro_judge_as_text() {
  [ "$_gaia_ro_is_text" -eq 1 ] || return 1
  [ "$_gaia_ro_opens_files" -eq 0 ] || [[ "$1" =~ $_gaia_ro_whole_pattern ]]
}

# Emit a word of program text that names a file.
_gaia_ro_emit_as_path() {
  local _gaia_ro_is_text=0
  _gaia_ro_emit_path "$1"
}

# sed's `r`, `R`, `w` and `W`, after an address or the flags of `s`: as the end of
# a word, with the file in the next one, and with the file glued on.
_gaia_ro_sed_file_pattern=$'(^|[^[:alpha:]])[gpiImM]*[rRwW][\'"]*$'
_gaia_ro_sed_glued_file_pattern=$'^[\'"]?(([0-9]+|[$]|/[^/]*/[IM]*)(,([0-9]+|[$]|/[^/]*/[IM]*))?)?[!{;]*[rRwW][\'"]*[./~$]'
# The word after `-i` that is no script: a backup suffix, or gawk's extension.
_gaia_ro_in_place_pattern="^(awk -i .*|sed -[[:alpha:]]*[iI] [\"']*(\.[^[:space:]]*)?)\$"

# Emit every argument of a plain reader: as text where the reader takes a script
# or a pattern, as a path everywhere else. Arguments are the command word and the
# tokens after it. Whatever this grammar does not know stays a path, the
# direction that denies more.
_gaia_ro_plain_operands() {
  local command_word="$1" tokens=("${@:2}")
  # As in _gaia_ro_grep_operands.
  set --
  local token opened_before previous='' next_is_text=0
  # Set once the script is known, so that a later positional is a file. Only sed
  # and awk take the first positional as their script.
  local script_taken=1
  # The first positional, which is a file after all when a flag that names the
  # script follows it, as GNU sed allows.
  local positional_script='' script_flagged=0
  # A short flag whose value is text: a script, a pattern, a separator or an awk
  # setting.
  local text_flag_pattern=''

  case "$command_word" in
    # In `sed -ie` the `e` is the backup suffix of `-i`, never the `-e` flag.
    sed) script_taken=0 text_flag_pattern='^-[^fiI./=-]*e(.*)$' ;;
    awk) script_taken=0 text_flag_pattern='^-[^f./=-]*[Fv](.*)$' ;;
    perl) text_flag_pattern='^-[^f./=-]*[eE](.*)$' ;;
    less | more) text_flag_pattern='^-[^f./=-]*p(.*)$' ;;
    diff) text_flag_pattern='^-[^f./=-]*[xI](.*)$' ;;
  esac

  _gaia_ro_redirect_pending=''
  _gaia_ro_open_quote=''
  for token in ${tokens[@]+"${tokens[@]}"}; do
    opened_before=$_gaia_ro_open_quote
    _gaia_ro_track_quotes "$token"
    if [ -n "$opened_before" ]; then
      # The rest of a quoted word is what the word is, apart from the file that
      # sed's own `r` or `w` command names.
      if _gaia_ro_take_redirect "$token"; then
        :
      elif [ "$command_word$_gaia_ro_is_text" = sed1 ] && [[ "$previous" =~ $_gaia_ro_sed_file_pattern ]]; then
        _gaia_ro_emit_as_path "$token"
      else
        _gaia_ro_emit_path "$token"
      fi
      previous=$token
      continue
    fi

    _gaia_ro_is_text=0
    if _gaia_ro_take_redirect "$token"; then continue; fi

    if [ "$next_is_text" -eq 1 ]; then
      _gaia_ro_is_text=1 next_is_text=0
    elif { [ -n "$text_flag_pattern" ] && [[ "$token" =~ $text_flag_pattern ]]; } || { [ "$command_word" = sed ] && [[ "$token" =~ ^--expression(=.*)?$ ]]; }; then
      if [ "$command_word" = sed ]; then script_taken=1 script_flagged=1; fi
      _gaia_ro_is_text=1
      if [ -z "${BASH_REMATCH[1]}" ]; then next_is_text=1; fi
    else
      case "$command_word:$token" in
        sed:--file* | awk:-f* | awk:--file*) script_taken=1 script_flagged=1 ;;
        sed:--* | sed:-i*) ;;
        sed:-*f*) script_taken=1 script_flagged=1 ;;
        less:+* | more:+*) _gaia_ro_is_text=1 ;;
        *:-*) ;;
        *)
          if [ "$script_taken" -eq 1 ]; then
            if [ "$command_word" = awk ] && [[ "$token" =~ $_gaia_ro_assignment_pattern ]]; then _gaia_ro_is_text=1; fi
          elif [[ ! "$command_word $previous $token" =~ $_gaia_ro_in_place_pattern ]]; then
            _gaia_ro_is_text=1 script_taken=1
            if [ "$_gaia_ro_in_quoted_string" -eq 0 ]; then positional_script=$_gaia_ro_unquoted; fi
          fi
          ;;
      esac
    fi
    if [ "$command_word$_gaia_ro_is_text" = sed1 ] && [[ "$token" =~ $_gaia_ro_sed_glued_file_pattern ]]; then
      _gaia_ro_emit_as_path "$token"
    else
      _gaia_ro_emit_path "$token"
    fi
    previous=$token
  done
  _gaia_ro_is_text=0
  if [ "$script_flagged" -eq 1 ]; then _gaia_ro_emit "$positional_script"; fi
  return 0
}

# Redirection FROM a path: `< <path>`, `<> <path>` or `$(< <path>)`. Applies
# regardless of command word, since the target may be a bare assignment
# (`x=$(<f)`) with no recognizable command word at all.
_gaia_ro_redirect_operand() {
  local segment="$1" before rest candidate open_before
  case "$segment" in
    *'<'*) : ;;
    *) return 0 ;;
  esac
  # A here-string or heredoc word is stdin text, not a file to open.
  case "$segment" in
    *'<<'*) segment=$(printf '%s' "$segment" | sed -E 's/<<[<-]?[[:space:]]*[^[:space:]<>]*//g') || return 1 ;;
  esac
  case "$segment" in
    *'<'*) : ;;
    *) return 0 ;;
  esac
  # A `<` inside a quoted string leaves its quote open for the candidate.
  _gaia_ro_open_quote=''
  before=${segment%<*}
  _gaia_ro_track_quotes "$before"
  rest=${segment:$((${#before} + 1))}
  rest=${rest#>}
  rest=${rest#"${rest%%[![:space:]]*}"}
  candidate=${rest%%[[:space:])]*}
  if [ -n "$candidate" ]; then
    # A segment that leaves a quote open was cut inside a quoted string. When the
    # cut fell before it, the quote read as opening before the `<` closes that
    # string instead. Which side was cut is unknown, so the `<` counts as unquoted.
    open_before=$_gaia_ro_open_quote
    _gaia_ro_open_quote=''
    _gaia_ro_track_quotes "$segment"
    if [ -n "$open_before" ] && _gaia_ro_quoted_redirect_is_text "$candidate"; then _gaia_ro_is_text=1; fi
    [ -z "$_gaia_ro_open_quote" ] || open_before=''
    _gaia_ro_open_quote=$open_before
    _gaia_ro_track_quotes "$candidate"
    _gaia_ro_emit_path "$candidate"
    _gaia_ro_is_text=0
  fi
  return 0
}

# Whether what follows a `<` that reads as quoted is program text. awk and perl
# compare with `<` too, and a pattern starts with a slash where a file they open
# is a string of its own. sed never reads through `<`, but in a segment that
# leaves a quote open the `<` may be the shell's, so there a slash is needed too.
_gaia_ro_quoted_redirect_is_text() {
  gaia_reader_set_stripped "${GAIA_READER_TOKENS[0]:-}"
  case "$GAIA_READER_STRIPPED:$1" in
    sed:/* | awk:/* | perl:/*) return 0 ;;
    sed:*) [ -z "$_gaia_ro_open_quote" ] ;;
    *) return 1 ;;
  esac
}
