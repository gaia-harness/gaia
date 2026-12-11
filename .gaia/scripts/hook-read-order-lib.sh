#!/usr/bin/env bash
# shellcheck shell=bash
#
# hook-read-order-lib.sh: the walk of a hook script that
# .gaia/scripts/lint-hook-jq-availability.sh reads to order a hook's
# jq-availability arm against its shared payload reader calls. Sourced; defines
# a function and does no work at source time. Bash 3.2 compatible.

# payload_read_order <hook_script_path> [every_line]
#
# Walk the script in the order it runs, entering a function of its own where it
# is called and skipping it where it is only defined. Print `armed` when a
# gaia_require_jq call that runs on every path is reached first, `read` when a
# shared payload reader call is, `conditional` when that read follows only an
# arm some path skips, and nothing when the walk reaches neither. A function
# entered any other way (a trap, a name held in a variable) is not followed.
# Returns awk's status, so a walk that could not run is not an empty answer.
#
# An arm is conditional after `&&`, `||`, `then`, `else`, `do` or `case` on its
# line, on a line following a trailing `&&`, `||` or `|`, after a `return` in
# the same function body, in a subshell (`( )`, `$( )`, backticks, either side
# of a pipe, a `&` job, a `name() ( )` function body), or on a line indented unlike its scope (the file's top
# level, or the first line of the function holding it). So an unindented block
# body reads as unconditional, as a function body whose `}` is indented unlike
# its header reads as longer than it is. The then-body of an
# `if [[ "${BASH_SOURCE[0]}" == "${0}" ]]` guard is in the guard's own scope,
# since a hook is always executed; its `else` or `elif` body is not.
#
# `command`, `builtin` and `exec` skip shell functions, so a call after one is
# no arm and enters no function; it still counts as a reader call.
#
# With every_line set, read every line whatever runs it: print `arm` when the
# script calls gaia_require_jq anywhere and `read` when it calls a reader.
#
# A call is a COMMAND WORD, never a mention. Every armed hook carries a loader
# block naming the shared function in `if ! type gaia_require_jq ...`, so a
# match anywhere on the line would grade a hook that copies the loader and
# omits the call as armed.
payload_read_order() {
  awk -v every="${2:-0}" '
    # Blank the separators a quoted string holds, so message text is no command.
    # A double-quoted string holding a command substitution keeps them.
    function mask(line,    result, quoted) {
      result = ""
      while (match(line, /"(\\.|[^"\\])*"|\047[^\047]*\047/)) {
        quoted = substr(line, RSTART, RLENGTH)
        if (quoted ~ /^"/ && quoted ~ /\$\(|`/) gsub(/#/, "_", quoted)
        else gsub(/[;&|(){}`#]/, "_", quoted)
        result = result substr(line, 1, RSTART - 1) quoted
        line = substr(line, RSTART + RLENGTH)
      }
      result = result line
      sub(/(^|[[:space:]])#.*$/, "", result)
      return result
    }
    function visit(number, inherited, scope,    line, segment, delimiter, previous, chained, blocked, name, body, depth, tick, external, skips, left) {
      line = text[number]
      if (number in subshell_header) line = subshell_header[number]
      else if ((number in header) && !sub(/^[^{]*\{[[:space:]]*/, "", line)) line = ""
      chained = (number in continued)
      blocked = 0
      depth = 0
      tick = 0
      delimiter = ""
      while (line != "" && verdict == "") {
        previous = delimiter
        delimiter = ""
        segment = line
        line = ""
        if (match(segment, /&&|\|\||[;&|(){}`]/)) {
          delimiter = substr(segment, RSTART, RLENGTH)
          line = substr(segment, RSTART + RLENGTH)
          segment = substr(segment, 1, RSTART - 1)
        }
        if (previous == "(") depth++
        else if (previous == ")" && depth) depth--
        else if (previous == "`") tick = !tick
        sub(/^[[:space:]]+/, "", segment)
        external = 0
        while (match(segment, /^(if|elif|while|until|then|else|do|!|command|builtin|exec|time|[A-Za-z_][A-Za-z0-9_]*[+]?=("[^"]*"|[^[:space:]]*))[[:space:]]+/)) {
          if (substr(segment, 1, RLENGTH) ~ /^(then|else|do|elif)[[:space:]]/) blocked = 1
          if (substr(segment, 1, RLENGTH) ~ /^(command|builtin|exec)[[:space:]]/) external = 1
          segment = substr(segment, RLENGTH + 1)
        }
        if (segment ~ /^case[[:space:]]/) blocked = 1
        name = segment
        sub(/[[:space:]].*$/, "", name)
        skips = inherited || blocked || chained || returned || depth || tick || previous == "|" || delimiter == "|" || (delimiter == "&" && segment !~ /[<>]$/ && line !~ /^>/) || (!(number in header) && indent[number] != scope)
        if (name ~ /^gaia_hook_payload_read(_[A-Za-z0-9_]*)?$/) {
          if (every) found_read = 1
          else { verdict = skippable ? "conditional" : "read"; return }
        } else if (!external && name == "gaia_require_jq" && segment ~ /^gaia_require_jq[[:space:]]/) {
          if (every) found_arm = 1
          else if (skips) skippable = 1
          else { verdict = "armed"; return }
        } else if (!every && !external && (name in first) && !(name in active)) {
          active[name] = 1
          left = returned
          returned = 0
          for (body = first[name]; body <= last[name] && verdict == ""; body++) {
            visit(body, skips || (name in subshell_body), inner[name])
          }
          returned = left
          delete active[name]
        }
        # Only a `return` lets the script reach a read past the arm it skipped;
        # an `exit` ends the hook before any.
        if (name == "return") returned = 1
        if (delimiter == "&&" || delimiter == "||") chained = 1
        else if (delimiter == ";") chained = 0
        else if (delimiter == "{" && chained) blocked = 1
      }
    }
    {
      indent[NR] = $0
      sub(/[^[:space:]].*$/, "", indent[NR])
      raw[NR] = $0
      line = $0
      sub(/^[[:space:]]+/, "", line)
      if (line ~ /^#/) line = ""
      text[NR] = mask(line)
      # A hook is always executed, so the body of a run-only-when-executed
      # guard sits in the scope of the guard itself.
      if (guard_open && line ~ /^(fi|else|elif)([[:space:];]|$)/ && indent[NR] == guard_indent) guard_open = 0
      if (guard_open && line != "") {
        if (body_indent == "") body_indent = indent[NR]
        if (indent[NR] == body_indent) indent[NR] = guard_indent
      }
      if (line ~ /^if \[\[? "?\$\{BASH_SOURCE\[0\]\}"? ==? "?\$\{?0\}?"? \]\]?; then$/) {
        guard_open = 1
        guard_indent = indent[NR]
        body_indent = ""
      }
      if (chain_open) continued[NR] = 1
      if (text[NR] != "") chain_open = (text[NR] ~ /(&&|\|)[[:space:]]*\\?[[:space:]]*$/)
    }
    END {
      for (number = 1; number <= NR; number++) {
        if (!match(text[number], /^(function[[:space:]]+[A-Za-z_][A-Za-z0-9_]*([[:space:]]*\(\))?|[A-Za-z_][A-Za-z0-9_]*[[:space:]]*\(\))/)) continue
        name = substr(text[number], 1, RLENGTH)
        rest = substr(text[number], RLENGTH + 1)
        sub(/^function[[:space:]]+/, "", name)
        sub(/[[:space:]]*(\(\))?$/, "", name)
        sub(/^[[:space:]]+/, "", rest)
        opener = rest
        for (body = number + 1; opener == "" && body <= NR; body++) {
          opener = text[body]
          sub(/^[[:space:]]+/, "", opener)
        }
        # A header whose braces, or whose parentheses for a subshell body,
        # balance on its own line is the whole function, whatever follows.
        braces = text[number]
        gsub(/\$\{[^{}]*\}/, "", braces)
        closer = "}"
        if (opener ~ /^\(/) {
          closer = ")"
          subshell_body[name] = 1
          subshell_header[number] = rest
          braces = rest
          opened = gsub(/\(/, "", braces)
          closed = gsub(/\)/, "", braces)
        } else {
          opened = gsub(/\{/, "", braces)
          closed = gsub(/\}/, "", braces)
        }
        end_number = number
        if (opened == 0 || opened != closed) {
          for (end_number = number + 1; end_number < NR; end_number++) {
            if (index(raw[end_number], indent[number] closer) == 1) break
          }
        }
        header[number] = 1
        first[name] = number
        last[name] = end_number
        inner[name] = indent[number]
        for (body = number + 1; body < end_number; body++) {
          if (text[body] != "" && text[body] != "{") { inner[name] = indent[body]; break }
        }
        for (body = number; body <= end_number; body++) inside[body] = 1
      }
      for (number = 1; number <= NR && verdict == ""; number++) {
        if (every || !(number in inside)) visit(number, 0, "")
      }
      if (every) print (found_arm ? "arm " : "") (found_read ? "read" : "")
      else print verdict
    }
  ' "$1"
}
