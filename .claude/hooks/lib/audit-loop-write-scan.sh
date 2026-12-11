#!/usr/bin/env bash
# shellcheck shell=bash
#
# The shell reading block-audit-loop-write.sh and its class libraries share:
# the physical path resolution of the edit-tool arm, the quote-aware command
# reading, the write-spelling predicates, and the walker that decides whether a
# simple command executes a guarded script. Sourced by that guard before its
# class libraries; rate-limits-guard.sh calls these functions, and the walker
# here calls hook-only-scripts-guard.sh's guarded_script_kind by name. It is
# not a hook and carries no registration. Every read here goes through
# safe-read.sh, and the programs the write patterns arm through a later word
# come from write-programs.sh; both are sourced below, and a reading whose
# helper did not load reports a write.
#
# Bash 3.2 compatible.

# Never trust safe-read functions inherited from the environment: a stand-in
# that reads nothing would pass for the real one. Drop them first, so a failed
# load leaves none and the caller reports it. declare -F, not compgen, which
# bash builds without programmable completion lack.
for _audit_loop_function_name in $(declare -F); do
  case "$_audit_loop_function_name" in
    gaia_safe_read_*) unset -f "$_audit_loop_function_name" ;;
  esac
done
unset _audit_loop_function_name
# shellcheck source=safe-read.sh
. "${BASH_SOURCE[0]%/*}/safe-read.sh" 2>/dev/null
# shellcheck source=write-programs.sh
# Never trust sets inherited from the environment: a preset value would
# narrow every detector. Unset first, so a failed load leaves them empty.
unset GAIA_WRITE_IN_PLACE_PROGRAMS GAIA_WRITE_INTERPRETER_PROGRAMS GAIA_WRITE_OPERAND_PROGRAMS
. "${BASH_SOURCE[0]%/*}/write-programs.sh" 2>/dev/null

# physical_path <path> <base-dir>: print the physically resolved absolute path.
# Walks the segments; while each prefix exists as a directory it is entered with
# `pwd -P` (symlinks and `..` resolved by the filesystem), and once a segment is
# missing the rest is joined lexically with `..` collapsed.
physical_path() {
  local input_path="$1" base="$2" current_path path_component lexical=0 rest hops=0 target
  case "$input_path" in
    /*) ;;
    *) input_path="$base/$input_path" ;;
  esac
  current_path=/
  rest="${input_path#/}"
  while [ -n "$rest" ]; do
    case "$rest" in
      */*)
        path_component="${rest%%/*}"
        rest="${rest#*/}"
        ;;
      *)
        path_component="$rest"
        rest=''
        ;;
    esac
    case "$path_component" in
      '' | .) continue ;;
      ..)
        if [ "$lexical" -eq 1 ]; then
          current_path="${current_path%/*}"
          [ -n "$current_path" ] || current_path=/
        else
          current_path=$( (cd "${current_path%/}/.." 2>/dev/null && pwd -P) ) || current_path=/
        fi
        continue
        ;;
    esac
    if [ "$lexical" -eq 0 ] && [ -d "${current_path%/}/$path_component" ]; then
      current_path=$( (cd "${current_path%/}/$path_component" 2>/dev/null && pwd -P) ) || { lexical=1; current_path="${current_path%/}/$path_component"; }
    else
      # A final component that is itself a symlink (a file link into the
      # directory): follow it, a bounded number of hops.
      if [ "$lexical" -eq 0 ] && [ -z "$rest" ] && [ -L "${current_path%/}/$path_component" ] && [ "$hops" -lt 8 ]; then
        hops=$((hops + 1))
        target=$(readlink "${current_path%/}/$path_component" 2>/dev/null) || target=''
        if [ -n "$target" ]; then
          physical_path "$target" "$current_path"
          return 0
        fi
      fi
      lexical=1
      current_path="${current_path%/}/$path_component"
    fi
  done
  printf '%s' "$current_path"
}

# has_write_verb <text>: rc 0 when the text carries a write, move or delete
# verb, or when write-programs.sh's sets did not load.
has_write_verb() {
  local verbs_re sedi_re interpreter_re
  [ -n "${GAIA_WRITE_IN_PLACE_PROGRAMS:-}" ] && [ -n "${GAIA_WRITE_INTERPRETER_PROGRAMS:-}" ] || return 0
  verbs_re='(^|[[:space:];&|(`/])(rm|mv|cp|tee|ln|install|dd|touch|truncate|chmod|rsync|unlink|shred)([[:space:]]|$)'
  sedi_re='(^|[[:space:];&|(`/])('"$GAIA_WRITE_IN_PLACE_PROGRAMS"')[[:space:]]+(-[a-zA-Z]*i|--in-place)'
  interpreter_re='(^|[[:space:];&|(`/])('"$GAIA_WRITE_INTERPRETER_PROGRAMS"')[[:space:]]+-[a-zA-Z]*[ce]'
  [[ "$1" =~ $verbs_re ]] && return 0
  [[ "$1" =~ $sedi_re ]] && return 0
  [[ "$1" =~ $interpreter_re ]] && return 0
  return 1
}

# has_write_spelling <command>: rc 0 when the command carries a write, move or
# delete spelling anywhere, quoted text included. The fallback reading. Also
# rc 0 when the scrub cannot run (no sed, or a read safe-read.sh reports
# unread).
has_write_spelling() {
  local scrub

  # Drop redirects that cannot write a guarded path: descriptor duplication
  # (2>&1, >&2) and a redirect to /dev/null. The input carries a final `.`
  # line the scrub never touches, so output without it is a sed that exited 0
  # without reading to the end, told apart from a scrub that rightly removed
  # everything.
  gaia_safe_read_pipe "$1"$'\n.' sed -E 's/[0-9]*>&[0-9-]+//g; s/[0-9&]*>>?[[:space:]]*\/dev\/null//g' || return 0
  scrub="$GAIA_SAFE_OUTPUT"
  case "$scrub" in
    *$'\n.') scrub=${scrub%$'\n.'} ;;
    *) return 0 ;;
  esac

  # A redirect to anything else.
  case "$scrub" in
    *'>'*) return 0 ;;
  esac
  has_write_verb "$scrub"
}

# shell_scan <text>: read the text the way the shell groups it, as far as this
# guard needs. Sets
#   SCAN_WORDS    the words, quotes removed: single and double quotes group, a
#                 backslash outside single quotes escapes the next character,
#                 unquoted blanks, newlines and ; & | ( ) ` end a word, and a
#                 redirect target is not a word
#   SCAN_TARGETS  each `>`, `>>`, `>|` or `>&` redirect target, one per line;
#                 a descriptor duplication (2>&1, >&-) and a process
#                 substitution `>(` have none
#   SCAN_BARE     the text outside quotes and comments, each quoted span as
#                 one Q
#   SCAN_SOUND    0 when the text ends inside a quote, holds a heredoc, has a
#                 command substitution or backtick inside double quotes, or
#                 has a redirect target holding `$`, a backtick or a glob
# An unquoted `#` that starts a word opens a comment to the end of the line.
# A heredoc body is unquoted prose whose apostrophes this reading would take
# for quotes, and a quoted substitution runs commands this reading takes for
# text, so on SCAN_SOUND=0 the caller falls back to the whole-text reading.
#
# The walk runs under LC_ALL=C. Every character it looks for is ASCII and a
# multibyte character's bytes are all non-ASCII, so byte offsets cut where
# character offsets would, and a word gets the same bytes either way.
#
# On bash 3.2 every `${text:i:1}` copies the whole of `text`, in any locale, so
# a walk that reads a long line one character at a time is quadratic in the
# line. The walk therefore reads each line through a window of at most
# _SHELL_SCAN_WINDOW bytes, cut again from the line once the walk nears its
# end, and takes a run of ordinary characters, or of quoted text up to what
# can end it, in one step. A word and the bare text are appended a run at a
# time, the bare text into pieces joined once at the end. No lookahead reaches
# more than three characters or past a newline, so the walk reads what a walk
# of the whole text reads. The last line is walked one character past its end,
# the end of the text.
_SHELL_SCAN_WINDOW=512
# Matches any character that is not always part of the word in hand outside
# quotes: the run before the first match is taken in one step, and a match (a
# quote, a backslash, a separator, `>`, `<`, `#`, a multibyte byte) is read
# one at a time.
_SHELL_SCAN_ORDINARY_RUN='[!A-Za-z0-9_./=,:+@%$*{}?~^-]'
shell_scan() {
  local LC_ALL=C
  local scanned_text i=0 character open_quote='' word='' inword=0 want=0
  local line_number line_count text_length window window_start rest run bare_piece=''
  local -a scan_lines bare_pieces=()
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
  line_number=-1
  # Iterated, not indexed: on bash 3.2 reading element n of an array walks n
  # elements.
  for scanned_text in ${scan_lines[@]+"${scan_lines[@]}"}; do
  line_number=$((line_number + 1))
  [ "$line_number" -eq "$((line_count - 1))" ] || scanned_text="$scanned_text"$'\n'
  text_length=${#scanned_text}
  i=0
  window_start=0
  window="${scanned_text:0:_SHELL_SCAN_WINDOW}"
  # A line with none of the characters the walk acts on, entered with no quote
  # open, no redirect target pending and no word carried by an escaped
  # newline, is only words between blanks: split it at once.
  if [ -z "$open_quote" ] && [ "$want" -eq 0 ] && [ "$inword" -eq 0 ]; then
    case "$scanned_text" in
      *[\"\'\\\#\<\>\;\&\|\(\)\`]*) ;;
      *)
        gaia_safe_read_all_words "$scanned_text"
        for word in ${GAIA_SAFE_WORDS[@]+"${GAIA_SAFE_WORDS[@]}"}; do
          SCAN_WORDS[${#SCAN_WORDS[@]}]="$word"
        done
        word=''
        bare_pieces[${#bare_pieces[@]}]="$bare_piece$scanned_text"
        bare_piece=''
        continue
        ;;
    esac
  fi
  while [ "$i" -lt "$text_length" ] || { [ "$i" -eq "$text_length" ] && [ "$line_number" -eq "$((line_count - 1))" ]; }; do
    if [ "$((i - window_start))" -gt "$((_SHELL_SCAN_WINDOW - 8))" ]; then
      window_start=$i
      window="${scanned_text:i:_SHELL_SCAN_WINDOW}"
    fi
    if [ "${#bare_piece}" -gt "$_SHELL_SCAN_WINDOW" ]; then
      bare_pieces[${#bare_pieces[@]}]="$bare_piece"
      bare_piece=''
    fi
    character="${window:i-window_start:1}"
    if [ -n "$open_quote" ] && [ "$i" -lt "$text_length" ]; then
      rest="${window:i-window_start}"
      if [ "$open_quote" = '"' ]; then
        run="${rest%%[\"\\\`\$]*}"
      else
        run="${rest%%\'*}"
      fi
      if [ -n "$run" ]; then
        word="$word$run"
        i=$((i + ${#run}))
        continue
      fi
      if [ "$character" = "$open_quote" ]; then
        open_quote=''
      elif [ "$open_quote" = '"' ] && [ "$character" = "\\" ]; then
        i=$((i + 1))
        word="$word${window:i-window_start:1}"
      else
        if [ "$open_quote" = '"' ]; then
          case "$character" in
            '`') SCAN_SOUND=0 ;;
            '$') [ "${window:i-window_start+1:1}" != '(' ] || SCAN_SOUND=0 ;;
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
        bare_piece="${bare_piece}Q"
        ;;
      "\\")
        i=$((i + 1))
        word="$word${window:i-window_start:1}"
        inword=1
        bare_piece="$bare_piece$character${window:i-window_start:1}"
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
        bare_piece="$bare_piece$character"
        if [ "$character" = '>' ]; then
          case "${window:i-window_start+1:1}" in
            '>' | '|')
              i=$((i + 1))
              bare_piece="$bare_piece${window:i-window_start:1}"
              ;;
          esac
          if [ "${window:i-window_start+1:1}" = '&' ]; then
            i=$((i + 1))
            bare_piece="$bare_piece&"
            case "${window:i-window_start+1:1}" in
              [0-9-]) ;;
              *) want=1 ;;
            esac
          elif [ "${window:i-window_start+1:1}" != '(' ]; then
            want=1
          fi
        fi
        ;;
      '#')
        if [ "$inword" -eq 1 ]; then
          word="$word$character"
          bare_piece="$bare_piece$character"
        else
          # A comment runs to the end of the line; its apostrophes are not
          # quotes. The newline itself, the line's last character when it has
          # one, is read next, as a separator.
          case "$scanned_text" in
            *$'\n') [ "$i" -ge "$((text_length - 2))" ] || i=$((text_length - 2)) ;;
            *) [ "$i" -ge "$((text_length - 1))" ] || i=$((text_length - 1)) ;;
          esac
        fi
        ;;
      '<')
        # `<<<` is a here-string; a bare `<<` opens a heredoc.
        if [ "${window:i-window_start+1:2}" = '<<' ]; then
          i=$((i + 2))
          word="$word<<"
          bare_piece="$bare_piece<<"
        elif [ "${window:i-window_start+1:1}" = '<' ]; then
          SCAN_SOUND=0
        fi
        word="$word$character"
        inword=1
        bare_piece="$bare_piece$character"
        ;;
      *)
        run="${window:i-window_start}"
        # shellcheck disable=SC2295 # a bracket expression, matched as a pattern
        run="${run%%$_SHELL_SCAN_ORDINARY_RUN*}"
        [ -n "$run" ] || run="$character"
        word="$word$run"
        inword=1
        bare_piece="$bare_piece$run"
        i=$((i + ${#run}))
        continue
        ;;
    esac
    i=$((i + 1))
  done
  done
  bare_pieces[${#bare_pieces[@]}]="$bare_piece"
  local IFS=''
  SCAN_BARE="${bare_pieces[*]+"${bare_pieces[*]}"}"
  [ -z "$open_quote" ] || SCAN_SOUND=0
  return 0
}

# writes_named <command> <names-regex>: rc 0 when the command writes, moves or
# deletes what the regex names: a redirect whose target names it, or a write
# verb outside quotes in a command that names it anywhere. On an unsound
# reading (see shell_scan), any redirect or verb anywhere counts, and so does
# a scan that cannot run.
writes_named() {
  local target
  [ "$SCAN_SOUND" -eq 1 ] || {
    has_write_spelling "$1"
    return
  }
  gaia_safe_read_lines "$SCAN_TARGETS" || return 0
  for target in ${GAIA_SAFE_LINES[@]+"${GAIA_SAFE_LINES[@]}"}; do
    [ -n "$target" ] || continue
    [[ "$target" =~ $2 ]] && return 0
  done
  has_write_verb "$SCAN_BARE"
}

# words_run_guarded_script [matcher]: rc 0 when the simple command held in the
# `words` array executes a script the matcher accepts (command word, or script
# argument of a shell or `source`/`.`/`exec`). The matcher is called as
# `<matcher> <script-word> <next-word>`; the default, guarded_script_kind,
# accepts a recorder or a reaper script.
words_run_guarded_script() {
  local matcher="${1:-guarded_script_kind}" count=${#words[@]} word_index=0 word base syntax_check

  # Skip the leading words the case below lists, none of which is the command.
  while [ "$word_index" -lt "$count" ]; do
    case "${words[$word_index]}" in
      [A-Za-z_]*=* | '!' | exec | '{' | if | while | until | then | do | else | elif) word_index=$((word_index + 1)) ;;
      time)
        word_index=$((word_index + 1))
        while [ "$word_index" -lt "$count" ] && [[ ${words[$word_index]} == -* ]]; do
          word_index=$((word_index + 1))
        done
        ;;
      *) break ;;
    esac
  done
  [ "$word_index" -lt "$count" ] || return 1

  word="${words[$word_index]}"
  "$matcher" "$word" "${words[$((word_index + 1))]-}" && return 0
  base="${word##*/}"
  case "$base" in
    bash | sh | zsh | dash | ksh | source | .)
      syntax_check=0
      word_index=$((word_index + 1))
      while [ "$word_index" -lt "$count" ]; do
        word="${words[$word_index]}"
        case "$word" in
          -n) syntax_check=1 ;;
          -o | +o) word_index=$((word_index + 1)) ;;
          -* | +*) ;;
          *)
            if "$matcher" "$word" "${words[$((word_index + 1))]-}" && [ "$syntax_check" -eq 0 ]; then
              return 0
            fi
            break
            ;;
        esac
        word_index=$((word_index + 1))
      done
      ;;
  esac
  return 1
}

# runs_guarded_script <command> [matcher]: rc 0 when a simple command in the
# line executes a script the matcher accepts (default guarded_script_kind: a
# recorder or a reaper script, with SCRIPT_KIND naming which; the context
# writer matchers get the same heredoc data view). Each
# segment is read twice, as the shell groups its quotes (a
# quoted path with a space stays one word) and as blank-separated words with
# their quotes stripped (a quote the segment split cut in half), and either
# reading executing a recorder counts, and so does a split safe-read.sh
# cannot run, since the segments then go unread, with SCRIPT_KIND set to
# unread.
runs_guarded_script() {
  local command_line="$1" matcher="${2:-guarded_script_kind}" segments segment words word_index count word
  local -a segment_lines
  # shellcheck disable=SC2034 # read by the sourcing guard's deny
  SCRIPT_KIND=unread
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
    gaia_safe_read_words "$segment" || return 0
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

    shell_scan "$segment"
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
