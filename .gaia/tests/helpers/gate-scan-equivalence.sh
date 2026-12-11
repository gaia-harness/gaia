# shellcheck shell=bash
# File-wide: the inputs are literal command text, `$` and backslashes
# included, and GAIA_WRITE_TARGET_CARRY is read by the tokenizer under test.
# shellcheck disable=SC1003,SC2016,SC2034
#
# gate-scan-equivalence.sh <hooks-lib-dir> <reference>: run each of the gate's
# word readings live and frozen (<reference>, the old_ functions) over one
# shared input set, and print `differ <reading>: <input>` for every input whose
# outputs differ, then `compared <reading> <count>` for each reading and
# `inputs <count>`. Run by .gaia/tests/hooks/gate-scan-equivalence.bats under
# the running bash and, where /bin/bash is 3.2, that bash too, so a difference
# only one bash shows still fails.
#
# Maintainer-only: .gaia/tests is release-excluded wholesale.

library="$1"
# shellcheck source=/dev/null
. "$library/audit-loop-write-scan.sh" || exit 90
# shellcheck source=/dev/null
. "$library/bash-write-target.sh" || exit 90
# shellcheck source=/dev/null
. "$library/autonomy-statements.sh" || exit 90
# shellcheck source=/dev/null
. "$library/autonomy-assignments.sh" || exit 90
# shellcheck source=/dev/null
. "$2" || exit 90

calls=''
record_call() {
  calls="$calls<$1>"
  return 1
}
record_hit() {
  calls="$calls<$1>"
  case "$1" in *.claude/hooks* | *CLAUDE.md*) return 0 ;; esac
  return 1
}

scan_view() {
  printf 'W:%s\n' "${SCAN_WORDS[@]+"${SCAN_WORDS[@]}"}"
  printf 'T:%s\nB:%s\nS:%s\n' "$SCAN_TARGETS" "$SCAN_BARE" "$SCAN_SOUND"
}
writes_view() { # <prefix> <text> <predicate>
  local status=0
  calls=''
  "$1"gaia_bash_command_writes_target "$2" "$3" || status=$?
  printf 'status=%s calls=%s' "$status" "$calls"
}
tokens_view() { # <prefix> <text> <carry>
  local tokens=()
  GAIA_WRITE_TARGET_CARRY=$3
  GAIA_WRITE_TARGET_QUOTE=''
  GAIA_WRITE_TARGET_UNREAD=0
  "$1"gaia_write_target_tokenize_command "$2"
  printf '[%s]' "${tokens[@]+"${tokens[@]}"}"
  printf 'quote=%s unread=%s' "$GAIA_WRITE_TARGET_QUOTE" "$GAIA_WRITE_TARGET_UNREAD"
}
words_view() {
  local status=0
  "$1"gaia_safe_read_words "$2" || status=$?
  printf 'status=%s' "$status"
  printf '[%s]' "${GAIA_SAFE_WORDS[@]+"${GAIA_SAFE_WORDS[@]}"}"
}
split_view() {
  local status=0
  if [ "$1" = old_ ]; then
    old_gaia_autonomy_assignment_words "$2" || status=$?
    printf 'status=%s' "$status"
    printf '[%s]' "${GAIA_SAFE_WORDS[@]+"${GAIA_SAFE_WORDS[@]}"}"
  else
    _gaia_autonomy_assignment_words "$2" || status=$?
    printf 'status=%s' "$status"
    printf '[%s]' "${_GAIA_AUTONOMY_ASSIGNMENT_WORDS[@]+"${_GAIA_AUTONOMY_ASSIGNMENT_WORDS[@]}"}"
  fi
}

compared_scan=0 compared_writes=0 compared_tokens=0 compared_words=0 compared_split=0
differ() { printf 'differ %s: %q\n' "$1" "${2:0:160}"; }

compare() {
  local text="$1" old new predicate carry
  old_shell_scan "$text"
  old=$(scan_view)
  shell_scan "$text"
  new=$(scan_view)
  [ "$old" = "$new" ] || differ scan "$text"
  compared_scan=$((compared_scan + 1))
  for predicate in record_call record_hit; do
    [ "$(writes_view old_ "$text" "$predicate")" = "$(writes_view '' "$text" "$predicate")" ] || differ "writes $predicate" "$text"
  done
  compared_writes=$((compared_writes + 1))
  for carry in 1 0; do
    [ "$(tokens_view old_ "$text" "$carry")" = "$(tokens_view '' "$text" "$carry")" ] || differ "tokens carry=$carry" "$text"
  done
  compared_tokens=$((compared_tokens + 1))
  [ "$(words_view old_ "$text")" = "$(words_view '' "$text")" ] || differ words "$text"
  compared_words=$((compared_words + 1))
  [ "$(split_view old_ "$text")" = "$(split_view '' "$text")" ] || differ split "$text"
  compared_split=$((compared_split + 1))
}

repeat() { # <count> <text>
  local index result=''
  for ((index = 0; index < $1; index++)); do result="$result$2"; done
  printf '%s' "$result"
}

inputs=(
  '' 'a' 'echo hi > out' 'printf x >| .claude/hooks/h.sh' 'a 2>&1 b' 'x >&2' 'x >& f' 'x >>f' 'x >(tee f)' 'cmd 2> err'
  "echo 'it''s' \"a \\\"b\\\" \$(c) \`d\`\" e" 'echo "$x" "$(y)" "${z}"' 'a\ b c\' "echo # comment 'x' here" 'a#b c'
  'cat <<EOF' 'cat <<<word' 'cat <<-EOF' 'a <b' 'a<<<b'
  $'line1\nline2 > f\n\n# c\nx' $'echo "multi\nline" > "o u t"' $'a;b&c|d(e)f`g`h' 'x >$D/f' 'x > *.txt' 'x > a?b' 'x > [ab]'
  "x > 'q'" 'x > "q r"' "héllo wörld > ünï \"çà va\" 'é'" '日本語 > 出力.txt' $'tab\there' "unterminated 'quote" 'unterminated "dq'
  'trailing \' 'a\\#b' '"\$("' '"a\`b"' $'a \\\nb c d' $'echo >\nfile x' $'echo "x\ny z" w' $'echo \'p\nq r\' s' $'w1 w2\n\tw3  w4\n'
  $'# c\nplain words here' '!x ~y ^z {a,b} [c] ?d *e $f %g @h +i =j ,k :l .m /n -o _p' $'a\r\nb' 'x>>|y' 'x>|&y' '>&-' '2>&-'
  'x >&' 'end>' 'printf x >.claude/hooks/h.sh' 'cp a "b c" .claude/hooks/' "mv 'a b' CLAUDE.md" 'sed -i "" s/a/b/ CLAUDE.md'
  "sed -i '' 's/x/y/' f" 'tee -a "x y" .claude/hooks/h.sh' 'echo a="b c" d' "echo x>'a b' c" "echo 'unclosed word and more"
  "it's a 'quote' here > f" '"a b"c "d' "a'b c' d" "a=\"x y\" b='p q' c>'r s'" $'echo \'open\nclose\' > CLAUDE.md' $'"\n"'
  $'cp a \\\nb .claude/hooks/x' 'cp a b > ; c d' 'cp a > b c; mv x y' 'x; y && z || w | v & u ) t #c' 'a;b c& d|'
  $'line1 \'\nline2\nline3 > out' "'a \"b 'c \"d e f" '""' "''" "'" '"' "=' x" ">' y '" "日本 '語 x' > o"
  "echo 'a' 'b' 'c' \"d\" e='f g' h>'i j'" "x '\"' y" "x \"'\" y" "a'b'c 'd'e 'f" '>&2 x' '2>&1 cp a b' 'cp -r a b 2> err'
  'cp a b &> log' 'sponge CLAUDE.md' $'R=.claude\nbash <<EOF\nR="$R/hooks"\nrm "$R/h.sh"\nEOF'
  $'P=.claude/hooks/h.sh; u=1;u=2;cat $u$u$u; rm $P'
  "$(repeat 120 $'x = open("a.ts").read()\n')"
  "printf '%s' '$(repeat 3000 a) é '"
  "echo $(repeat 400 '"a b" x>y ')"
  "$(repeat 300 "a'b'\"c\$d\\\\e\" f#g ")"
  "$(repeat 200 $'# c\'om\nw;x|y ')"
  "a $(repeat 2000 '>') b"
  "w $(repeat 1500 '\')x"
  "echo $(repeat 300 "'a b\" c=\"d e' f>'g h' ")"
  "echo 'x $(repeat 500 'w1 ')"
  "$(repeat 200 "'a \"b ") > CLAUDE.md"
)
for text in "${inputs[@]}"; do compare "$text"; done
printf 'compared %s %s\n' scan "$compared_scan" writes "$compared_writes" tokens "$compared_tokens" words "$compared_words" split "$compared_split"
printf 'inputs %s\n' "${#inputs[@]}"
