#!/usr/bin/env bash
# The readers that take a program or a pattern beside their files (sed, awk,
# perl, less, diff): which of their words are text and which are paths. The same
# question for what follows a `<`, which a program also uses to compare.
#
# Sourced by .claude/hooks/block-sensitive-read.sh after lib/reader-operands.sh,
# which calls it for every reader outside the grep family and for every `<`, and
# whose quote, redirect and emit functions it uses. Does no work at source time.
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

# Call it before the first segment of a command.
gaia_reader_start_command() {
  _gaia_ro_command_quote='' _gaia_ro_command_text=0 _gaia_ro_command_reader=''
}

# gaia_reader_leave_segment <segment>: call it after each segment, a skipped one
# included, to carry the open quote into the next.
gaia_reader_leave_segment() {
  case "$1" in *[\"\']*) ;; *) return 0 ;; esac
  _gaia_ro_follow_text "$1" || return 1
  _gaia_ro_command_quote=$_gaia_ro_open_quote
  _gaia_ro_command_text=$_gaia_ro_quote_is_text
  _gaia_ro_command_reader=$_gaia_ro_quote_reader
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
  # setting. A letter that takes another value ends the cluster, so the letters
  # before the flag exclude it.
  local text_flag_pattern=''

  case "$command_word" in
    # In `sed -ie` the `e` is the backup suffix of `-i`, never the `-e` flag.
    sed) script_taken=0 text_flag_pattern='^-[^efiI./=-]*e(.*)$' ;;
    awk) script_taken=0 text_flag_pattern='^-[^Ffv./=-]*[Fv](.*)$' ;;
    perl) text_flag_pattern='^-[^eEFfiImM./=-]*[eE](.*)$' ;;
    # `more -p` takes no value on Linux.
    less) text_flag_pattern='^-[^bDhjkoOpPtTxyz./=-]*p(.*)$' ;;
    diff) text_flag_pattern='^-[^CDFILSUWXx./=-]*[xI](.*)$' ;;
  esac

  _gaia_ro_redirect_pending=''
  _gaia_ro_open_quote=''
  if [ "$_gaia_ro_command_text" -eq 1 ] && [ -n "$_gaia_ro_command_quote" ]; then
    # A segment that starts inside a program, with a word that reads as a reader.
    _gaia_ro_open_quote=$_gaia_ro_command_quote _gaia_ro_is_text=1
    _gaia_ro_track_quotes "$command_word"
  fi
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
    if _gaia_ro_take_redirect "$token"; then continue; fi

    if [ "$next_is_text" -eq 1 ]; then
      _gaia_ro_is_text=1 next_is_text=0
    elif { [ -n "$text_flag_pattern" ] && [[ "$token" =~ $text_flag_pattern ]]; } || { [ "$command_word" = sed ] && [[ "$token" =~ ^--expression(=.*)?$ ]]; }; then
      if [ "$command_word" = sed ]; then script_taken=1 script_flagged=1; fi
      _gaia_ro_is_text=1
      if [ -z "${BASH_REMATCH[1]}" ]; then next_is_text=1; fi
    else
      case "$command_word:$token" in
        # Not flagged: awk never takes a file before this flag.
        awk:-f* | awk:--file*) script_taken=1 ;;
        sed:--file*) script_taken=1 script_flagged=1 ;;
        sed:--* | sed:-i*) ;;
        sed:-*f*) script_taken=1 script_flagged=1 ;;
        less:+* | more:+*) _gaia_ro_is_text=1 ;;
        *:-*) ;;
        *)
          # perl and awk read no flag after their first positional.
          case "$command_word" in perl | awk) text_flag_pattern='' ;; esac
          if [ "$script_taken" -eq 1 ]; then
            if [ "$command_word" = awk ] && [[ "$token" =~ $_gaia_ro_assignment_pattern ]]; then _gaia_ro_is_text=1; fi
          elif [[ ! "$command_word $previous $token" =~ $_gaia_ro_in_place_pattern ]]; then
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
  local segment="$1" before rest candidate ends_open open_before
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
# the split cut it. The quotes are read once from what the command leaves open, and
# again for the segment alone when it closes every quote it opens, because an
# apostrophe in a comment or a heredoc can leave the first reading wrong.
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
