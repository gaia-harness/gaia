#!/usr/bin/env bash
# shellcheck shell=bash
#
# simple-commands.sh: finds the commands a shell text runs that hand options to
# one named script, reading the text as the shell groups it. Sourced; defines
# one function and does no work at source time. Bash 3.2 compatible.
#
#   gaia_simple_commands_naming <text> <script name>
#
# Prints each simple command that holds a word ending in the script's file name
# followed by a word starting with `--`: one line per command, its words
# separated by \037 with quotes removed, for a caller to read into an array and
# decide what the command runs. A substitution inside a word shows as `_`, a
# newline as a space, and a word over 400 characters loses its middle.
#
# rc 0 when the text was read; any other rc when it was not: awk failed, or the
# text ends inside a quote, a substitution or a heredoc and holds the name
# followed by `--` somewhere. The caller decides which way that fails.
#
# READ AS COMMANDS: `$( )`, `<( )`, `>( )`, `( )` and backticks, also inside
# double quotes and inside a heredoc with an unquoted delimiter; and the body of
# a heredoc whose opener line also names a shell (`bash <<X`, `cat <<X | sh`).
# READ AS TEXT: quoted words, comments and every other heredoc body.
#
# NOT SEEN: a command that reaches a shell as text (`bash -c`, `eval`, a
# here-string), a heredoc handed to a shell from another line of the command,
# and one handed to another interpreter. A `)` of a `case` arm inside `$( )`
# closes the substitution early.
#
# One awk pass, linear in the text: cutting it in the shell takes bash seconds
# at 60 KB.

gaia_simple_commands_naming() {
  printf '%s\n' "$1" | LC_ALL=C awk -v script_name="$2" '
    # The frames are the nested command contexts. "text" is a heredoc body that
    # only its substitutions make run.
    function open_frame(kind) {
      depth++
      kinds[depth] = kind
      quotes[depth] = ""
      partial[depth] = ""
      in_word[depth] = 0
      counts[depth] = 0
      names_shell[depth] = 0
    }
    function close_frame() {
      end_command()
      if (depth == backtick_depth) backtick_depth = 0
      depth--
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
      words[depth, ++counts[depth]] = base
      sub(/.*\//, "", base)
      if (base ~ /^(bash|sh|zsh|dash|ksh)$/) names_shell[depth] = 1
      partial[depth] = ""
      in_word[depth] = 0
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
    }
    function backtick() {
      if (backtick_depth) {
        while (depth > backtick_depth) close_frame()
        close_frame()
      } else {
        if (kinds[depth] != "text") add("_")
        open_frame("backtick")
        backtick_depth = depth
      }
    }
    # read_opener <index of the first "<">: queue the heredoc and return the
    # index of the last character of its delimiter.
    function read_opener(position,    delimiter, quoted, character) {
      end_word()
      position += 2
      queued++
      queued_strips[queued] = 0
      if (characters[position] == "-") {
        queued_strips[queued] = 1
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
      queued_delimiters[queued] = delimiter
      queued_quoted[queued] = quoted
      return position - 1
    }
    function start_body() {
      if (started == queued) return
      started++
      bodies++
      delimiters[bodies] = queued_delimiters[started]
      strips[bodies] = queued_strips[started]
      bases[bodies] = depth
      skipped[bodies] = 0
      if (feeds_shell) open_frame("body")
      else if (queued_quoted[started]) skipped[bodies] = 1
      else open_frame("text")
    }

    BEGIN {
      single_quote = sprintf("%c", 39)
      named_with_option = script_name
      gsub(/[.]/, "[.]", named_with_option)
      named_with_option = named_with_option "[\"\047]*[ \t]+--"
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
          if (character == "\\") i++
          else if (character == "`") backtick()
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
          if (following != "\n") add(following)
        } else if (character == "`") {
          backtick()
        } else if (character == "$" && following == "(") {
          i++
          add("_")
          open_frame("parentheses")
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
          feeds_shell = names_shell[depth]
          names_shell[depth] = 0
          start_body()
        } else if (character == " " || character == "\t") {
          end_word()
        } else if (character == "#" && !in_word[depth]) {
          i = last - 1
        } else if (character == "&" && in_word[depth] && partial[depth] ~ /[<>]$/) {
          add(character)
        } else if (index(";|&", character)) {
          end_command()
        } else if (character == "(") {
          if (partial[depth] ~ /^[<>]$/) add("_")
          else end_command()
          open_frame("parentheses")
        } else if (character == ")") {
          if (kinds[depth] == "parentheses") close_frame()
          else end_command()
        } else if (character == "<" && following == "<") {
          if (characters[i + 2] == "<") {
            end_word()
            add("<<<")
            i += 2
          } else i = read_opener(i)
        } else if (character == "<" || character == ">") {
          end_word()
          add(character)
        } else add(character)
      }
    }

    END {
      unread = depth > 1 || quotes[1] != "" || bodies || started < queued
      while (depth > 0) close_frame()
      exit unread && named ? 3 : 0
    }'
}
