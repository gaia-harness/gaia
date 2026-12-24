#!/usr/bin/env bats

# Tests for which text .claude/hooks/block-rm-rf.sh reads as the targets of an
# `rm`: where a segment ends when the command holds quotes, and where a target
# ends when a shell character touches it. block-rm-rf.bats covers which targets
# are denied.
#
# The rule for a segment: a target counts only when it is an operand of that `rm`. A separator
# inside quotes is part of an operand and ends nothing. A quote character with no
# quoting force (in a heredoc body, in a comment, after a backslash) changes
# nothing about where the segment ends.

setup() {
  . "$BATS_TEST_DIRNAME/helpers/rm-guard.sh"
  rm_guard_setup
}

@test "the rm segment ends at the same separator wherever an earlier quote sits" {
  local failed=0 position quote separator before label
  # Every combination of: where the quote sits before the rm, which quote it is,
  # which separator follows the rm, and whose operand the `.` is.
  for position in none heredoc comment escaped quoted-lines; do
    for quote in "'" '"'; do
      case "$position" in
        none) before='echo one' ;;
        heredoc) before="git commit -F - <<E"$'\n'"the audit${quote}s rewrite"$'\n'"E" ;;
        comment) before="# don${quote}t keep it" ;;
        escaped) before="echo it\\${quote}s" ;;
        quoted-lines) before="echo ${quote}one"$'\n'"two${quote}" ;;
      esac
      for separator in ';' '&' '&&' '|' '||'; do
        label="$position $quote $separator"
        expect_rm_verdict "$label, . belongs to the next command" allow \
          "$before"$'\n'"rm -f notes.txt $separator git diff -- ." || failed=1
        expect_rm_verdict "$label, . belongs to the rm" deny \
          "$before"$'\n'"rm -f notes.txt ${quote}${separator}${quote} ." \
          "BLOCKED: rm -f of cwd ('.') is forbidden." || failed=1
      done
    done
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

@test "an rm of the working directory is denied after or inside text with unpaired quotes" {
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
  # A # inside nested quotes starts no comment, so the quotes after it still count.
  expect_rm_verdict "a # inside nested quotes" deny \
    "echo \"\$(echo \"a # b\")\"; rm -rf ';' ." "$reason" || failed=1
  [ "$failed" -eq 0 ]
}
