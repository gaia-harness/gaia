#!/usr/bin/env bash
# The readers that take a program or a pattern beside their files (sed, awk,
# perl, less, more, diff): which of their words are text and which are paths. The same
# question for what follows a `<`, which a program also uses to compare, and which
# `env` commands only print the environment.
#
# Sourced by .claude/hooks/block-sensitive-read.sh after lib/reader-operands.sh,
# which calls it for every reader outside the grep family and for every `<`. It
# uses that file's redirect and emit functions and the quote functions of
# lib/reader-quotes.sh, which that file loads. Does no work at source time.
#
# This file sets the operand walk's shared variables, which the linter cannot see
# from here.
# shellcheck disable=SC2034,SC2154

# The quoted text that the split into segments cuts. The split cuts a program at
# `;` and `(`, so a segment can start inside one. At the start of a segment:
# the quote its command leaves open, whether that quote holds text, and the
# command that text would belong to.
_gaia_ro_command_quote=''
_gaia_ro_command_text=0
_gaia_ro_command_reader=''
# The same three for the double quote that a `$(` interrupts.
_gaia_ro_outer_quote=''
_gaia_ro_outer_text=0
_gaia_ro_outer_reader=''

# Call it before the first segment of a command.
gaia_reader_start_command() {
  _gaia_ro_command_quote='' _gaia_ro_command_text=0 _gaia_ro_command_reader=''
  _gaia_ro_outer_quote=''
}

# gaia_reader_leave_segment <segment>: call it after each segment, a skipped one
# included, to carry the open quote into the next. A segment that ends in `$`
# inside a double quote is taken as cut at a `$(`, though `a$|b` ends the same way:
# the next one is read as a command of its own, and the quote goes on after that
# one segment, even when the substitution holds more.
gaia_reader_leave_segment() {
  case "$1" in
    *[\"\']*)
      _gaia_ro_follow_text "$1" || return 1
      _gaia_ro_command_quote=$_gaia_ro_open_quote
      _gaia_ro_command_text=$_gaia_ro_quote_is_text
      _gaia_ro_command_reader=$_gaia_ro_quote_reader
      ;;
  esac
  if [ -n "$_gaia_ro_outer_quote" ] && [ -z "$_gaia_ro_command_quote" ]; then
    _gaia_ro_command_quote=$_gaia_ro_outer_quote
    _gaia_ro_command_text=$_gaia_ro_outer_text
    _gaia_ro_command_reader=$_gaia_ro_outer_reader
  fi
  _gaia_ro_outer_quote=''
  [ "$_gaia_ro_command_quote" = '"' ] || return 0
  case "$1" in
    *\\\$) ;;
    *\$)
      _gaia_ro_outer_quote=$_gaia_ro_command_quote
      _gaia_ro_outer_text=$_gaia_ro_command_text
      _gaia_ro_outer_reader=$_gaia_ro_command_reader
      _gaia_ro_command_quote=''
      ;;
  esac
}

# Read a text's quotes from the start of the segment. A quote opened after sed, awk
# or perl holds text, and so does one in a setting that `env` passes on. A word
# that starts with `#` outside quotes ends the text.
_gaia_ro_quote_is_text=0
_gaia_ro_quote_reader=''
_gaia_ro_follow_text() {
  local word opened_before
  _gaia_ro_open_quote=$_gaia_ro_command_quote
  _gaia_ro_quote_is_text=$_gaia_ro_command_text
  _gaia_ro_quote_reader=''
  [ -z "$_gaia_ro_open_quote" ] || _gaia_ro_quote_reader=$_gaia_ro_command_reader
  gaia_safe_read_words "$1" || return 1
  for word in ${GAIA_SAFE_WORDS[@]+"${GAIA_SAFE_WORDS[@]}"}; do
    opened_before=$_gaia_ro_open_quote
    if [ -z "$opened_before" ]; then
      case "$word" in
        '#'*) return 0 ;;
        sed | awk | perl | env) _gaia_ro_quote_reader=$word ;;
      esac
    fi
    # Reading a word's quotes is slow, and most words have none.
    case "$word" in *[\"\']*) ;; *) continue ;; esac
    _gaia_ro_track_quotes "$word"
    [ -z "$opened_before" ] && [ -n "$_gaia_ro_open_quote" ] || continue
    _gaia_ro_quote_is_text=0
    case "$_gaia_ro_quote_reader" in
      '') ;;
      env) [[ ! "$word" =~ $_gaia_ro_assignment_pattern ]] || _gaia_ro_quote_is_text=1 ;;
      *) _gaia_ro_quote_is_text=1 ;;
    esac
  done
}

# The word after a flag that is no script: a backup suffix, or a gawk library.
_gaia_ro_flag_value_pattern="^(awk -[il] .*|sed -[[:alpha:]]*[iI] [\"']*(\.[^[:space:]]*)?)\$"

# Emit every argument of a plain reader: as text where the reader takes a script
# or a pattern, as a path everywhere else. Arguments are the command word and the
# tokens after it. Whatever this grammar does not know stays a path, the
# direction that denies more. A segment that the split starts inside quoted text
# is read by the same grammar, never as all text: a `$(` in that text runs its
# reader, and a quote the guard miscounts would hide every later command.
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
  # setting. A letter that takes another value ends the cluster, so the letters
  # before the flag exclude it.
  local text_flag_pattern=''
  # The long flags whose value is text, as `|` alternatives.
  local long_text_flags='' flag

  case "$command_word" in
    # In `sed -ie` the `e` is the backup suffix of `-i`, never the `-e` flag.
    sed) script_taken=0 text_flag_pattern='^-[^efiI./=-]*e(.*)$' long_text_flags='expression' ;;
    awk) script_taken=0 text_flag_pattern='^-[^Ffv./=-]*[Fv](.*)$' long_text_flags='field-separator|assign' ;;
    perl) text_flag_pattern='^-[^eEFfiImM./=-]*[eE](.*)$' ;;
    # `more -p` takes no value on Linux.
    less) text_flag_pattern='^-[^bDhjkoOpPtTxyz./=-]*p(.*)$' long_text_flags='pattern' ;;
    diff) text_flag_pattern='^-[^CDFILSUWXx./=-]*[xI](.*)$' long_text_flags='exclude|ignore-matching-lines' ;;
  esac

  _gaia_ro_redirect_pending=''
  _gaia_ro_open_quote=''
  for token in ${tokens[@]+"${tokens[@]}"}; do
    opened_before=$_gaia_ro_open_quote
    _gaia_ro_track_quotes "$token"
    if [ -n "$opened_before" ]; then
      # The rest of a quoted word is what the word is.
      _gaia_ro_take_redirect "$token" || _gaia_ro_emit_path "$token"
      previous=$token
      continue
    fi

    _gaia_ro_is_text=0
    if _gaia_ro_take_redirect "$token"; then
      _gaia_ro_is_text=$_gaia_ro_stdin_text_runs_on
      continue
    fi

    # A flag is a flag in quotes too (`"+/pattern/"`).
    flag=$_gaia_ro_unquoted
    if [ "$next_is_text" -eq 1 ]; then
      _gaia_ro_is_text=1 next_is_text=0
    elif { [ -n "$text_flag_pattern" ] && [[ "$flag" =~ $text_flag_pattern ]]; } || { [ -n "$long_text_flags" ] && [[ "$flag" =~ ^--($long_text_flags)(=|$) ]]; }; then
      if [ "$command_word" = sed ]; then script_taken=1 script_flagged=1; fi
      _gaia_ro_is_text=1
      case "$flag" in
        --*=*) ;;
        --*) next_is_text=1 ;;
        # In `-F" "` the value goes on after the blank, inside the open quote.
        *) if [ -z "${BASH_REMATCH[1]}$_gaia_ro_open_quote" ]; then next_is_text=1; fi ;;
      esac
    else
      case "$command_word:$flag" in
        # Not flagged: awk never takes a file before this flag.
        awk:-f* | awk:--file*) script_taken=1 ;;
        sed:--file*) script_taken=1 script_flagged=1 ;;
        sed:--* | sed:-i*) ;;
        sed:-*f*) script_taken=1 script_flagged=1 ;;
        less:+* | more:+*) _gaia_ro_is_text=1 ;;
        # The pattern of `perl -F` is glued to it.
        perl:-F?* | perl:-[alnp]*F?*) _gaia_ro_is_text=1 ;;
        *:-*) ;;
        *)
          # perl and awk read no flag after their first positional, which the
          # value of one of these flags is not.
          case "$command_word $previous" in
            'perl -I' | 'awk -f' | 'awk -i' | 'awk -l') ;;
            perl\ * | awk\ *) text_flag_pattern='' ;;
          esac
          if [ "$script_taken" -eq 1 ]; then
            if [ "$command_word" = awk ] && [[ "$token" =~ $_gaia_ro_assignment_pattern ]]; then _gaia_ro_is_text=1; fi
          elif [[ ! "$command_word $previous $token" =~ $_gaia_ro_flag_value_pattern ]]; then
            _gaia_ro_is_text=1 script_taken=1
            if [ "$_gaia_ro_in_quoted_string" -eq 0 ]; then positional_script=$_gaia_ro_unquoted; fi
          fi
          ;;
      esac
    fi
    _gaia_ro_emit_path "$token"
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
  local segment="$1" before rest candidate ends_open open_before is_glued=0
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
  before=${segment%<*}
  rest=${segment:$((${#before} + 1))}
  case "$rest" in [!\>[:space:]]*) is_glued=1 ;; esac
  rest=${rest#>}
  rest=${rest#"${rest%%[![:space:]]*}"}
  candidate=${rest%%[[:space:])]*}
  if [ -n "$candidate" ]; then
    _gaia_ro_open_quote=''
    _gaia_ro_track_quotes "$segment"
    ends_open=$_gaia_ro_open_quote
    _gaia_ro_redirect_is_text "$before" "$ends_open" || return 1
    # A segment that leaves a quote open was cut inside a quoted string. When the
    # cut fell before it, the quote read as opening before the `<` closes that
    # string instead. Which side was cut is unknown, so the `<` counts as unquoted.
    _gaia_ro_open_quote=''
    _gaia_ro_track_quotes "$before"
    open_before=$_gaia_ro_open_quote
    [ -z "$ends_open" ] || open_before=''
    # A word glued to a `<` inside a quote of a segment that starts and ends
    # outside quotes is text (a JSX tag in a pattern or a message), unless a
    # reader is named ahead of it inside that quote, as in `bash -c 'cat <file'`.
    # With a blank after the `<`, it stays a file, as in `bash -c 'jq . < file'`.
    if [ -n "$open_before" ] && [ "$is_glued" -eq 1 ] && [ -z "$_gaia_ro_command_quote" ] \
      && [[ ! "${before#*"$open_before"}" =~ $_gaia_ro_reader_pattern ]]; then
      _gaia_ro_is_text=1
    fi
    # So is a word glued to the `<` when the segment starts inside a quote that
    # is still open there and no reader is named before it.
    if [ -n "$_gaia_ro_command_quote" ] && [ "$is_glued" -eq 1 ] && [[ ! "$before" =~ $_gaia_ro_reader_pattern ]]; then
      _gaia_ro_open_quote=$_gaia_ro_command_quote
      _gaia_ro_track_quotes "$before"
      if [ -n "$_gaia_ro_open_quote" ]; then _gaia_ro_is_text=1; fi
    fi
    _gaia_ro_open_quote=$open_before
    _gaia_ro_track_quotes "$candidate"
    _gaia_ro_emit_path "$candidate"
    _gaia_ro_is_text=0
  fi
  return 0
}

# _gaia_ro_redirect_is_text <text before the `<`> <quote the segment leaves open>
# Set _gaia_ro_is_text for what follows a `<`: awk and perl compare with it too.
# A `<` inside a quote that holds text is text. An `env` setting counts only when
# the split cut it. The quotes are read from what the command leaves open. When
# that finds no text and the segment closes every quote it opens, they are read
# again for the segment alone, because an apostrophe in a comment or a heredoc can
# leave the first reading wrong.
_gaia_ro_redirect_is_text() {
  local before="$1" ends_open="$2"

  _gaia_ro_follow_text "$before" || return 1
  if [ -n "$_gaia_ro_command_quote" ] && [ -z "$ends_open" ] && { [ -z "$_gaia_ro_open_quote" ] || [ "$_gaia_ro_quote_is_text" -eq 0 ]; }; then
    local _gaia_ro_command_quote=''
    _gaia_ro_follow_text "$before" || return 1
  fi
  [ -n "$_gaia_ro_open_quote" ] && [ "$_gaia_ro_quote_is_text" -eq 1 ] || return 0
  if [ "$_gaia_ro_quote_reader" != env ] || [ -n "$ends_open$_gaia_ro_command_quote" ]; then _gaia_ro_is_text=1; fi
  return 0
}

# A plain read redirect, with or without its descriptor number and its file.
_gaia_ro_plain_read_redirect_pattern='^[0-9]*<(.*)$'

# `env` is a dump with no command operand (bare, or with only option flags,
# settings and redirects). With a command operand it is a runner rather than a
# dump.
#
#   gaia_reader_env_is_dump <word>...
#
# Takes the words after `env`, up to the end of the segment. Returns 0 for a dump.
gaia_reader_env_is_dump() {
  local tokens=("$@")
  # As in _gaia_ro_grep_operands.
  set --
  local token opened_before setting_seen=0 value_runs_on=0 quote_in_setting=0 value_has_words=0
  local only_leading_words=1 leading_setting_seen=0

  _gaia_ro_redirect_pending='' _gaia_ro_open_quote=''
  for token in ${tokens[@]+"${tokens[@]}"}; do
    # Leading flags, then `NAME=value` words, read with quotes ignored.
    case "$token" in
      [A-Za-z_]*=*) leading_setting_seen=1 ;;
      -*) [ "$leading_setting_seen" -eq 0 ] || only_leading_words=0 ;;
      *) only_leading_words=0 ;;
    esac
    opened_before=$_gaia_ro_open_quote
    _gaia_ro_track_quotes "$token"
    # A word inside a quoted value that is no setting: the value runs on. Before
    # any setting, a flag can be `env`'s own, so it does not count.
    case "$token" in
      [A-Za-z_]*=*) setting_seen=1 ;;
      -*) [ -z "$opened_before" ] || value_runs_on=$((value_runs_on | setting_seen)) ;;
      *) [ -z "$opened_before" ] || value_runs_on=1 ;;
    esac
    if [ -z "$opened_before" ]; then
      case "$token" in [A-Za-z_]*=*) quote_in_setting=1 ;; *) quote_in_setting=0 ;; esac
    elif [ "$quote_in_setting" -eq 1 ]; then
      value_has_words=1
    fi
    # A redirect says where the dump goes, never what to run. When the segment
    # starts inside a quoted string, `env > file` is likely prose.
    if _gaia_ro_take_redirect "$token"; then
      [ -z "$_gaia_ro_command_quote" ] || return 1
      continue
    fi
    if [[ "$token" =~ $_gaia_ro_plain_read_redirect_pattern ]]; then
      [ -z "$_gaia_ro_command_quote" ] || return 1
      [ -n "${BASH_REMATCH[1]}" ] || _gaia_ro_redirect_pending='read'
      continue
    fi
    case "$token" in
      '#'*) [ -n "$opened_before" ] || break ;;
      -* | [A-Za-z_]*=*) ;;
      # A later word of a setting's quoted value is no program. When the segment
      # starts inside a quoted string, `env` itself is likely prose.
      *) [ -n "$opened_before" ] && [ "$quote_in_setting" -eq 1 ] && [ -z "$_gaia_ro_command_quote" ] || return 1 ;;
    esac
  done
  # Only leading flags and settings is a dump, whatever the split cut after it.
  [ "$only_leading_words" -eq 0 ] || return 0
  # The split cut this redirect from its target (`2>&1`, `<&3`), and a program may
  # follow it. The Bash arm judges the segment again with the redirect rewritten
  # or dropped. A process substitution (`<(...)`) is never rewritten: `env` runs its
  # path as a program.
  [ -z "$_gaia_ro_redirect_pending" ] || return 1
  # The split cut a quoted value, so a program can follow in a later segment.
  if [ "$value_runs_on" -eq 1 ] && [ -n "$_gaia_ro_open_quote" ]; then return 1; fi
  # So can it when the split cut a `$(`, a `<(` or a `\&` in or after a quoted
  # value of several words.
  if [ "$value_has_words" -eq 1 ]; then
    case "$token" in *[\$\<\\]) return 1 ;; esac
  fi
  return 0
}
