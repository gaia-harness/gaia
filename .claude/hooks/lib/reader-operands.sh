#!/usr/bin/env bash
# Reader-operand extraction for the read-side secret guard.
#
# Sourced by .claude/hooks/block-sensitive-read.sh. Does no work at source time.
#
# The guard asks one question of a Bash command segment, "which tokens in it
# name or select a file that a reader will open?", and applies the path
# predicates in lib/sensitive-paths.sh to the answer. This library owns the
# question; the predicates own its answers. Splitting it this way keeps the
# argument grammar separate from the predicates.
#
#   gaia_reader_operands <segment-text>
#
# Fills GAIA_READER_OPERANDS with every token in one already-split command
# segment that a recognized reader would open. Leaves it empty when the
# segment's command word is not a reader and the segment carries no read
# redirect. Program or search text of such a reader (a sed script, an awk
# program) goes into GAIA_READER_TEXT_OPERANDS instead, for the caller to judge
# as written: there `/Secrets/` is a pattern and never a directory.
# It forks only for a segment holding `<<`, because a long command has hundreds
# of segments. Returns 1 when a split fails, for the caller to deny. Callers
# source lib/safe-read.sh too, and split the full command into segments
# themselves, because a segment can also be an `env` dump. They source
# lib/reader-programs.sh after this file, for the readers that take a program or a
# pattern and for `env` (gaia_reader_env_is_dump), and call its
# gaia_reader_start_command before the first segment of a command and its
# gaia_reader_leave_segment after each one.
#
# WHY grep NEEDS ITS OWN ARM. In `grep PATTERN FILE` the first operand is a
# pattern, not a path. Judging every token as a path would therefore deny `grep '.env' .gitignore`: a search of a
# committed file for a string that merely LOOKS like a dotenv name. That command
# is the reason grep sat outside the recognized-reader set until now, and the
# arm below is what lets it come in. It skips the pattern operand, and skips the
# values of the flags that carry one.
#
# The filter flags that SELECT which files a recursive search reads (--include,
# and ripgrep's --glob, --iglob and -g) are emitted too, because
# `rg -g '*.key' TOKEN` reads every key file as surely as naming one would, and
# the Grep tool arm already denies the same filter given as its `glob`. Their
# value is a glob rather than a path, so the predicate catches the literal
# shapes (`*.key`, `.env*`) and not every glob that could expand onto one; block-sensitive-read.sh's
# HONEST LIMITS names what gets through. The value is split on commas and
# each element judged alone, because the ugrep that Claude Code's own shell runs
# as `grep` reads it as a list (`-g '!*.md,*.key'` still searches key files). A
# comma inside a ripgrep brace glob splits into fragments that match nothing,
# the brace-glob pass the limits already name. An element with a leading `!` is
# dropped, and so is one with a leading `^`: ripgrep reads `!` as an EXCLUSION
# and ugrep reads both that way, so judging them would deny a search for
# steering clear of the class. GNU and BSD grep take both characters literally,
# which leaves a file whose name really begins with one unjudged on those two.
# The flags that only ever exclude (--exclude, --exclude-dir) stay discarded.
#
# The flag tables are the UNION of GNU grep's and ripgrep's, deliberately, and
# the union is safe ONLY because no discard-listed flag is value-less for either
# tool. That condition is the whole of it, so state what breaks without it: a
# discard-listed flag that takes no value for the tool actually invoked consumes
# the PATTERN as its value. The next token then becomes the first positional and
# is consumed as the pattern in turn, so the real file operand is never reached
# and the walk emits NOTHING. That is a silent allow, not the extra-operand
# over-deny a union is often assumed to degrade into, so a value-less collision
# fails the guard open in exactly the case it exists to catch.
#
# Collisions found that way are deliberately NOT discard-listed, such as -r (GNU
# --recursive, value-less; ripgrep --replace, value-taking) and the bare --color
# (optional-value for GNU, value-taking for ripgrep). They take a value only when
# the command word is rg (_GAIA_RO_RG_SHORT_VALUE and --color), and the pattern
# after one is then judged as text, since its letter case says nothing about a
# file. --colour is left as it is for both. --colors (plural, ripgrep-only) keeps
# its entry because no GNU spelling collides with it, and the --color=auto form is
# unaffected either way because the `=` split supplies its own value and never
# reaches for the next token.
#
# ADDING A FLAG: check it against BOTH tools first. Value-taking in both, or
# absent from one, is safe to discard-list. Value-less or optional-value for
# grep but value-taking for rg belongs in the rg-only set instead. Value-less or
# optional-value for rg belongs in neither: there it would consume the pattern.

# Readers whose every argument is judged. `awk`, `sed` and `perl` take a PROGRAM
# much as grep takes a pattern; it is still judged, since a sed script can name a
# file to read, but as text (_gaia_ro_plain_operands). The grep family is handled
# separately below.
_GAIA_RO_PLAIN_READERS='cat head tail sed xxd od hexdump strings nl less more diff cut tac paste awk perl source .'

# The grep family: pattern-first grammar, handled by _gaia_ro_grep_operands.
_GAIA_RO_GREP_READERS='grep egrep fgrep rgrep rg'

# gaia_reader_may_open <segment>: whether the operand walk could emit anything for
# the segment, which needs a reader as its command word or a `<`. It forks
# nothing, so a caller can skip a segment before paying for the walk. A word
# counts wherever it stands alone, so a yes is no proof. In the C locale a
# non-ASCII byte ends a word, which only makes more segments count.
_gaia_ro_reader_alternation="${_GAIA_RO_PLAIN_READERS//./\\.} $_GAIA_RO_GREP_READERS"
_gaia_ro_reader_pattern="(^|[^[:alnum:]_./-])(${_gaia_ro_reader_alternation// /|})([^[:alnum:]_./-]|\$)"
gaia_reader_may_open() {
  local LC_ALL=C
  case "$1" in *'<'*) return 0 ;; esac
  [[ "$1" =~ $_gaia_ro_reader_pattern ]]
}

# Short flags that take a value which is NOT a file to open (a pattern, a count,
# a type name, a replacement, or a file of patterns/globs grep reads itself but
# whose own content this walk does not treat as a candidate). The value is
# discarded.
_GAIA_RO_SHORT_DISCARD='emABCDdtf'

# Short flags that take a value for rg and none for some grep, so they count for
# rg alone, as the bare `--color` does.
_GAIA_RO_RG_SHORT_VALUE='ErTjM'
# Set by the dispatch for the grep-family walk.
_gaia_ro_is_rg=0

# Short and long flags whose value is a glob selecting the files a search reads.
# Each non-negated element of the value is emitted. Not a closed set of every
# way to select files: ripgrep's --type-add definitions and ugrep's extension
# filters select too, and block-sensitive-read.sh's HONEST LIMITS names them as open.
_GAIA_RO_SHORT_SELECT='g'
_GAIA_RO_LONG_SELECT='--include --glob --iglob'

# Long flags that take a value which is not a file to open (a pattern, a count,
# a type name, a replacement, or a file of patterns/globs grep reads itself but
# whose own content this walk does not treat as a candidate). Matched with or
# without `=`. --file supplies the pattern the same way -e/--regexp does, so a
# positional after it is still a file operand; --exclude-from and
# --ignore-file supply nothing, so a positional after either is still the
# pattern.
_GAIA_RO_LONG_DISCARD='--regexp --file --exclude-from --ignore-file --max-count --after-context --before-context --context --binary-files --devices --directories --label --exclude --exclude-dir --group-separator --colors --type --type-not --type-add --replace --pre --sort --sortr --context-separator --path-separator --field-match-separator --encoding --engine --dfa-size-limit --regex-size-limit --max-columns --max-depth --max-filesize --threads'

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

# The same, printed.
gaia_reader_strip_quotes() {
  gaia_reader_set_stripped "$1"
  printf '%s' "$GAIA_READER_STRIPPED"
}

_gaia_ro_in_list() {
  local needle="$1" list="$2" item
  for item in $list; do
    if [ "$item" = "$needle" ]; then return 0; fi
  done
  return 1
}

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

# Add one operand to GAIA_READER_OPERANDS, or to GAIA_READER_TEXT_OPERANDS when
# _gaia_ro_is_text is set. An empty token is dropped, so a caller never has to
# re-check for emptiness.
GAIA_READER_OPERANDS=()
GAIA_READER_TEXT_OPERANDS=()
_gaia_ro_is_text=0
_gaia_ro_emit() {
  gaia_reader_set_stripped "$1"
  [ -n "$GAIA_READER_STRIPPED" ] || return 0
  if [ "$_gaia_ro_is_text" -eq 1 ]; then
    GAIA_READER_TEXT_OPERANDS+=("$GAIA_READER_STRIPPED")
  else
    GAIA_READER_OPERANDS+=("$GAIA_READER_STRIPPED")
  fi
}

_gaia_ro_assignment_pattern='^[A-Za-z_][A-Za-z0-9_]*='

# Emit one operand, and again without its quoting when it is a path quoted in
# part (`"$directory"/".env"`). Text, a piece of a longer quoted string, a flag
# and a `name="value"` setting are no such path, so they are emitted as written
# alone. The caller passes each token to _gaia_ro_track_quotes first.
_gaia_ro_emit_path() {
  _gaia_ro_emit "$1"
  [ "$_gaia_ro_in_quoted_string$_gaia_ro_is_text" = 00 ] || return 0
  case "$1" in
    -*) ;;
    *[\"\']*) [[ "$1" =~ $_gaia_ro_assignment_pattern ]] || _gaia_ro_emit "$_gaia_ro_unquoted" ;;
  esac
}

# A redirect token, alone or glued to its target. A write (`>`, `>>`, `>|`,
# `&>`, `2>`) names a file the command writes; a here-string (`<<<`) or a
# heredoc delimiter (`<<`, `<<-`) is text on stdin, no file at all. A
# read-write (`<>`) opens its target for reading, so the target is judged. A
# plain read (`<`) matches none of these, so its target stays an operand.
_gaia_ro_write_redirect_pattern='^([0-9]+|&)?>(>|\|)?(.*)$'
_gaia_ro_read_write_redirect_pattern='^[0-9]*<>(.*)$'
_gaia_ro_stdin_text_pattern='^[0-9]*<<(<|-)?(.*)$'
_gaia_ro_redirect_pending=''
# Set when the token taken is stdin text that leaves its quote open, so the
# tokens up to the closing quote are text too.
_gaia_ro_stdin_text_runs_on=0

# Take one token of a reader's operand walk if it is a redirect or the target
# of one; return 1 to leave it to the walk. A write or read-write target is
# judged by path; stdin text is not judged. Pass the token to
# _gaia_ro_track_quotes first, and reset _gaia_ro_redirect_pending before each
# walk.
_gaia_ro_take_redirect() {
  local token="$1" kind target
  _gaia_ro_stdin_text_runs_on=0
  if [ -n "$_gaia_ro_redirect_pending" ]; then
    kind=$_gaia_ro_redirect_pending target=$token
    _gaia_ro_redirect_pending=''
  elif [[ "$token" =~ $_gaia_ro_write_redirect_pattern ]]; then
    kind='write' target=${BASH_REMATCH[3]}
  elif [[ "$token" =~ $_gaia_ro_read_write_redirect_pattern ]]; then
    kind='read-write' target=${BASH_REMATCH[1]}
  elif [[ "$token" =~ $_gaia_ro_stdin_text_pattern ]]; then
    kind='text' target=${BASH_REMATCH[2]}
  else
    return 1
  fi
  if [ -z "$target" ]; then
    _gaia_ro_redirect_pending=$kind
  elif [ "$kind" != 'text' ]; then
    _gaia_ro_emit "$target"
  else
    # The shell ends a stdin word at the next redirect (`<<<x<.env` reads
    # .env), so the walk reads on from there.
    case "$target" in
      *[\<\>]*)
        target=${target#"${target%%[<>]*}"}
        _gaia_ro_take_redirect "$target" || _gaia_ro_emit "${target#<}"
        ;;
    esac
    # Set after the call above, which resets it.
    if [ -n "$_gaia_ro_open_quote" ]; then _gaia_ro_stdin_text_runs_on=1; fi
  fi
  return 0
}

# Emit each element of a select flag's comma-separated glob list, skipping the
# negated ones.
_gaia_ro_emit_select() {
  local glob_element
  gaia_reader_set_stripped "$1"
  gaia_safe_read_fields "$GAIA_READER_STRIPPED" ',' || return 1
  # An empty array expands as unbound under bash 3.2 with set -u.
  for glob_element in ${GAIA_SAFE_FIELDS[@]+"${GAIA_SAFE_FIELDS[@]}"}; do
    case "$glob_element" in
      '!'* | '^'*) ;;
      *) _gaia_ro_emit "$glob_element" ;;
    esac
  done
}

# Emit the file operands of a grep-family invocation. Arguments are the tokens
# AFTER the command word.
_gaia_ro_grep_operands() {
  local tokens=("$@")
  # bash 3.2 copies a caller's own arguments at every call it makes, so with a
  # call for each word the time grows with the square of their number.
  set --
  local token_count=${#tokens[@]}
  local i=0
  # pending is the disposition of a value the previous flag expects in the NEXT
  # token: "select" to emit it unless negated, "discard" to drop it, empty for
  # neither.
  local pending=''
  # Set once -e/-f/--regexp/--file has supplied the pattern, which is what makes
  # the first positional operand a FILE rather than the pattern.
  local pattern_flagged=1
  local pattern_taken=1
  local end_of_flags=1
  local token name flag_value rest flag_character j
  # A quoted pattern or here-string holding a blank is split over several tokens,
  # and each continuation is text, never a path. Set while such a quote is open.
  local pattern_quoted=0
  # Set once an rg-only flag has taken the next word as its value, so the pattern
  # that follows is judged as text. A glued value (`-j4`) does not set it.
  local pattern_as_text=0

  _gaia_ro_redirect_pending=''
  _gaia_ro_open_quote=''
  while [ "$i" -lt "$token_count" ]; do
    token="${tokens[$i]}"
    i=$((i + 1))
    # Whatever a continuation reads as (a redirect, a flag's glob, a file) is
    # judged as written.
    _gaia_ro_is_text=$pattern_quoted
    _gaia_ro_track_quotes "$token"
    [ -n "$_gaia_ro_open_quote" ] || pattern_quoted=0

    # The shell takes a redirect before grep sees any argument, so it never
    # fills a flag's value or the pattern's place.
    if _gaia_ro_take_redirect "$token"; then
      [ "$_gaia_ro_stdin_text_runs_on" -eq 0 ] || pattern_quoted=1
      continue
    fi

    if [ -n "$pending" ]; then
      if [ "$pending" = 'select' ]; then _gaia_ro_emit_select "$token" || return 1; fi
      # An rg-only flag's value outside the pattern's place is judged as text.
      if [ "$pending" = 'rg_value' ]; then
        if [ "$pattern_flagged" -eq 0 ] || [ "$pattern_taken" -eq 0 ]; then
          _gaia_ro_is_text=1
          _gaia_ro_emit "$token"
        fi
        pattern_as_text=1
      fi
      if [ "$pending" != 'select' ] && [ -n "$_gaia_ro_open_quote" ]; then pattern_quoted=1; fi
      pending=''
      continue
    fi

    if [ "$end_of_flags" -ne 0 ] && [ "$token" = '--' ]; then
      end_of_flags=0
      continue
    fi

    if [ "$end_of_flags" -ne 0 ] && [ "${token#--}" != "$token" ]; then
      name="${token%%=*}"
      flag_value=''
      if [ "$name" != "$token" ]; then flag_value="${token#*=}"; fi
      if _gaia_ro_in_list "$name" "$_GAIA_RO_LONG_SELECT"; then
        if [ -n "$flag_value" ]; then
          _gaia_ro_emit_select "$flag_value" || return 1
        else
          pending='select'
        fi
      elif _gaia_ro_in_list "$name" "$_GAIA_RO_LONG_DISCARD"; then
        if [ "$name" = '--regexp' ] || [ "$name" = '--file' ]; then pattern_flagged=0; fi
        if [ -z "$flag_value" ]; then pending='discard'; fi
        [ -z "$_gaia_ro_open_quote" ] || pattern_quoted=1
      elif [ "$_gaia_ro_is_rg" -eq 1 ] && [ "$token" = '--color' ]; then
        pending='rg_value'
      fi
      continue
    fi

    if [ "$end_of_flags" -ne 0 ] && [ "${token#-}" != "$token" ] && [ "$token" != '-' ]; then
      j=1
      while [ "$j" -lt "${#token}" ]; do
        flag_character="${token:$j:1}"
        rest="${token:$((j + 1))}"
        if [ "$_GAIA_RO_SHORT_SELECT" != "${_GAIA_RO_SHORT_SELECT/$flag_character/}" ]; then
          if [ -n "$rest" ]; then
            _gaia_ro_emit_select "$rest" || return 1
          else
            pending='select'
          fi
          break
        fi
        if [ "$_GAIA_RO_SHORT_DISCARD" != "${_GAIA_RO_SHORT_DISCARD/$flag_character/}" ]; then
          if [ "$flag_character" = 'e' ] || [ "$flag_character" = 'f' ]; then pattern_flagged=0; fi
          if [ -z "$rest" ]; then pending='discard'; fi
          [ -z "$_gaia_ro_open_quote" ] || pattern_quoted=1
          break
        fi
        if [ "$_gaia_ro_is_rg" -eq 1 ] && [ "$_GAIA_RO_RG_SHORT_VALUE" != "${_GAIA_RO_RG_SHORT_VALUE/$flag_character/}" ]; then
          if [ -z "$rest" ]; then pending='rg_value'; fi
          break
        fi
        j=$((j + 1))
      done
      continue
    fi

    # A positional operand. The first one is the pattern unless a flag already
    # supplied it.
    if [ "$pattern_flagged" -ne 0 ] && [ "$pattern_taken" -ne 0 ]; then
      pattern_taken=0
      [ -z "$_gaia_ro_open_quote" ] || pattern_quoted=1
      if [ "$pattern_as_text" -eq 1 ]; then
        _gaia_ro_is_text=1
        _gaia_ro_emit "$token"
      fi
      continue
    fi
    _gaia_ro_emit_path "$token"
  done
  _gaia_ro_is_text=0
  return 0
}

# Strip leading NAME=value assignments and shell reserved words (a loop or
# conditional keyword, a group's `{`, a `!`, `time` with or without its `-p`)
# so the real command word is exposed: `do cat FILE` runs cat as surely as
# `cat FILE` does. Fills GAIA_READER_TOKENS with the blank-separated words left.
_gaia_ro_prefix_pattern='^[[:space:]]*(([A-Za-z_][A-Za-z0-9_]*=[^[:space:]]*|if|elif|while|until|do|then|else|time([[:space:]]+-p)?|\{|!)[[:space:]]+)*'
GAIA_READER_TOKENS=()
gaia_reader_read_tokens() {
  local segment_command="$1"
  if [[ "$1" =~ $_gaia_ro_prefix_pattern ]]; then segment_command=${1:${#BASH_REMATCH[0]}}; fi
  gaia_safe_read_words "$segment_command" || return 1
  GAIA_READER_TOKENS=(${GAIA_SAFE_WORDS[@]+"${GAIA_SAFE_WORDS[@]}"})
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

# Prints the full command text with the body of each data-only heredoc masked,
# for the caller to split into segments afterwards. The decision of which body
# is data belongs to gaia_verb_arm_view (lib/verb-arming-walk.sh's header lists
# the conditions; this guard alone passes its `parameter-destination` opt-in)
# and, for a commit or PR message heredoc, to gaia_message_heredoc_view
# (lib/message-heredoc.sh's header states the shapes);
# this function only asks them. Where either abstains, the body stays judged,
# the direction that fails closed. A missing library
# degrades the same way; a non-zero return from gaia_verb_arm_view is returned
# so the caller can deny.
#
# HONEST LIMIT. A body is data only as to what it is handed to: a quoted cat
# heredoc that WRITES a script holding a dump or a dotenv read, with a later
# line that runs that script, is allowed here, since the body is masked as
# data and the run is a separate command naming only the script's path. The
# same goes for a subprocess that reads the body back.
gaia_reader_drop_data_heredoc_bodies() {
  local command_text="$1"
  local library_directory="${BASH_SOURCE[0]%/*}"
  [ "$library_directory" != "${BASH_SOURCE[0]}" ] || library_directory=.

  case "$command_text" in
    *'<<'*) ;;
    *)
      printf '%s\n' "$command_text"
      return 0
      ;;
  esac
  if ! type gaia_message_heredoc_view >/dev/null 2>&1; then
    # shellcheck source=/dev/null
    [ -f "$library_directory/message-heredoc.sh" ] && . "$library_directory/message-heredoc.sh" 2>/dev/null
  fi
  if type gaia_message_heredoc_view >/dev/null 2>&1; then
    gaia_message_heredoc_view "$command_text"
    command_text="$GAIA_MESSAGE_HEREDOC_VIEW"
  fi
  if ! type gaia_verb_arm_view >/dev/null 2>&1; then
    # shellcheck source=/dev/null
    [ -f "$library_directory/verb-arming-walk.sh" ] && . "$library_directory/verb-arming-walk.sh" 2>/dev/null
  fi
  if ! type gaia_verb_arm_view >/dev/null 2>&1; then
    printf '%s\n' "$command_text"
    return 0
  fi
  gaia_verb_arm_view "$command_text" parameter-destination || return 1
  printf '%s\n' "$GAIA_VERB_ARM_VIEW"
}

# Dispatch on a token list whose first element is the command word.
_gaia_ro_dispatch() {
  local tokens=("$@")
  local command_word
  # As in _gaia_ro_grep_operands.
  set --

  [ "${#tokens[@]}" -gt 0 ] || return 0
  gaia_reader_set_stripped "${tokens[0]}"
  command_word=$GAIA_READER_STRIPPED

  if _gaia_ro_in_list "$command_word" "$_GAIA_RO_GREP_READERS"; then
    _gaia_ro_is_rg=0
    [ "$command_word" != rg ] || _gaia_ro_is_rg=1
    _gaia_ro_grep_operands "${tokens[@]:1}" || return 1
  elif _gaia_ro_in_list "$command_word" "$_GAIA_RO_PLAIN_READERS"; then
    _gaia_ro_plain_operands "$command_word" "${tokens[@]:1}"
  fi
  return 0
}

gaia_reader_operands() {
  GAIA_READER_OPERANDS=()
  GAIA_READER_TEXT_OPERANDS=()
  gaia_reader_read_tokens "$1" || return 1
  _gaia_ro_dispatch ${GAIA_READER_TOKENS[@]+"${GAIA_READER_TOKENS[@]}"} || return 1
  _gaia_ro_redirect_operand "$1"
}
