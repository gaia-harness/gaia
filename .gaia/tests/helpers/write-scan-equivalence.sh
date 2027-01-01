# shellcheck shell=bash
# shellcheck disable=SC1003,SC2016 # the inputs are shell text, quoted literally on purpose
#
# write-scan-equivalence.sh <hooks-lib-dir> <reference>: run each shell reading
# the attended write guards use live and frozen (<reference>, the old_
# functions) over one shared input set, and print `differ <reading>: <input>`
# for every input whose outputs differ. Then, per reading, `reading <name>
# <frozen-entry>` and `compared <name> <count>`, and last `inputs <count>`.
# Run by .gaia/tests/hooks/write-scan-equivalence.bats under each bash it can
# find, so a difference only one bash shows still fails.
#
# Maintainer-only: .gaia/tests is release-excluded wholesale.

library="$1"
# shellcheck source=/dev/null
. "$library/audit-loop-write-scan.sh" || exit 90
# shellcheck source=/dev/null
. "$library/bash-write-target.sh" || exit 90
# shellcheck source=/dev/null
. "$library/hook-only-scripts-guard.sh" || exit 90
# Loaded here so the frozen walk, whose own lazy load looks beside the
# reference file, reads a heredoc through the same view as the live one.
# shellcheck source=/dev/null
. "$library/verb-arming-walk.sh" || exit 90
# shellcheck source=/dev/null
. "$2" || exit 90

calls=''
record_call() {
  calls="$calls<$1>"
  return 1
}
record_hit() {
  calls="$calls<$1>"
  case "$1" in *.claude/settings* | *package.json*) return 0 ;; esac
  return 1
}

scan_view() { # <prefix> <text>
  "$1"shell_scan "$2"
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
  # shellcheck disable=SC2034 # read by the tokenizer under test
  GAIA_WRITE_TARGET_CARRY=$3
  GAIA_WRITE_TARGET_QUOTE=''
  "$1"gaia_write_target_tokenize_command "$2"
  printf '[%s]' "${tokens[@]+"${tokens[@]}"}"
  printf 'quote=%s' "$GAIA_WRITE_TARGET_QUOTE"
}
words_view() { # <prefix> <text>
  local status=0
  "$1"gaia_safe_read_words "$2" || status=$?
  printf 'status=%s' "$status"
  printf '[%s]' "${GAIA_SAFE_WORDS[@]+"${GAIA_SAFE_WORDS[@]}"}"
}

# The segments with a word in them, which are the ones the walk reads; an empty
# or blank one is skipped wherever the split leaves it.
segments_view() { # <prefix> <text> <array-name>
  local segment
  local -a split=()
  "$1"gaia_safe_read_segments "$2" || printf 'failed'
  if [ "$3" = GAIA_SAFE_LINES ]; then
    split=(${GAIA_SAFE_LINES[@]+"${GAIA_SAFE_LINES[@]}"})
  else
    split=(${GAIA_SAFE_FIELDS[@]+"${GAIA_SAFE_FIELDS[@]}"})
  fi
  for segment in ${split[@]+"${split[@]}"}; do
    case "$segment" in *[!$' \t']*) printf '[%s]' "$segment" ;; esac
  done
}
runs_view() { # <prefix> <text> <matcher>
  local status=0
  calls=''
  SCRIPT_KIND=''
  "$1"runs_guarded_script "$2" "$3" || status=$?
  printf 'status=%s kind=%s calls=%s' "$status" "$SCRIPT_KIND" "$calls"
}
# A matcher outside the named ones, so it is offered every command word.
# shellcheck disable=SC2329
record_words() {
  calls="$calls<$1|${2-}>"
  return 1
}

differ() { printf 'differ %s: %q\n' "$1" "${2:0:160}"; }

# compare_<reading> <text>: report every view of the reading that differs.
compare_scan() {
  [ "$(scan_view old_ "$1")" = "$(scan_view '' "$1")" ] || differ scan "$1"
}
compare_writes() {
  local predicate
  for predicate in record_call record_hit; do
    [ "$(writes_view old_ "$1" "$predicate")" = "$(writes_view '' "$1" "$predicate")" ] || differ "writes $predicate" "$1"
  done
}
compare_tokens() {
  local carry
  for carry in 1 0; do
    [ "$(tokens_view old_ "$1" "$carry")" = "$(tokens_view '' "$1" "$carry")" ] || differ "tokens carry=$carry" "$1"
  done
}
compare_words() {
  [ "$(words_view old_ "$1")" = "$(words_view '' "$1")" ] || differ words "$1"
}

compare_segments() {
  [ "$(segments_view old_ "$1" GAIA_SAFE_LINES)" = "$(segments_view '' "$1" GAIA_SAFE_FIELDS)" ] || differ segments "$1"
}
compare_runs() {
  local matcher
  for matcher in record_words guarded_script_kind rate_limits_writer_source_matcher effort_writer_source_matcher; do
    [ "$(runs_view old_ "$1" "$matcher")" = "$(runs_view '' "$1" "$matcher")" ] || differ "runs $matcher" "$1"
  done
}

# The readings compared, each with the frozen function it enters through. The
# suite checks that these entries reach every function the reference holds.
reading_names=(scan writes tokens words segments runs)
reading_entries=(old_shell_scan old_gaia_bash_command_writes_target old_gaia_write_target_tokenize_command old_gaia_safe_read_words old_gaia_safe_read_segments old_runs_guarded_script)
reading_counts=()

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
  'x >&' 'end>' 'printf x >.claude/settings.json' 'cp a "b c" .claude/settings.json' "mv 'a b' package.json" 'sed -i "" s/a/b/ package.json'
  "sed -i '' 's/x/y/' f" 'tee -a "x y" .claude/settings.json' 'echo a="b c" d' "echo x>'a b' c" "echo 'unclosed word and more"
  "it's a 'quote' here > f" '"a b"c "d' "a'b c' d" "a=\"x y\" b='p q' c>'r s'" $'echo \'open\nclose\' > package.json' $'"\n"'
  $'cp a \\\nb .claude/settings.json' 'cp a b > ; c d' 'cp a > b c; mv x y' 'x; y && z || w | v & u ) t #c' 'a;b c& d|'
  $'line1 \'\nline2\nline3 > out' "'a \"b 'c \"d e f" '""' "''" "'" '"' "=' x" ">' y '" "日本 '語 x' > o"
  "echo 'a' 'b' 'c' \"d\" e='f g' h>'i j'" "x '\"' y" "x \"'\" y" "a'b'c 'd'e 'f" '>&2 x' '2>&1 cp a b' 'cp -r a b 2> err'
  'cp a b &> log' 'sponge package.json' $'R=.claude\nbash <<EOF\nR="$R/hooks"\nrm "$R/h.sh"\nEOF'
  $'P=.claude/settings.json; u=1;u=2;cat $u$u$u; rm $P'
  "$(repeat 120 $'x = open("a.ts").read()\n')"
  "printf '%s' '$(repeat 3000 a) é '"
  "echo $(repeat 400 '"a b" x>y ')"
  "$(repeat 300 "a'b'\"c\$d\\\\e\" f#g ")"
  "$(repeat 200 $'# c\'om\nw;x|y ')"
  "a $(repeat 2000 '>') b"
  "w $(repeat 1500 '\')x"
  "echo $(repeat 300 "'a b\" c=\"d e' f>'g h' ")"
  "echo 'x $(repeat 500 'w1 ')"
  "$(repeat 200 "'a \"b ") > package.json"
  # Cuts: `$(` against a lone `$`, `(` and empty segments, with and without a
  # final newline, and bytes a split could drop or double.
  '$' '$(' '$((' '$$(' 'a$' 'a$(b)' 'a$$(b)' 'a$ (b)' 'a $' $'a$\n(b)' 'a)$' '(a)' '(((' ';;;' 'a;;b' ';a;' $'\n\na\n\n' $'a\n' 'x`y`z' '${a}(b)' '"$(a)"' "'\$(a); b'"
  $'é$(日本;ü)|`ç` & x' $'a\001b;c' $'a\177(b\177)' $'\001;\177' $'\\\001$(x)' $' ;\t; a' $'a \\\n; b'
  # Quote strips inside a word.
  'bash "audit-loop-grant.sh"' "bash a'udit-loop'-grant.sh" 'bash audit-loop-grant.sh""' '"" bash audit-loop-grant.sh' "bash ''''audit-loop-grant.sh''''" 'x "é"日'"'"'本 y' '{"a":"b"},{"c":"d"}'
  'bash .gaia/scripts/audit-loop-grant.sh' 'x; bash audit-loop-grant.sh' '$(bash state-reaper.sh)' '`state-reaper-lib.sh`' 'echo a$(audit-loop-grant.sh)' 'echo audit-loop-grant.sh; ls'
  'a|sh "x y/audit-loop-grant.sh" z' "bash -n audit-loop-grant.sh && 'audit-loop-grant.sh'" 'x && ./gaia-statusline.sh' '(source usage.sh; gaia_effort_write)' $'\n. rate-limits-lib.sh\n' 'echo "a;b" rate-limits-lib.sh'
  $'cat > f <<\'EOF\'\naudit-loop-grant.sh\n$(state-reaper.sh)\nEOF\n' $'cat > f <<EOF\nusage.sh;(x)\nEOF\nbash usage.sh' $'bash <<EOF\naudit-loop-grant.sh\nEOF'
  "$(repeat 150 'a;$(b)|é `c` ')audit-loop-grant.sh" "bash audit-loop-grant.sh $(repeat 300 'w; ')"
)
for text in "${inputs[@]}"; do
  for ((reading_index = 0; reading_index < ${#reading_names[@]}; reading_index++)); do
    "compare_${reading_names[reading_index]}" "$text"
    reading_counts[reading_index]=$((${reading_counts[reading_index]:-0} + 1))
  done
done
for ((reading_index = 0; reading_index < ${#reading_names[@]}; reading_index++)); do
  printf 'reading %s %s\n' "${reading_names[reading_index]}" "${reading_entries[reading_index]}"
  printf 'compared %s %s\n' "${reading_names[reading_index]}" "${reading_counts[reading_index]:-0}"
done
printf 'inputs %s\n' "${#inputs[@]}"
