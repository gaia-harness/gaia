#!/usr/bin/env bash
# shellcheck shell=bash
#
# simple-commands.sh: finds the commands a shell text runs that hand options to
# one named script, reading the text as the shell groups it. Sourced; defines
# one function and does no work at source time. Bash 3.2 compatible.
#
#   gaia_simple_commands_naming <text> <script name>
#
# Prints each simple command that holds the script's name, or a path ending in
# it, as a word followed by a word starting with `--`: one line per command, its
# words separated by \037 with quotes and redirects removed, for a caller to
# read into an array and decide what the command runs. A substitution inside a
# word shows as `_`, a newline as a space, and a word over 400 characters loses
# its middle.
#
# rc 0 when the text was read; any other rc when it was not: awk failed, or the
# text ends inside a quote, a substitution or a heredoc and holds the name
# followed by `--` or by a line continuation. The caller decides which way that
# fails.
#
# READ AS COMMANDS: `$( )` and backticks, also inside double quotes and inside a
# heredoc with an unquoted delimiter; `<( )`, `>( )` and `( )` outside quotes;
# and the body of a heredoc whose opener line also names a shell (`bash <<X`,
# `cat <<X | sh`, `. /dev/stdin <<X`). A shell in a pipeline that ended before
# the heredoc does not count (`bash x.sh; cat <<X`), unless both stand in one
# `( )` group, or a compound command or another heredoc stands before that end.
# READ AS TEXT: quoted words, comments and every other heredoc body.
#
# NOT SEEN: a command that reaches a shell as text (`bash -c`, `eval`, a
# here-string), and a heredoc handed to a shell from another line of the command
# or from outside the `$( )` that holds it, to one an earlier command on the line
# set up (`S=bash; $S <<X`, a coprocess, a named pipe), or to another interpreter.
# A `)` of a `case` arm inside `$( )` closes the substitution early.
#
# One awk pass, linear in the text: cutting it in the shell takes bash seconds
# at 60 KB.

gaia_simple_commands_naming() {
  printf '%s\n' "$1" | LC_ALL=C awk -v script_name="$2" '
    # The frames are the nested command contexts. "text" is a heredoc body that
    # only its substitutions make run.
    function open_frame(kind) {
      depth++
      is_target[depth] = 0
      is_arithmetic[depth] = 0
      kinds[depth] = kind
      quotes[depth] = ""
      partial[depth] = ""
      in_word[depth] = 0
      counts[depth] = 0
      names_shell[depth] = 0
      is_compound[depth] = 0
    }
    function close_frame() {
      end_command()
      if (depth == ticks[1]) ticks[1] = 0
      if (depth == ticks[2]) ticks[2] = 0
      depth--
      if (kinds[depth + 1] == "group" && names_shell[depth + 1]) names_shell[depth] = 1
    }
    # open_group: ( ), <( ) or >( ), whose heredocs a shell named beside it on
    # the line can read, and the other way round.
    function open_group(    outer) {
      outer = depth
      open_frame("group")
      names_shell[depth] = names_shell[outer]
      is_arithmetic[depth] = is_arithmetic[outer]
    }
    # end_pipeline: a shell named so far on the line does not read a heredoc
    # opened after this separator. It may in a group, or once a word such as
    # "if" stands on the line, since the end of a compound command is not
    # tracked. While a heredoc waits for its body, every shell on the line counts.
    function end_pipeline() {
      if (!is_compound[depth] && kinds[depth] != "group" && started[bodies] == queued[bodies]) names_shell[depth] = 0
    }
    function add(piece) {
      if (piece == "\n") piece = " "
      partial[depth] = partial[depth] piece
      in_word[depth] = 1
      # Appending to a word of many kilobytes copies it for every character.
      if (length(partial[depth]) > 400)
        partial[depth] = substr(partial[depth], 1, 100) substr(partial[depth], length(partial[depth]) - 199)
    }
    function end_word(    base) {
      if (!in_word[depth]) return
      base = partial[depth]
      partial[depth] = ""
      in_word[depth] = 0
      if (is_target[depth]) {
        is_target[depth] = 0
        return
      }
      if (base == "/dev/stdin" && words[depth, counts[depth]] ~ /^(source|[.])$/) names_shell[depth] = 1
      words[depth, ++counts[depth]] = base
      if (base ~ /^([{]|if|while|until|for|case|select|function)$/) is_compound[depth] = 1
      sub(/.*\//, "", base)
      if (base ~ /^(bash|sh|zsh|dash|ksh|[$][{]?(SHELL|BASH)[}]?)$/) names_shell[depth] = 1
    }
    # end_before_redirect: end the word in hand, or drop it when it is the
    # descriptor number of the redirect that follows.
    function end_before_redirect() {
      if (partial[depth] ~ /^[0-9]+$/) {
        partial[depth] = ""
        in_word[depth] = 0
      }
      end_word()
    }
    # read_redirect <index of its first "<" or ">">: return the index of the
    # last character of the operator; the next word is its target. A "<(" or
    # ">(" is a word of its own: open its group.
    function read_redirect(position) {
      end_before_redirect()
      if (characters[position + 1] == "(") {
        add("_")
        open_group()
        return position + 1
      }
      while (index("<>&|", characters[position + 1])) position++
      is_target[depth] = 1
      return position
    }
    function is_script(word) {
      return word == script_name || substr(word, length(word) - length(script_name)) == "/" script_name
    }
    function end_command(    position, found, line) {
      end_word()
      for (position = 1; position < counts[depth] && !found; position++)
        found = is_script(words[depth, position]) && substr(words[depth, position + 1], 1, 2) == "--"
      if (found) {
        line = words[depth, 1]
        for (position = 2; position <= counts[depth]; position++) line = line "\037" words[depth, position]
        print line
      }
      counts[depth] = 0
      is_target[depth] = 0
    }
    # backtick <level>: open or close level 1, or level 2, the escaped backticks
    # inside it.
    function backtick(level) {
      if (ticks[level]) {
        while (depth > ticks[level]) close_frame()
        close_frame()
      } else {
        if (kinds[depth] != "text") add("_")
        open_frame("backtick")
        ticks[level] = depth
      }
    }
    # read_opener <index of the first "<">: queue the heredoc and return the
    # index of the last character of its delimiter. Each open body has a queue of
    # its own, for the heredocs opened inside it.
    function read_opener(position,    delimiter, quoted, character) {
      end_before_redirect()
      position += 2
      queued[bodies]++
      queued_strips[bodies, queued[bodies]] = 0
      if (characters[position] == "-") {
        queued_strips[bodies, queued[bodies]] = 1
        position++
      }
      while (characters[position] == " " || characters[position] == "\t") position++
      for (; position <= last; position++) {
        character = characters[position]
        if (character == "\\") {
          quoted = 1
          delimiter = delimiter characters[++position]
        } else if (character == single_quote || character == "\"") {
          quoted = 1
          while (++position < last && characters[position] != character) delimiter = delimiter characters[position]
        } else if (index(" \t\n;&|<>()", character)) {
          break
        } else {
          delimiter = delimiter character
        }
      }
      queued_delimiters[bodies, queued[bodies]] = delimiter
      queued_quoted[bodies, queued[bodies]] = quoted
      return position - 1
    }
    function start_body(    from, entry) {
      if (started[bodies] == queued[bodies]) return
      from = bodies
      entry = ++started[from]
      bodies++
      queued[bodies] = 0
      started[bodies] = 0
      delimiters[bodies] = queued_delimiters[from, entry]
      strips[bodies] = queued_strips[from, entry]
      bases[bodies] = depth
      skipped[bodies] = 0
      if (feeds_shell[from]) open_frame("body")
      else if (queued_quoted[from, entry]) skipped[bodies] = 1
      else open_frame("text")
    }

    BEGIN {
      single_quote = sprintf("%c", 39)
      named_with_option = script_name
      gsub(/[.]/, "[.]", named_with_option)
      named_with_option = named_with_option "[\"\047]*([ \t]+--|[ \t]*[\\\\]$)"
      bodies = 0
      queued[0] = 0
      started[0] = 0
      open_frame("top")
    }

    $0 ~ named_with_option { named = 1 }

    bodies {
      candidate = $0
      if (strips[bodies]) sub(/^\t+/, "", candidate)
      if (candidate == delimiters[bodies]) {
        while (depth > bases[bodies]) close_frame()
        bodies--
        start_body()
        next
      }
      if (skipped[bodies]) next
    }

    {
      last = split($0, characters, "") + 1
      characters[last] = "\n"
      for (i = 1; i <= last; i++) {
        character = characters[i]
        following = i < last ? characters[i + 1] : ""
        quote = quotes[depth]

        if (kinds[depth] == "text") {
          if (character == "\\") {
            i++
            if (following == "`" && ticks[1]) backtick(2)
          } else if (character == "`") backtick(1)
          else if (character == "$" && following == "(") {
            i++
            open_frame("parentheses")
          }
        } else if (quote == single_quote) {
          if (character == single_quote) quotes[depth] = ""
          else add(character)
        } else if (quote == "ansi") {
          if (character == single_quote) quotes[depth] = ""
          else if (character == "\\") {
            i++
            add(following)
          } else add(character)
        } else if (character == "\\") {
          i++
          if (following == "`" && ticks[1]) backtick(2)
          else if (following != "\n") add(following)
        } else if (character == "`") {
          backtick(1)
        } else if (character == "$" && following == "(") {
          i++
          add("_")
          open_frame("parentheses")
          is_arithmetic[depth] = characters[i + 1] == "("
        } else if (quote == "\"") {
          if (character == "\"") quotes[depth] = ""
          else add(character)
        } else if (character == single_quote || character == "\"") {
          quotes[depth] = character
          in_word[depth] = 1
        } else if (character == "$" && following == single_quote) {
          i++
          quotes[depth] = "ansi"
          in_word[depth] = 1
        } else if (character == "\n") {
          end_command()
          feeds_shell[bodies] = names_shell[depth]
          names_shell[depth] = 0
          is_compound[depth] = 0
          start_body()
        } else if (character == " " || character == "\t") {
          end_word()
        } else if (character == "#" && !in_word[depth]) {
          i = last - 1
        } else if (character == "&" && following == ">") {
          end_word()
          i = read_redirect(i + 1)
        } else if (index(";|&", character)) {
          end_command()
          if (character != "|" || following == "|") end_pipeline()
        } else if (character == "(") {
          end_command()
          open_group()
          if (following == "(") is_arithmetic[depth] = 1
        } else if (character == ")") {
          if (kinds[depth] == "parentheses" || kinds[depth] == "group") close_frame()
          else end_command()
        } else if (character == "<" && following == "<" && characters[i + 2] != "<" && !is_arithmetic[depth]) {
          i = read_opener(i)
        } else if (character == "<" || character == ">") {
          i = read_redirect(i)
        } else add(character)
      }
    }

    END {
      unread = depth > 1 || quotes[1] != "" || bodies || started[0] < queued[0]
      while (depth > 0) close_frame()
      exit unread && named ? 3 : 0
    }'
}
