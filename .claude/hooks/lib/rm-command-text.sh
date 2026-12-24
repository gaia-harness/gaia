#!/usr/bin/env bash
# rm-command-text.sh: how block-rm-rf.sh reads the text of a command: which
# separators end an `rm` segment, and the patterns for the `rm` command word and
# its destructive flags. block-rm-rf.sh sources it from the lib/ folder beside
# itself; it is never run on its own and does no work at source time beyond the
# assignments.
#
# Bash 3.2 compatible (macOS default).

# shellcheck disable=SC2034  # block-rm-rf.sh reads the patterns

# The `rm` command word, matched the way bash RESOLVES it rather than the way it
# is spelled. Bash removes quote and backslash bytes from a word before resolving
# it, so `r""m`, `"r"m`, `r"m"`, and `r\m` are all the command `rm`; and macOS
# ships a case-insensitive volume by default, so `/bin/RM` really is `/bin/rm` and
# `RM -rf ~` really deletes home.
#
# The target half of this guard already normalizes exactly this way (it strips
# quotes and backslashes per token). The command half has to agree, or a
# spelling of the WORD carries every protected target out through the matching
# sites in one move, before a single deny arm is reachable. The flag half was
# already case-tolerant (`[rRfF]`), which is what made the command half's
# case-sensitivity an oversight rather than a decision.
#
# The class is the three bytes bash's quote removal drops: backslash, double
# quote, single quote. The backslash leads it deliberately. A POSIX bracket
# expression takes a backslash literally, so the set is the same either way, but a
# TRAILING one would sit against the closing `]` and read as an escape of it to
# anything that does not implement that rule, leaving the bracket unterminated.
# Leading, the worst case is that a stricter engine reads `\"` as an escaped quote
# and the set quietly loses the backslash: the pattern stays well-formed and only
# `r\m` degrades to today's verdict.
#
# All THREE `rm`-matching sites in block-rm-rf.sh share this rule: the two greps,
# which take it as an ERE, and the walk gate, which needs the glob spelling of it.
# Anything that widens one has to widen the others in step, so the greps take it
# from one definition and the gate's comment states the tie explicitly.
rm_word="[Rr][\\\"']*[Mm][\\\"']*"
rm_anchor="(^|[^[:alnum:]_-])${rm_word}[[:space:]]+"

# The destructive flag, shared by the hook's short-circuit probe and segment
# extraction so the two cannot drift. They have to agree: the probe decides
# whether to look at the command at all, and the extraction decides which segments
# get judged. When only the probe carried this clause, a flag anywhere in the
# command licensed judging every `rm` segment in it, including segments that were
# not removals at all.
#
# A flag is its own shell WORD, and requiring that is what separates `-rf` from a
# hyphenated path component. `-[a-zA-Z]*[rRfF]` alone matches the `-matcher` inside
# `c-text-matcher-guards`, so a flagless `rm /path/to/c-text-matcher-guards/x`
# read as a destructive `rm -r` on the strength of a directory NAME. That is not a
# hypothetical shape: `-matcher`, `-perf`, `-refactor`, and `-user` are all
# ordinary branch and directory names, and an agent that cannot delete its own
# scratch routes around the guard entirely.
#
# The boundary is a separate piece from the flag because it has to sit INSIDE the
# segment's own `[^;&|]*` run rather than in front of it. The anchor above already
# consumes the whitespace after the command word, so a boundary byte demanded
# ahead of the flag would have nothing left to match in `rm -rf /`.
#
# Quote and backslash bytes count as boundaries alongside whitespace. Bash drops
# them during quote removal, so `rm "-rf" /` is a genuine flag and has to stay
# denied; this is the same three-byte class the command word above matches through,
# and it is a boundary here for the same reason.
rm_flag_boundary="([^;&|]*[\\\"'[:space:]])?"
rm_flag="(-[a-zA-Z]*[rRfF]|--recursive|--force|--no-preserve-root)"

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
# because the walk writes each character back in its own position and the only byte
# it ever writes is a space, so it cannot close a gap and manufacture an `rm` the
# raw text did not already contain. A deletion could: a quoted `r;m` would close up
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
#   p $(...) and any `(` that continues a word       u a plain (...)
#   c ${...}   C ${...} inside double quotes, where a single quote is literal
# An empty stack, p, u and b are command text: only there does a comment or a
# heredoc start. Separators are rewritten in d, s, a, c and C.
#
# SUBSTITUTIONS. A separator inside `$(...)`, `<(...)` or backticks ends a command
# there, but not the `rm` whose operand the substitution is, as in
# `rm -rf "$(a | b)" .`. So with a second argument the walk also prints, on lines
# of its own, each command text that holds one, with the substitution emptied to
# `$()`. Judging those lines too can only add denials.
#
# Not caught: an operand after a separator escaped outside quotes, or after a line
# break inside quotes. Reading on there would also judge the text after
# `find -exec rm ... \;` and the later lines of a quoted message.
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
  # The heredocs named but not yet read: entries heredoc_index to heredoc_count.
  local -a delimiters=() tab_flags=()
  local heredoc_count=0 heredoc_index=0 delimiter='' strips_tabs=0 offset word_quote
  # The bodies the walk is inside, outermost first, each with what it interrupted.
  local -a body_delimiters=() body_tab_flags=() body_stacks=() body_indexes=() body_counts=() body_frames=()
  local body_depth=0 level
  # One frame for each substitution the walk is inside, the whole text first.
  # frame_texts holds a frame's own text up to its frame_starts offset.
  local -a frame_texts=('') frame_starts=(0) frame_opens=(0) frame_splits=(0)
  local frame=0 emptied_texts=''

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
      # The bodies start on the line after the command that names them.
      while ((heredoc_index < heredoc_count)); do
        case "$context" in ''|[pub]) ;; *) break ;; esac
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
        stack=${stack%?}
        context=b
        ;;
    esac

    # Backslash: the next character opens and closes nothing. A separator after
    # it inside quotes is still rewritten.
    if [[ "$character" == \\ ]]; then
      case "$context$next" in [dacC]';'|[dacC]'&'|[dacC]'|') next=' ' ;; esac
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
      "a'"|d\"|b\`|p\)|[cC]\})
        if [[ "$context" == [bp] ]]; then
          chunk=${neutralized_text:frame_opens[frame]}
          ((frame_splits[frame])) && emptied_texts+=${frame_texts[frame]}${neutralized_text:frame_starts[frame]}$'\n'
          frame=$((frame - 1))
          [[ "$chunk" == *[\;\&\|$'\n']* ]] && frame_splits[frame]=1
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
      a*)
        ;;
      *\")
        stack+=d
        context=d
        ;;
      "'"|[pubc]"'")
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
      \(|[pub]\()
        case "$previous" in
          [[:space:]\;\&\|\(\)]) context=u ;;
          *) context=p ;;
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
      \<|[pub]\<)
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
            delimiter=''
            word_quote=''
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
    if ((${#stack} > depth)) && [[ "$context" == [bp] ]]; then
      frame_texts[frame]+=${neutralized_text:frame_starts[frame]}
      frame=$((frame + 1))
      frame_texts[frame]=''
      frame_splits[frame]=0
      frame_starts[frame]=${#neutralized_text}
      frame_opens[frame]=${#neutralized_text}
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
