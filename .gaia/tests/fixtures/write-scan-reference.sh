# shellcheck shell=bash
# shellcheck disable=SC2034,SC2206,SC2207 # frozen code, kept as it was apart from the old_ names
#
# Frozen reference for .gaia/tests/hooks/write-scan-equivalence.bats: the shell
# readings the attended write guards run (shell_scan, the write-target
# tokenizer and walk, gaia_safe_read_words, runs_guarded_script and the segment
# split it walks) as they were before their rewrite for speed. Each function
# carries an old_ prefix and calls only the old_ copies and the live helpers the
# rewrite left alone; old_gaia_safe_read_segments holds the split that stood
# inline in runs_guarded_script. The suite feeds the live and frozen functions
# the same inputs and fails on any difference in their output, so the rewrite is
# held to what the guards read before. Never edit a function body here: a
# reference that follows the live code proves nothing. Delete the file with the
# suite once the readings change on purpose.
#
# Maintainer-only: .gaia/tests is release-excluded wholesale.

old_gaia_safe_read_words() {
  local IFS=$' \t\n' line="${1%%$'\n'*}" glob_was_off=0
  case $- in *f*) glob_was_off=1 ;; esac
  set -f
  # shellcheck disable=SC2206 # split at blanks on purpose, globbing off
  GAIA_SAFE_WORDS=($line)
  [ "$glob_was_off" -eq 1 ] || set +f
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

old_gaia_write_target_tokenize_line() {
  local line_tokens word bare
  [ "$GAIA_WRITE_TARGET_CARRY" = 1 ] || GAIA_WRITE_TARGET_QUOTE=""
  old_gaia_safe_read_words "$1"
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

old_gaia_write_target_tokenize_command() {
  local line continued=""
  local -a command_lines
  gaia_safe_read_lines "$1"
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

old_gaia_bash_command_writes_target() {
  local command_line="$1" predicate="$2"
  local tokens=() token_count i j token next target
  local following_token destination has_i found shape

  [ -n "${GAIA_WRITE_IN_PLACE_PROGRAMS:-}" ] && [ -n "${GAIA_WRITE_OPERAND_PROGRAMS:-}" ] || return 0
  type gaia_safe_read_lines >/dev/null 2>&1 || return 0
  local in_place="^($GAIA_WRITE_IN_PLACE_PROGRAMS)\$" operand="^($GAIA_WRITE_OPERAND_PROGRAMS)\$"
  GAIA_WRITE_TARGET_CARRY=1
  GAIA_WRITE_TARGET_QUOTE=""
  old_gaia_write_target_tokenize_command "$command_line"
  if [ -n "$GAIA_WRITE_TARGET_QUOTE" ]; then
    GAIA_WRITE_TARGET_CARRY=0
    tokens=()
    old_gaia_write_target_tokenize_command "$command_line"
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

    i=$((i + 1))
  done

  return 1
}

old_gaia_safe_read_segments() {
  local segments command_line="$1"
  segments="${command_line//\$\(/$'\n'}"
  segments="${segments//[;&|\`()]/$'\n'}"
  gaia_safe_read_lines "$segments"
}

old_runs_guarded_script() {
  local command_line="$1" matcher="${2:-guarded_script_kind}" segments segment words word_index count word
  local -a segment_lines
  if [ "$matcher" = guarded_script_kind ] || [ "$matcher" = context_writer_execute_matcher ] || [ "$matcher" = context_writer_source_matcher ]; then
    case "$matcher" in
      guarded_script_kind)
        case "$command_line" in
          *audit-loop-grant.sh* | *state-reaper*) ;;
          *) return 1 ;;
        esac
        ;;
      *)
        case "$command_line" in
          *gaia-statusline.sh* | *context-reading.sh* | *context-checkpoint-lib.sh* | *context-any-age-lib.sh* | *gaia-next-handoff-lib.sh* | *rate-limits-lib.sh* | *usage.sh*) ;;
          *) return 1 ;;
        esac
        ;;
    esac
    # A heredoc body the walker proves is data (a `cat` or `tee` into a file)
    # is text, not commands; its lines would otherwise each read as a segment.
    # A missing walker or an abstention leaves the body judged.
    case "$command_line" in
      *'<<'*)
        if ! type gaia_verb_arm_view >/dev/null 2>&1; then
          # shellcheck source=verb-arming-walk.sh
          [ -f "${BASH_SOURCE[0]%/*}/verb-arming-walk.sh" ] && . "${BASH_SOURCE[0]%/*}/verb-arming-walk.sh" 2>/dev/null
        fi
        if type gaia_verb_arm_view >/dev/null 2>&1 && gaia_verb_arm_view "$command_line"; then
          command_line="$GAIA_VERB_ARM_VIEW"
        fi
        ;;
    esac
  fi
  segments="${command_line//\$\(/$'\n'}"
  segments="${segments//[;&|\`()]/$'\n'}"
  gaia_safe_read_lines "$segments" || return 0
  segment_lines=(${GAIA_SAFE_LINES[@]+"${GAIA_SAFE_LINES[@]}"})
  for segment in ${segment_lines[@]+"${segment_lines[@]}"}; do
    old_gaia_safe_read_words "$segment" || return 0
    words=(${GAIA_SAFE_WORDS[@]+"${GAIA_SAFE_WORDS[@]}"})
    count=${#words[@]}
    [ "$count" -gt 0 ] || continue
    word_index=0
    while [ "$word_index" -lt "$count" ]; do
      word="${words[$word_index]//\"/}"
      word="${word//\'/}"
      words[word_index]="$word"
      word_index=$((word_index + 1))
    done
    words_run_guarded_script "$matcher" && return 0

    old_shell_scan "$segment"
    words=()
    count=${#SCAN_WORDS[@]}
    word_index=0
    while [ "$word_index" -lt "$count" ]; do
      words[word_index]="${SCAN_WORDS[$word_index]}"
      word_index=$((word_index + 1))
    done
    [ "$count" -gt 0 ] || continue
    words_run_guarded_script "$matcher" && return 0
  done
  return 1
}
