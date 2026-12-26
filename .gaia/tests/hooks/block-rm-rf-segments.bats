#!/usr/bin/env bats

# Tests for which text .claude/hooks/block-rm-rf.sh reads as the targets of an
# `rm`: where a segment ends when the command holds quotes, and where a target
# ends when a shell character touches it. block-rm-rf.bats covers which targets
# are denied.
#
# The rule for a segment: a target counts only when it is an operand of that
# `rm`. A separator inside quotes is part of an operand and ends nothing. A quote
# character with no quoting force (in a heredoc body, in a comment, after a
# backslash) changes nothing about where the segment ends.

setup() {
  . "$BATS_TEST_DIRNAME/helpers/rm-guard.sh"
  rm_guard_setup
}

@test "the rm segment ends at the same separator wherever an earlier quote sits" {
  local failed=0 position quote separator before after label
  # Every combination of: where the quote sits before the rm, which quote it is,
  # which separator follows the rm, and whose operand the `.` is.
  for position in none heredoc second-heredoc nested-heredoc nested-heredoc-tabs comment escaped quoted-lines; do
    for quote in "'" '"'; do
      after=''
      case "$position" in
        none) before='echo one' ;;
        heredoc) before="git commit -F - <<E"$'\n'"the audit${quote}s rewrite"$'\n'"E" ;;
        second-heredoc) before="cat <<E - <<F"$'\n'"one"$'\n'"E"$'\n'"the audit${quote}s rewrite"$'\n'"F" ;;
        nested-heredoc)
          before="bash <<'OUTER'"$'\n'"cat <<E"$'\n'"the audit${quote}s rewrite"$'\n'"E"
          after=$'\n'OUTER
          ;;
        nested-heredoc-tabs)
          before="bash <<'OUTER'"$'\n'"cat <<-E"$'\n\t'"the audit${quote}s rewrite"$'\n\t'"E"
          after=$'\n'OUTER
          ;;
        comment) before="# don${quote}t keep it" ;;
        escaped) before="echo it\\${quote}s" ;;
        quoted-lines) before="echo ${quote}one"$'\n'"two${quote}" ;;
      esac
      for separator in ';' '&' '&&' '|' '||'; do
        label="$position $quote $separator"
        expect_rm_verdict "$label, . belongs to the next command" allow \
          "$before"$'\n'"rm -f notes.txt $separator git diff -- .$after" || failed=1
        expect_rm_verdict "$label, . belongs to the rm" deny \
          "$before"$'\n'"rm -f notes.txt ${quote}${separator}${quote} .$after" \
          "BLOCKED: rm -f of cwd ('.') is forbidden." || failed=1
      done
    done
  done
  [ "$failed" -eq 0 ]
}

@test "a target after a command substitution is judged, and a target of the next command is not" {
  local failed=0 inner shape operand
  # Every combination of what ends a command inside the substitution and how the
  # substitution is written. The rm it is an operand of goes on after it.
  for inner in 'a | b' 'a; b' 'a && b' 'a & b' $'a\nb' 'a; $(b | c)' $'cat <<E\nx; y\nE\n'; do
    for shape in '"$(@)"' '$(@)' '"`@`"' '`@`' '<(@)' '"x$(@)/y"'; do
      operand="${shape%%@*}$inner${shape#*@}"
      expect_rm_verdict "$operand, then ." deny "rm -rf $operand ." "BLOCKED: rm -rf of cwd ('.') is forbidden." || failed=1
      expect_rm_verdict "$operand, then dist" allow "rm -rf $operand dist" || failed=1
      expect_rm_verdict "$operand, then the next command" allow "rm -rf $operand; ls ." || failed=1
    done
  done
  expect_rm_verdict "the flag after a substitution" deny 'rm "$(a; b)" -rf ~' || failed=1
  expect_rm_verdict "an rm inside a substitution, with one of its own" deny 'echo "$(rm -rf "$(a | b)" .)"' || failed=1
  expect_rm_verdict "an rm inside a substitution, then the next command" allow 'echo "$(rm -rf dist; ls .)"' || failed=1
  expect_rm_verdict "an extended glob" deny 'rm -rf !(a|b) .' || failed=1
  expect_rm_verdict "a line break in a substitution inside a glob" deny 'rm -rf !(a$(b'$'\n''c)) .' || failed=1
  expect_rm_verdict "an rm in nested backticks" deny 'echo `echo \`rm -rf .\``' || failed=1
  expect_rm_verdict "a computed name after ./" allow 'rm -rf ./`cat name | head -1`' || failed=1
  # Parentheses and backticks in the text of a file join no lines.
  expect_rm_verdict "a call that spans lines" allow \
    "cat > a.js <<'E'"$'\n'"run('rm -rf dist', list("$'\n'"  a), '.')"$'\n'E || failed=1
  expect_rm_verdict "a nested call that spans lines" allow \
    "cat > a.js <<'E'"$'\n'"run('rm -rf dist', list(\$("$'\n'"  a)), '.')"$'\n'E || failed=1
  expect_rm_verdict "backticks on two lines of prose" allow \
    "cat > a.md <<'E'"$'\n'"Use rm -rf dist\` here"$'\n'"and \` there . ok"$'\n'E || failed=1
  expect_rm_verdict "a separator inside a parameter expansion" deny 'rm -rf ${a#;} .' || failed=1
  [ "$failed" -eq 0 ]
}

@test "an escaped separator ends no rm, except for a find action, ssh and eval" {
  local failed=0 operand separator command action
  # Every combination of what the rm names first and the separator escaped after
  # it, inside that word or as a word of its own.
  for operand in notes.txt "don\\'t" 'a\"b' '"a\"b"' "\$'it\\'s'"; do
    for separator in '\;' '\&' '\|' ' \;' ' \&' ' \|' '\;x' ' \;x'; do
      command="rm -rf $operand$separator"
      expect_rm_verdict "$command, then ." deny "$command ." "BLOCKED: rm -rf of cwd ('.') is forbidden." || failed=1
      expect_rm_verdict "$command, then dist" allow "$command dist" || failed=1
      expect_rm_verdict "$command, then the next command" allow "$command; ls ." || failed=1
    done
  done
  expect_rm_verdict "a find with no path" allow 'find -exec rm -rf {} \; -o -path .git' || failed=1
  expect_rm_verdict "a find named by a variable" allow '"$FIND" . -exec rm -rf {} \; -o -path .git' || failed=1
  expect_rm_verdict "an action word in a quoted operand" deny 'rm -rf "x -exec y" a \; .' || failed=1
  expect_rm_verdict "a substitution inside a find action" allow 'find . -exec rm -rf "$(a | b)" \; -o -path .git' || failed=1
  expect_rm_verdict "the flag after an escaped separator" deny "rm don\\'t\\; -rf ~" || failed=1
  # What follows the \; that ends an action belongs to find.
  for action in -exec -execdir -ok -okdir; do
    expect_rm_verdict "find $action" allow "find . $action rm -rf {} \\; -o -path .git -prune" || failed=1
    expect_rm_verdict "a second $action" allow "find . $action echo {} \\; $action rm -rf {} \\; -o -path .git" || failed=1
    expect_rm_verdict "find $action on a continued line" allow \
      "find . \\"$'\n'"  $action rm -rf {} \\; \\"$'\n'"  -o -path .git -prune" || failed=1
    expect_rm_verdict "a line break right after the \\; of $action" allow \
      "find . $action rm -rf {} \\;\\"$'\n'" -o -path .git -prune" || failed=1
    expect_rm_verdict "a quoted script on lines of its own in $action" allow \
      "find . $action bash -c '"$'\n'"rm -rf \"\$1\"' _ {} \\; -o -path .git -prune" || failed=1
    expect_rm_verdict "a target inside find $action" deny "find . $action rm -rf .git \\;" || failed=1
    expect_rm_verdict "an rm after find $action" deny "find . $action echo {} \\; ; rm -rf a \\; ." || failed=1
    expect_rm_verdict "an rm on the line after find $action" deny "find . $action echo {} +"$'\n'"rm -rf a \\; ." || failed=1
  done
  expect_rm_verdict "an operand named eval" deny "rm -rf don\\'t eval \\; ." || failed=1
  # These two hand the bare separator to a shell, where it ends the rm.
  for command in 'ssh host' eval; do
    for separator in '\;' '\&\&' '\|'; do
      expect_rm_verdict "$command $separator, . belongs to the next command" allow "$command rm -rf dist $separator ls ." || failed=1
      expect_rm_verdict "$command $separator, . belongs to the rm" deny "$command rm -rf . $separator ls" || failed=1
    done
    expect_rm_verdict "$command in parentheses" allow "($command rm -rf dist \\; ls .)" || failed=1
    expect_rm_verdict "$command in a substitution" allow "x=\$($command rm -rf dist \\; ls .)" || failed=1
    expect_rm_verdict "$command after a substitution" allow "$command \"\$(a | b)\" rm -rf dist \\; ls ." || failed=1
    expect_rm_verdict "an rm in a substitution of $command" deny "$command \"\$(rm -rf a \\; .)\"" || failed=1
    expect_rm_verdict "a separator still escaped after $command" deny "$command rm -rf a\\\\\\; ." || failed=1
    expect_rm_verdict "a separator after an escaped backslash in $command" allow "$command rm -rf a\\\\\\\\\\; ls ." || failed=1
    expect_rm_verdict "an rm after $command" deny "$command ls; rm -rf a \\; ." || failed=1
  done
  [ "$failed" -eq 0 ]
}

@test "a target of the command after the rm is not judged, whatever kind of target it is" {
  local failed=0 before="# don't keep it"$'\n'
  expect_rm_verdict "home directory" allow "${before}rm -f notes.txt && ls ~" || failed=1
  expect_rm_verdict "absolute path" allow "${before}rm -f notes.txt; cat /etc/hosts" || failed=1
  expect_rm_verdict "a piped commit whose message has an apostrophe" allow \
    "git commit -F - <<'E' 2>&1 | tail -3"$'\n'"the audit's rewrite"$'\n'"E"$'\n'"rm -f notes.txt; git diff -- ." || failed=1
  [ "$failed" -eq 0 ]
}

@test "a target keeps its verdict when a shell character touches it with no space" {
  local failed=0 target verdict shape command
  # Every combination of a target and what touches it. The target decides alone.
  for target in . ./ '*' '~' '$HOME' '${HOME}' '"$HOME"' '$PWD' .git .claude node_modules /etc dist build/output '$(pwd)'; do
    case "$target" in dist | build/output | '$(pwd)') verdict=allow ;; *) verdict=deny ;; esac
    for shape in '(@)' '$(@)' '"$(@)"' '`@`' '(cd x && (@))' '@;ls' '@&' '@|cat' '@<in' '@>out' '@>>out' '(@>out)'; do
      command="${shape%%@*}rm -rf $target${shape#*@}"
      expect_rm_verdict "$command" "$verdict" "$command" || failed=1
    done
  done
  [ "$failed" -eq 0 ]
}

@test "a target refused as written stays refused, and a name ending in a parenthesis stays allowed" {
  local failed=0
  expect_rm_verdict "an absolute path ending in a substitution" deny 'rm -rf /tmp/$(pwd)' || failed=1
  expect_rm_verdict "a home path ending in a parenthesis" deny 'rm -rf ~/x)' || failed=1
  expect_rm_verdict "a quoted name ending in a parenthesis" allow 'rm -rf "notes(old)"' || failed=1
  expect_rm_verdict "output sent to a file" allow 'rm -rf dist >out 2>&1' || failed=1
  [ "$failed" -eq 0 ]
}

@test "an rm of the working directory is denied whatever quotes, comments or heredocs surround it" {
  local failed=0 reason="of cwd ('.') is forbidden."
  expect_rm_verdict "rm -rf ." deny 'rm -rf .' "$reason" || failed=1
  expect_rm_verdict "rm -rf ./" deny 'rm -rf ./' "$reason" || failed=1
  expect_rm_verdict "a . on a continued line" deny 'rm -rf \'$'\n''.' "$reason" || failed=1
  expect_rm_verdict "a . after another operand" deny 'rm -rf notes.txt .' "$reason" || failed=1
  expect_rm_verdict "a . after a quoted separator" deny 'rm -rf ";" .' "$reason" || failed=1
  expect_rm_verdict "a . after an escaped separator in double quotes" deny 'rm -rf "\;" .' "$reason" || failed=1
  expect_rm_verdict "the line after a heredoc holding one apostrophe" deny \
    "cat <<'E'"$'\n'"the audit's rewrite"$'\n'"E"$'\n'"rm -rf ." "$reason" || failed=1
  expect_rm_verdict "the body of a heredoc fed to bash" deny \
    "bash <<'E'"$'\n'"rm -rf \";\" ."$'\n'"E" "$reason" || failed=1
  expect_rm_verdict "the line after a comment ending in a backslash" deny \
    '# note \'$'\n''rm -rf ";" .' "$reason" || failed=1
  # The outer terminator ends every body inside it, as it does in the shell.
  expect_rm_verdict "the line after a heredoc whose inner heredoc never ends" deny \
    "cat <<'E'"$'\n'"cat <<-F"$'\n'"the audit's rewrite"$'\n'"E"$'\n'"rm -rf ';' ." "$reason" || failed=1
  # A # inside nested quotes starts no comment, so the quotes after it still count.
  expect_rm_verdict "a # inside nested quotes" deny \
    "echo \"\$(echo \"a # b\")\"; rm -rf ';' ." "$reason" || failed=1
  [ "$failed" -eq 0 ]
}

@test "a # in a regex group or an extended glob starts no comment" {
  local failed=0 before
  for before in '[[ $x =~ ^(#|a) ]]' '[[ $x =~ ^[[:space:]]*(#|$) ]]' '[[ $x =~ (#|a) ]]' \
    '[[ $x =~ (a)|(#) ]]' '[[ $x =~ a|(#) ]]' '[[ $x =~ ( #) ]]' '[[ $x =~ ((#)) ]]' \
    'echo !(#*)' 'echo @(#a)' 'echo ?(#)' 'echo *(a|#b)' 'echo +( #)' 'echo @(a|(#))'; do
    expect_rm_verdict "$before" deny "$before; rm -rf \";\" ." "of cwd ('.') is forbidden." || failed=1
  done
  expect_rm_verdict "inside the glob operand" deny 'rm -rf !(#*) "a&b" ~' || failed=1
  # After the parenthesis of a subshell, a substitution or an array, # still starts one.
  for before in '(' 'x=$(' 'cat <(' 'tee >(' 'a=('; do
    expect_rm_verdict "a comment after $before" deny \
      "$before# don't"$'\n'"); rm -rf \";\" ." "of cwd ('.') is forbidden." || failed=1
  done
  [ "$failed" -eq 0 ]
}
