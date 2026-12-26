#!/usr/bin/env bash
# rm-command-text.sh: how block-rm-rf.sh reads the text of a command: which
# separators end an `rm` segment. block-rm-rf.sh sources it from the lib/ folder
# beside itself; it is never run on its own and does no work at source time.
#
# Bash 3.2 compatible (macOS default).

# _rm_escaped_separator_ends <the command so far> <separator> <the text after it>
# Whether an escaped separator still ends an `rm` in that command: `ssh` and `eval`
# hand it to a shell, bare unless an odd number of backslashes is left before it,
# and a `\;` that is a word of its own ends the action of a `find`, where what
# follows belongs to find.
#
# Not caught: an `rm` that is quoted or follows another word (`sudo rm`), with an
# action word in quotes; for `ssh` and `eval`, a backslash inside quotes right before
# the separator.
_rm_escaped_separator_ends() {
  if [[ "$1" =~ ^[[:space:]]*(ssh|eval)[[:space:]] ]]; then
    [[ "$1" =~ [\\]*$ ]]
    ((${#BASH_REMATCH[0]} / 2 % 2)) || return 0
  fi
  [[ "$2" == ';' && "$1" == *[[:space:]] ]] || return 1
  case "$3" in ''|[[:space:]\;\&\|\)\`]*|\\$'\n'*) ;; *) return 1 ;; esac
  # Any first word but a literal `rm`, because a variable may name the find.
  [[ "$1" =~ [[:space:]]-(exec|execdir|ok|okdir)[[:space:]] && ! "$1" =~ ^[[:space:]]*[^[:space:]]*[Rr][Mm][[:space:]] ]]
}

# Neutralize `;`, `&`, and `|` INSIDE quoted spans, rewriting each to a space.
#
# Both the hook's short-circuit grep and its segment extraction stop a segment at
# the first `;&|` byte, on the assumption that those bytes always terminate a
# command. Inside quotes they do not: they are ordinary characters in an operand.
# `rm -rf ";" $HOME` hands bash the argv [-rf] [;] [$HOME] and deletes home, while
# the unrepaired guard extracts only `rm -rf "`, never tokenizes `$HOME`, and
# allows it. This has to run before the short-circuit, not just before extraction:
# `rm ";" -rf $HOME` puts the quoted separator between `rm` and its flags, so the
# short-circuit misses too and the deny logic never runs at all.
#
# A space is the right rewrite, not deletion and not a sentinel byte. The guard is
# already quote-blind at the token level (it strips quotes, then word-splits), so
# an extra token boundary inside a quoted string costs nothing, while any other
# filler would glue onto the token and break the anchored deny arms: `rm -rf
# "$HOME;"` must still reach the $HOME arm, and with a space it does.
#
# Substituting rather than DELETING is also what lets the hook's gate skip this walk
# for any command whose raw text holds no `rm`. That skip is provably a no-op only
# because the walk writes each character back in its own position and changes one
# only to a space, and the lines a second argument adds keep the delimiters of
# each substitution they empty. So neither can close a gap and manufacture an `rm`
# the raw text did not already contain. A deletion could: a quoted `r;m` would close up
# into `rm`. That particular one is a phantom (bash reads `"r;m"` as a command
# literally named `r;m`, never as `rm`), so the divergence would surface as a false
# deny rather than a bypass, but the gate's justification is an equivalence proof
# and a deletion falsifies it. Do not switch this to a deletion without re-deriving
# that proof, or dropping the gate with it. The proof is asserted directly, on this
# function, by the position-preserving test cases covering it:
# a deletion fails them even though it changes no end-to-end verdict.
#
# This only ever WIDENS what gets inspected, so it can add denials and never
# remove one.
#
# It deliberately does NOT skip an `rm` that is itself inside quotes, which looks
# like the matching fix for this guard's false denies on prose that merely mentions
# a command (`git commit -m "fix: stop rm -rf $HOME from bypassing the guard"` is
# denied today, and that is annoying). Do not "fix" it: the same change allows
# `bash -c "rm -rf /"`, `ssh host "rm -rf /"`, and `eval "rm -rf /"`, which are real
# shapes this guard catches today. A text matcher cannot tell a quoted command from
# a quoted string, and of the two failure directions the false deny is the safe one.
# Work around it by delivering the text via `--body-file` / `-F`, or via a variable.
#
# QUOTE STATE. An unpaired quote has no quoting force in a heredoc body, in a `#`
# comment or after a backslash, so none of those may open a span that swallows
# the separator ending a later `rm`. Telling them apart takes the nesting: in
# `"$(printf "a # b")"` the `#` sits inside the inner quotes, and a walk that
# toggles on each quote byte reads a comment there and loses the quotes after it.
# So the walk keeps a stack of what it is inside, one letter for each level:
#   d "..."    s '...'    a $'...'    k a comment    b `...`
#   p $(...), <(...), >(...), =(...)    u a plain (...)    P a regex or extended glob (...), or any other `(` that continues a word, as in `name()`
#   c ${...}   C ${...} inside double quotes, where a single quote is literal
# An empty stack, p, u, b and P are command text, where a heredoc starts, and a
# comment in all but P. Separators are rewritten in d, s, a, c and C.
#
# SUBSTITUTIONS. A separator inside `$(...)`, `<(...)` or backticks ends a command
# there, but not the `rm` whose operand the substitution is, as in
# `rm -rf "$(a | b)" .`. So with a second argument the walk also prints, on lines
# of its own, each command text that holds such a substitution, with the
# substitution emptied, its delimiters kept and a `$` put between two backticks.
# Judging those lines too can only add denials. A line break splits `$(...)`, `<(...)` and `>(...)`, and backticks outside a
# heredoc body. A word with a parenthesis, or two backticks in a body, is often
# just text that spans lines.
#
# ESCAPED SEPARATORS. A separator after a backslash is part of a word and ends
# nothing, so it is rewritten too, except where _rm_escaped_separator_ends says
# otherwise: `find -exec rm ... \; -o -path .git` names .git for find.
#
# Not caught: an operand after a line break inside quotes. Reading on there would
# also judge the later lines of a quoted message. Nor, in a heredoc body, an operand
# after backticks that span lines, or after an extended glob that holds a
# substitution that does.
#
# A heredoc body is judged as a script of its own, because `bash <<'E'` runs it:
# it starts on an empty stack, a quoted separator in it is rewritten, a heredoc in
# it has a body of its own, and its terminator line puts back the stack the body
# interrupted, ending every body inside it. A `<<` whose terminator line never
# comes is no heredoc here (`$((1 << 2))`); a `<<-` is not checked for one.
#
# The caller walks the text BEFORE it splices backslash-newline continuations.
# Spliced first, a comment ending in a backslash would swallow the next line, and
# the quotes of the `rm` on it with it.
#
# The walk cuts bytes (LC_ALL=C), and copies each run of ordinary characters
# whole: bash 3.2 converts the entire string on every cut in a multibyte locale.
neutralize_quoted_separators() {
  local LC_ALL=C
  local text=$1 length=${#1} neutralized_text='' i=0 character next chunk depth=0
  local stack='' context='' previous=$'\n' at_line_start=1
  # Where the current command starts in neutralized_text: after the last separator,
  # line break or opening parenthesis or backtick. When a substitution closes, it
  # goes back to the command around it. Tracked, because searching back for it is
  # quadratic in bash 3.2.
  local command_start=0
  # The heredocs named but not yet read: entries heredoc_index to heredoc_count.
  local -a delimiters=() tab_flags=()
  local heredoc_count=0 heredoc_index=0 delimiter='' strips_tabs=0 offset word_quote
  # The bodies the walk is inside, outermost first, each with what it interrupted.
  local -a body_delimiters=() body_tab_flags=() body_stacks=() body_indexes=() body_counts=() body_frames=()
  local body_depth=0 level
  # One frame for each substitution the walk is inside, the whole text first.
  # frame_texts holds a frame's own text up to its frame_starts offset.
  local -a frame_texts=('') frame_starts=(0) frame_opens=(0) frame_splits=(0) frame_line_breaks=(0) frame_command_starts=(0)
  local frame=0 emptied_texts='' line_breaks_split

  while ((i < length)); do
    if ((at_line_start)); then
      at_line_start=0
      for ((level = 0; level < body_depth; level++)); do
        delimiter=${body_delimiters[level]}
        offset=$i
        if ((body_tab_flags[level])); then
          while [[ "${text:offset:1}" == $'\t' ]]; do offset=$((offset + 1)); done
        fi
        [[ "${text:offset:${#delimiter}}" == "$delimiter" ]] || continue
        next=${text:offset+${#delimiter}:1}
        [[ -z "$next" || "$next" == $'\n' ]] || continue
        offset=$((offset + ${#delimiter}))
        neutralized_text+=${text:i:offset-i}
        i=$offset
        body_depth=$level
        if ((frame != body_frames[level])); then
          frame=${body_frames[level]}
          frame_starts[frame]=$i
        fi
        stack=${body_stacks[level]}
        context=${stack: -1}
        heredoc_index=${body_indexes[level]}
        heredoc_count=${body_counts[level]}
        continue 2
      done
    fi

    chunk=${text:i:128}
    chunk=${chunk%%[\\\"\'\$\`\(\)\}#\<\;\&\|$'\n']*}
    if [[ -n "$chunk" ]]; then
      neutralized_text+=$chunk
      i=$((i + ${#chunk}))
      previous=${chunk: -1}
      continue
    fi

    character=${text:i:1}
    next=${text:i+1:1}
    i=$((i + 1))

    if [[ "$character" == $'\n' ]]; then
      neutralized_text+=$character
      previous=$character
      at_line_start=1
      if [[ "$context" == k ]]; then
        stack=${stack%?}
        context=${stack: -1}
      fi
      case "$context" in ''|[pubP]) command_start=${#neutralized_text} ;; esac
      # The bodies start on the line after the command that names them.
      while ((heredoc_index < heredoc_count)); do
        case "$context" in ''|[pubP]) ;; *) break ;; esac
        delimiter=${delimiters[heredoc_index]}
        strips_tabs=${tab_flags[heredoc_index]}
        heredoc_index=$((heredoc_index + 1))
        if ((strips_tabs)) || [[ $'\n'"${text:i}"$'\n' == *$'\n'"$delimiter"$'\n'* ]]; then
          body_delimiters[body_depth]=$delimiter
          body_tab_flags[body_depth]=$strips_tabs
          body_stacks[body_depth]=$stack
          body_indexes[body_depth]=$heredoc_index
          body_counts[body_depth]=$heredoc_count
          body_frames[body_depth]=$frame
          body_depth=$((body_depth + 1))
          heredoc_index=$heredoc_count
          stack=''
          context=''
        fi
      done
      continue
    fi

    case "$context" in
      s)
        case "$character" in
          "'") stack=${stack%?}; context=${stack: -1}; previous=x ;;
          # sanctioned copy of .claude/hooks/lib/verb-arming-live-view.sh#GAIA_VERB_ARM_COMMAND_SEPARATORS
          ';'|'&'|'|') character=' ' ;;
        esac
        neutralized_text+=$character
        continue
        ;;
      k)
        # A backtick ends the substitution the comment sits in, comment or not.
        if [[ "$character" != '`' || "$stack" != *bk ]]; then
          neutralized_text+=$character
          continue
        fi
        stack=${stack%?}; context=b
        ;;
    esac

    # Backslash: the next character opens and closes nothing.
    if [[ "$character" == \\ ]]; then
      case "$context$next" in
        [dacC]';'|[dacC]'&'|[dacC]'|') next=' ' ;;
        *';'|*'&'|*'|')
          _rm_escaped_separator_ends "${neutralized_text:command_start}" "$next" "${text:i+1:2}" || next=' '
          ;;
      esac
      neutralized_text+=$character$next
      i=$((i + 1))
      if [[ "$next" == $'\n' ]]; then
        at_line_start=1
      else
        previous=x
      fi
      continue
    fi

    depth=${#stack}
    case "$context$character" in
      "a'"|d\"|b\`|[pP]\)|[cC]\})
        if [[ "$context" == [bpP] ]]; then
          chunk=${neutralized_text:frame_opens[frame]}
          line_breaks_split=${frame_line_breaks[frame]}
          ((frame_splits[frame])) && emptied_texts+=${frame_texts[frame]}${neutralized_text:frame_starts[frame]}$'\n'
          frame=$((frame - 1))
          command_start=${frame_command_starts[frame]}
          # A pair of backticks left empty would read as two that close a command,
          # and be trimmed off the name it is part of.
          [[ "$context" == b ]] && frame_texts[frame]+='$'
          if ((frame_splits[frame + 1] && body_depth == 0)) || [[ "$chunk" == *[\;\&\|]* ]] || { ((line_breaks_split)) && [[ "$chunk" == *$'\n'* ]]; }; then
            frame_splits[frame]=1
          fi
          frame_starts[frame]=${#neutralized_text}
        fi
        stack=${stack%?}
        context=${stack: -1}
        previous=x
        ;;
      u\))
        stack=${stack%?}
        context=${stack: -1}
        previous=$character
        ;;
      [dacC]';'|[dacC]'&'|[dacC]'|')
        character=' '
        ;;
      ';'|'&'|'|'|[pubP]';'|[pubP]'&'|[pubP]'|')
        previous=$character
        command_start=$((${#neutralized_text} + 1))
        ;;
      a*)
        ;;
      *\")
        stack+=d
        context=d
        ;;
      "'"|[pubPc]"'")
        stack+=s
        context=s
        ;;
      *\`)
        stack+=b
        context=b
        previous=';'
        ;;
      *\$)
        previous=$character
        case "$next" in
          \$|\(|\{)
            character+=$next
            i=$((i + 1))
            previous=x
            case "$next" in
              \() stack+=p; context=p; previous=$next ;;
              \{) case "$context" in [dC]) context=C ;; *) context=c ;; esac; stack+=$context ;;
            esac
            ;;
          "'")
            case "$context" in
              [dC]) ;;
              *) character+=$next; i=$((i + 1)); stack+=a; context=a ;;
            esac
            ;;
        esac
        ;;
      \(|[pubP]\()
        # A regex alternation glued to its `|` resets command_start, so check both.
        [[ "${neutralized_text:command_start}" != *'=~'* && "${neutralized_text: -2}" != [![:space:]\|]\| ]] || context=P
        case "$context$previous" in
          P*) context=P ;;
          *[[:space:]\;\&\|\(\)]) context=u ;;
          *[\<\>=]) context=p ;;
          *) context=P ;;
        esac
        stack+=$context
        previous=$character
        ;;
      \#|[pub]\#)
        case "$previous" in
          [[:space:]\;\&\|\(\)]) stack+=k; context=k ;;
          *) previous=$character ;;
        esac
        ;;
      \<|[pubP]\<)
        previous=$character
        if [[ "$next" == \< ]]; then
          character+=$next
          i=$((i + 1))
          if [[ "${text:i:1}" == \< ]]; then
            character+=\<
            i=$((i + 1))
          else
            # Read the delimiter ahead. The walk then passes over it as text.
            offset=$i
            strips_tabs=0
            if [[ "${text:offset:1}" == - ]]; then
              strips_tabs=1
              offset=$((offset + 1))
            fi
            while [[ "${text:offset:1}" == [$' \t'] ]]; do offset=$((offset + 1)); done
            delimiter='' word_quote=''
            while ((offset < length)); do
              next=${text:offset:1}
              if [[ -n "$word_quote" && "$next" == "$word_quote" ]]; then
                word_quote=''
              elif [[ -n "$word_quote" ]]; then
                delimiter+=$next
              else
                case "$next" in
                  \"|\') word_quote=$next ;;
                  \\) offset=$((offset + 1)); delimiter+=${text:offset:1} ;;
                  [[:space:]\;\&\|\(\)\<\>\`]) break ;;
                  *) delimiter+=$next ;;
                esac
              fi
              offset=$((offset + 1))
            done
            if [[ -n "$delimiter" ]]; then
              delimiters[heredoc_count]=$delimiter
              tab_flags[heredoc_count]=$strips_tabs
              heredoc_count=$((heredoc_count + 1))
            fi
          fi
        fi
        ;;
      *)
        previous=$character
        ;;
    esac
    neutralized_text+=$character
    ((${#stack} > depth)) && [[ "$context" == u ]] && command_start=${#neutralized_text}
    if ((${#stack} > depth)) && [[ "$context" == [bpP] ]]; then
      frame_texts[frame]+=${neutralized_text:frame_starts[frame]}
      frame_command_starts[frame]=$command_start
      frame=$((frame + 1))
      frame_texts[frame]=''
      frame_splits[frame]=0
      case "${neutralized_text: -2}" in
        [\$\<\>]\() frame_line_breaks[frame]=1 ;;
        ?\`) frame_line_breaks[frame]=$((body_depth == 0)) ;;
        *) frame_line_breaks[frame]=0 ;;
      esac
      frame_starts[frame]=${#neutralized_text}
      frame_opens[frame]=${#neutralized_text}
      command_start=${#neutralized_text}
    fi
  done
  printf '%s' "$neutralized_text"
  if [[ -n "${2:-}" ]]; then
    ((frame == 0)) && frame_texts[0]+=${neutralized_text:frame_starts[0]}
    ((frame_splits[0])) && emptied_texts+=${frame_texts[0]}
    [[ -z "$emptied_texts" ]] || printf '\n%s' "$emptied_texts"
  fi
  return 0
}
