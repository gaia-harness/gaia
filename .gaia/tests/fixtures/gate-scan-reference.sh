# shellcheck shell=bash
# shellcheck disable=SC2034,SC2206,SC2207 # frozen code, kept byte-for-byte apart from the old_ prefix
#
# Frozen reference for .gaia/tests/hooks/gate-scan-equivalence.bats: the
# gate's word readings as they were before their rewrite for speed, each
# function renamed with an old_ prefix and calling only the old_ copies and
# gaia_safe_read_lines. The suite feeds the live and frozen functions the same
# inputs and fails on any difference in their output, so the rewrite is held to
# what the gate read before. Never edit a function body here: a reference that
# follows the live code proves nothing. Delete the file with the suite once the
# readings change on purpose.
#
# Maintainer-only: .gaia/tests is release-excluded wholesale.

# old_gaia_autonomy_assignment_words <text>: the split the assigned-values
# reading ran inline, into GAIA_SAFE_WORDS.
old_gaia_autonomy_assignment_words() {
  local text="$1" separators=$'\n;&|()`<>'
  old_gaia_safe_read_words "${text//[$separators]/ }"
}

old_shell_scan() {
  local scanned_text i=0 character open_quote='' word='' inword=0 want=0
  local line_number line_count text_length line_bare
  local -a scan_lines bare_lines=()
  SCAN_WORDS=()
  SCAN_TARGETS=''
  SCAN_BARE=''
  SCAN_SOUND=1
  gaia_safe_read_lines "$1" || {
    SCAN_SOUND=0
    return 0
  }
  scan_lines=(${GAIA_SAFE_LINES[@]+"${GAIA_SAFE_LINES[@]}"})
  line_count=${#scan_lines[@]}
  for ((line_number = 0; line_number < line_count; line_number++)); do
  scanned_text="${scan_lines[line_number]}"
  [ "$line_number" -eq "$((line_count - 1))" ] || scanned_text="$scanned_text"$'\n'
  text_length=${#scanned_text}
  i=0
  line_bare=''
  while [ "$i" -lt "$text_length" ] || { [ "$i" -eq "$text_length" ] && [ "$line_number" -eq "$((line_count - 1))" ]; }; do
    character="${scanned_text:i:1}"
    if [ -n "$open_quote" ] && [ "$i" -lt "$text_length" ]; then
      if [ "$character" = "$open_quote" ]; then
        open_quote=''
      elif [ "$open_quote" = '"' ] && [ "$character" = "\\" ]; then
        i=$((i + 1))
        word="$word${scanned_text:i:1}"
      else
        if [ "$open_quote" = '"' ]; then
          case "$character" in
            '`') SCAN_SOUND=0 ;;
            '$') [ "${scanned_text:i+1:1}" != '(' ] || SCAN_SOUND=0 ;;
          esac
        fi
        word="$word$character"
      fi
      i=$((i + 1))
      continue
    fi
    case "$character" in
      "'" | '"')
        open_quote="$character"
        inword=1
        line_bare="${line_bare}Q"
        ;;
      "\\")
        i=$((i + 1))
        word="$word${scanned_text:i:1}"
        inword=1
        line_bare="$line_bare$character${scanned_text:i:1}"
        ;;
      '' | ' ' | $'\t' | $'\n' | ';' | '&' | '|' | '(' | ')' | '`' | '>')
        # The end of the text, or a character that ends the word in hand.
        if [ "$inword" -eq 1 ]; then
          if [ "$want" -eq 1 ]; then
            SCAN_TARGETS="$SCAN_TARGETS$word"$'\n'
            want=0
            # A target built from a variable, a substitution or a glob can
            # land on a path the command names elsewhere.
            case "$word" in
              *'$'* | *'*'* | *'?'* | *'['* | *'`'*) SCAN_SOUND=0 ;;
            esac
          elif [ "$character" = '>' ] && [[ "$word" =~ ^[0-9]+$ ]]; then
            : # the descriptor number of a redirect such as 2>, not a word
          else
            SCAN_WORDS[${#SCAN_WORDS[@]}]="$word"
          fi
        fi
        word=''
        inword=0
        line_bare="$line_bare$character"
        if [ "$character" = '>' ]; then
          case "${scanned_text:i+1:1}" in
            '>' | '|')
              i=$((i + 1))
              line_bare="$line_bare${scanned_text:i:1}"
              ;;
          esac
          if [ "${scanned_text:i+1:1}" = '&' ]; then
            i=$((i + 1))
            line_bare="$line_bare&"
            case "${scanned_text:i+1:1}" in
              [0-9-]) ;;
              *) want=1 ;;
            esac
          elif [ "${scanned_text:i+1:1}" != '(' ]; then
            want=1
          fi
        fi
        ;;
      '#')
        if [ "$inword" -eq 1 ]; then
          word="$word$character"
          line_bare="$line_bare$character"
        else
          # A comment runs to the end of the line; its apostrophes are not
          # quotes. The newline itself is read next, as a separator.
          while [ "$((i + 1))" -lt "$text_length" ] && [ "${scanned_text:i+1:1}" != $'\n' ]; do
            i=$((i + 1))
          done
        fi
        ;;
      '<')
        # `<<<` is a here-string; a bare `<<` opens a heredoc.
        if [ "${scanned_text:i+1:2}" = '<<' ]; then
          i=$((i + 2))
          word="$word<<"
          line_bare="$line_bare<<"
        elif [ "${scanned_text:i+1:1}" = '<' ]; then
          SCAN_SOUND=0
        fi
        word="$word$character"
        inword=1
        line_bare="$line_bare$character"
        ;;
      *)
        word="$word$character"
        inword=1
        line_bare="$line_bare$character"
        ;;
    esac
    i=$((i + 1))
  done
  bare_lines[line_number]="$line_bare"
  done
  # Joined once: on bash 3.2 each append copies the whole string, so appending
  # every character to SCAN_BARE made the walk quadratic in the text.
  local IFS=''
  SCAN_BARE=${bare_lines[*]+"${bare_lines[*]}"}
  [ -z "$open_quote" ] || SCAN_SOUND=0
  return 0
}

old_gaia_safe_read_words() {
  local IFS=$' \t\n' line="${1%%$'\n'*}" glob_was_off=0
  case $- in *f*) glob_was_off=1 ;; esac
  set -f
  # shellcheck disable=SC2206 # split at blanks on purpose, globbing off
  GAIA_SAFE_WORDS=($line)
  [ "$glob_was_off" -eq 1 ] || set +f
}

old_gaia_write_target_strip_quotes() {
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
old_gaia_write_target_join_quoted() {
  local words=("$@") total=$# start=0 stop current quote word position character previous
  local final_quote="$GAIA_WRITE_TARGET_QUOTE"
  GAIA_WRITE_TARGET_JOINED=()
  while [ "$start" -lt "$total" ]; do
    current=""
    quote=""
    [ "$start" -eq 0 ] && quote="$GAIA_WRITE_TARGET_QUOTE"
    stop=$start
    while [ "$stop" -lt "$total" ]; do
      word="${words[$stop]}"
      current="${current:+$current }$word"
      # Only a quote character changes the quote state: skip the walk without one.
      position=${#word}
      case "$word" in *[\"\']*) position=0 ;; esac
      while [ "$position" -lt "${#word}" ]; do
        character="${word:$position:1}"
        if [ -z "$quote" ]; then
          previous=""
          [ "$position" -gt 0 ] && previous="${word:$((position - 1)):1}"
          if [ "$position" -eq 0 ] || [ "$previous" = "=" ] || [ "$previous" = ">" ]; then
            case "$character" in
              \" | \') quote="$character" ;;
            esac
          fi
        elif [ "$character" = "$quote" ]; then
          quote=""
        fi
        position=$((position + 1))
      done
      [ -z "$quote" ] && break
      stop=$((stop + 1))
    done
    final_quote="$quote"
    if [ -n "$quote" ] && [ "$GAIA_WRITE_TARGET_CARRY" = 1 ]; then
      GAIA_WRITE_TARGET_JOINED+=("$current")
      start=$total
    elif [ -n "$quote" ]; then
      GAIA_WRITE_TARGET_JOINED+=("${words[$start]}")
      start=$((start + 1))
    else
      GAIA_WRITE_TARGET_JOINED+=("$current")
      start=$((stop + 1))
    fi
  done
  GAIA_WRITE_TARGET_QUOTE="$final_quote"
}

# Return 0 when a token ends a statement, so a walk over the words after cp, mv,
# tee, sponge or sed stops there. A separator glued to a word is already split
# off as a ';' by the tokenizer; this covers one that stands alone and a
# trailing comment.
old_gaia_write_target_ends_statement() {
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
old_gaia_write_target_tokenize_line() {
  local line_tokens word bare
  [ "$GAIA_WRITE_TARGET_CARRY" = 1 ] || GAIA_WRITE_TARGET_QUOTE=""
  old_gaia_safe_read_words "$1" || GAIA_WRITE_TARGET_UNREAD=1
  line_tokens=(${GAIA_SAFE_WORDS[@]+"${GAIA_SAFE_WORDS[@]}"})
  old_gaia_write_target_join_quoted ${line_tokens[@]+"${line_tokens[@]}"}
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
      tokens+=("$word")
    else
      tokens+=("$bare" ';')
    fi
  done
  [ -n "$GAIA_WRITE_TARGET_QUOTE" ] || tokens+=(';')
}

# Tokenize every line, not just the first: a write vector on line 2+ of a
# multi-line command (heredoc body, &&-joined block, newline-separated
# statements) must still be inspected. A trailing backslash continues the
# statement, so its line joins the next one before the ';' can end a walk short
# of a destination on the continuation. Fills the caller's tokens array.
old_gaia_write_target_tokenize_command() {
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
    old_gaia_write_target_tokenize_line "$line"
  done
  [ -z "$continued" ] || old_gaia_write_target_tokenize_line "$continued"
}

# Return 0 when a recognised write shape in the command line names a target the
# predicate function accepts (called with the raw token), or when the command
# could not be read; return 1 otherwise.
old_gaia_bash_command_writes_target() {
  local command_line="$1" predicate="$2"
  local tokens=() token_count i j token next target
  local following_token destination has_i found shape

  [ -n "${GAIA_WRITE_IN_PLACE_PROGRAMS:-}" ] && [ -n "${GAIA_WRITE_OPERAND_PROGRAMS:-}" ] || return 0
  local in_place="^($GAIA_WRITE_IN_PLACE_PROGRAMS)\$" operand="^($GAIA_WRITE_OPERAND_PROGRAMS)\$"
  GAIA_WRITE_TARGET_CARRY=1
  GAIA_WRITE_TARGET_QUOTE=""
  GAIA_WRITE_TARGET_UNREAD=0
  old_gaia_write_target_tokenize_command "$command_line"
  [ "$GAIA_WRITE_TARGET_UNREAD" -eq 0 ] || return 0
  if [ -n "$GAIA_WRITE_TARGET_QUOTE" ]; then
    GAIA_WRITE_TARGET_CARRY=0
    tokens=()
    old_gaia_write_target_tokenize_command "$command_line"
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
          old_gaia_write_target_ends_statement "$following_token" && break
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
          old_gaia_write_target_ends_statement "$following_token" && break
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
          old_gaia_write_target_ends_statement "$following_token" && break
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

    i=$((i + 1))
  done

  return 1
}
