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
# and the body of a heredoc a shell reads. A shell reads it when the heredoc's
# own pipeline runs one (`bash <<X`, `cat <<X | sh`, `. /dev/stdin <<X`), or
# writes a file, by a redirect or `tee`, that any command on the opener line, an
# earlier one included, hands to a shell or `source`. In a `( )` group, or once a
# compound command has started on the line, a shell run by any pipeline from there
# on counts. A shell named only as an argument does not count, except behind a
# launcher, nor one given `-n` as a word of its own, nor one handed a script file
# with neither `-s` nor `-c` before it. A script file spelled as a lone variable
# or substitution may be an option instead: with no word after it, or `-s` or
# `-c` next, the shell still reads a heredoc of its own pipeline.
# READ AS TEXT: quoted words, comments and every other heredoc body.
# Accepted: text that nothing runs is still read as commands when it is fed to
# `bash -c`, or its file is a script's `<` input or was run earlier on the line,
# or to a script in a lone variable with no argument (`bash "$SCRIPT" <<X`).
#
# NOT SEEN: a command that reaches a shell indirectly: as text (`bash -c`,
# `eval`, a here-string), by a written file executed directly, piped to a shell
# (`cat x.sh | sh`) or spelled another way, by a shell an earlier command set up
# (`S=bash; $S <<X`), from another line or outside the `$( )` that holds the
# shell, behind options such as `-oe pipefail` or a launcher end_word does not
# list, or in another interpreter. A `)` of a `case` arm in `$( )` closes it
# early. Nor options a variable holds: `(bash $S) <<X`, `{ bash $S; } <<X`,
# `if true; then bash $S; fi <<X`, `bash "$S" -x -s <<X`.
#
# One awk pass: cutting the text in the shell takes bash seconds at 60 KB.

gaia_simple_commands_naming() {
  printf '%s\n' "$1" | LC_ALL=C awk -v script_name="$2" '
    # The frames are the nested command contexts. "text" is a heredoc body that
    # only its substitutions make run.
    function open_frame(kind) {
      depth++
      is_target[depth] = 0
      is_arithmetic[depth] = 0
      kinds[depth] = kind
      quotes[depth] = partial[depth] = ""
      in_word[depth] = counts[depth] = names_shell[depth] = is_compound[depth] = 0
      pipeline_start[depth] = queued[bodies]
      reset_command()
    }
    # reset_command: what is known about the command in hand. runs_from and
    # writes_from are the word index of a shell (or source) and of tee.
    function reset_command() {
      command_found[depth] = 0
      is_launched[depth] = 0
      runs_from[depth] = 0
      writes_from[depth] = 0
      is_shell[depth] = 0
      inputs[depth] = ""
    }
    function close_frame() {
      end_command()
      if (depth == ticks[1]) ticks[1] = 0
      if (depth == ticks[2]) ticks[2] = 0
      depth--
      if (kinds[depth + 1] == "group" && names_shell[depth + 1]) names_shell[depth] = 1
    }
    # open_group: ( ), <( ) or >( ), whose heredocs a shell run beside it on
    # the line can read, and the other way round.
    function open_group(    outer) {
      outer = depth
      open_frame("group")
      names_shell[depth] = names_shell[outer]
      pipeline_start[depth] = pipeline_start[outer]
      is_arithmetic[depth] = is_arithmetic[outer]
    }
    # settle_heredocs: give each heredoc of the pipeline that just ended the
    # shell and the written files seen in it.
    function settle_heredocs(    entry) {
      for (entry = settled[bodies] + 1; entry <= queued[bodies]; entry++) {
        queued_feeds[bodies, entry] = names_shell[depth]
        queued_writes[bodies, entry] = written
      }
      settled[bodies] = queued[bodies]
      written = ""
    }
    # end_pipeline: a shell run so far on the line does not read a heredoc
    # opened after this separator. It may in a group, or once a command that
    # starts with a word such as "if" stands on the line, since the end of a
    # compound command is not tracked. A separator inside a substitution opened
    # after the heredoc does not end the pipeline of that heredoc.
    function end_pipeline() {
      pipeline_start[depth] = queued[bodies]
      if (is_compound[depth] || kinds[depth] == "group") return
      if (settled[bodies] == queued[bodies] || queued_depth[bodies, settled[bodies] + 1] >= depth) settle_heredocs()
      names_shell[depth] = 0
    }
    # end_line: a heredoc also feeds a shell when a command of its opener line
    # runs a file its pipeline wrote.
    function end_line(    entry, position, total, files) {
      settle_heredocs()
      for (entry = started[bodies] + 1; entry <= queued[bodies]; entry++) {
        total = split(queued_writes[bodies, entry], files, "\037")
        # Neither name is a written file; every list starts with an empty one.
        delete ran[""]; delete ran["/dev/null"]
        for (position = 1; position <= total; position++)
          if (files[position] in ran) queued_feeds[bodies, entry] = 1
      }
      split("", ran)
    }
    function file_name(word) {
      sub(/^([.]\/)+/, "", word)
      return word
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
        if (target_operator[depth] == "<") inputs[depth] = inputs[depth] "\037" file_name(base)
        else written = written "\037" file_name(base)
        return
      }
      if (base == "/dev/stdin" && words[depth, counts[depth]] ~ /^(source|[.])$/) names_shell[depth] = 1
      words[depth, ++counts[depth]] = base
      # Only the command word runs a program; behind a launcher, any word may.
      if (command_found[depth] && !is_launched[depth]) return
      if (base ~ /^([{]|if|while|until|for|case|select|function)$/) is_compound[depth] = 1
      if (base ~ /^([A-Za-z_][A-Za-z0-9_]*[+]?=.*|-.*|!|[{]|exec|coproc|if|while|until|then|do|else|elif|time)$/) return
      sub(/.*\//, "", base)
      if (base ~ /^(command|builtin|env|flock|nice|nohup|setsid|stdbuf|sudo|timeout|xargs)$/) {
        is_launched[depth] = 1
        return
      }
      command_found[depth] = 1
      if (base ~ /^(bash|sh|zsh|dash|ksh|[$][{]?(SHELL|BASH)[}]?)$/) {
        shell_named_before[depth] = names_shell[depth]
        names_shell[depth] = 1
        is_shell[depth] = 1
        runs_from[depth] = counts[depth]
      } else if (base == "source" || base == ".") runs_from[depth] = counts[depth]
      else if (base == "tee") writes_from[depth] = counts[depth]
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
      target_operator[depth] = characters[position]
      while (index("<>&|", characters[position + 1])) position++
      is_target[depth] = 1
      return position
    }
    function is_script(word) {
      return word == script_name || substr(word, length(word) - length(script_name)) == "/" script_name
    }
    # note_files: the file this command hands a shell, and those tee writes.
    function note_files(    position, total, files, word, reads_input) {
      if (runs_from[depth]) {
        for (position = runs_from[depth] + 1; position <= counts[depth]; position++) {
          word = words[depth, position]
          if (word ~ /^([-+][A-Za-z]*[oO]|--rcfile|--init-file)$/) position++
          # A shell given -n only parses, so it runs neither a file nor its input.
          else if (word == "-n" && is_shell[depth]) { names_shell[depth] = shell_named_before[depth]; return }
          else if (word ~ /^-[A-Za-z]*[cs][A-Za-z]*$/) reads_input = 1
          else if (word !~ /^[-+]/) {
            ran[file_name(word)] = 1
            if (is_shell[depth] && !reads_input && word !~ /^(\/dev\/stdin|\/dev\/fd\/0|\/proc\/self\/fd\/0)$/) {
              # A lone variable or substitution may be an option, not a script:
              # with nothing after it, only a heredoc of this pipeline counts, so
              # that a loop running "$file" does not make a later heredoc commands.
              if (word !~ /^([$][^\/]*|_)$/ ||
                  (position < counts[depth] ? words[depth, position + 1] !~ /^-[A-Za-z]*[cs][A-Za-z]*$/ : queued[bodies] == pipeline_start[depth]))
                names_shell[depth] = shell_named_before[depth]
            }
            break
          }
        }
        total = split(inputs[depth], files, "\037")
        for (position = 1; position <= total; position++) ran[files[position]] = 1
      }
      if (writes_from[depth])
        for (position = writes_from[depth] + 1; position <= counts[depth]; position++)
          if (words[depth, position] !~ /^-/) written = written "\037" file_name(words[depth, position])
    }
    function end_command(    position, found, line) {
      end_word()
      note_files()
      reset_command()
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
      queued_strips[bodies, queued[bodies]] = characters[position] == "-"
      if (characters[position] == "-") position++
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
      queued_depth[bodies, queued[bodies]] = depth
      return position - 1
    }
    function start_body(    from, entry) {
      if (started[bodies] == queued[bodies]) return
      from = bodies
      entry = ++started[from]
      bodies++
      queued[bodies] = started[bodies] = settled[bodies] = 0
      delimiters[bodies] = queued_delimiters[from, entry]
      strips[bodies] = queued_strips[from, entry]
      bases[bodies] = depth
      skipped[bodies] = 0
      if (queued_feeds[from, entry]) open_frame("body")
      else if (queued_quoted[from, entry]) skipped[bodies] = 1
      else open_frame("text")
    }

    BEGIN {
      single_quote = sprintf("%c", 39)
      named_with_option = script_name
      gsub(/[.]/, "[.]", named_with_option)
      named_with_option = named_with_option "[\"\047]*([ \t]+--|[ \t]*[\\\\]$)"
      bodies = queued[0] = started[0] = settled[0] = 0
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
          end_line()
          names_shell[depth] = 0
          is_compound[depth] = 0
          pipeline_start[depth] = queued[bodies]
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
          # "|&" is a pipe too.
          if ((character != "|" || following == "|") && !(character == "&" && characters[i - 1] == "|")) end_pipeline()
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
