#!/usr/bin/env bats
# The autonomy gate's clearance (.claude/hooks/lib/autonomy-clearance.sh): the
# early allow ahead of the Bash arm, and the read primitive under it
# (.claude/hooks/lib/safe-read.sh). It reads through the arm's detectors in
# audit-loop-write-scan.sh, bash-write-target.sh, autonomy-statements.sh,
# autonomy-assignments.sh, the heredoc view in verb-arming-walk.sh and the
# program sets in write-programs.sh, named so a change to one of them selects
# this suite.
#
# Each case runs under /bin/bash and `bash`: on a Mac /bin/bash is bash 3.2,
# whose splitting and here-strings differ; Linux CI runs bash 5 twice.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  LIBRARY="$REPO_ROOT/.claude/hooks/lib"
  SHELLS=(/bin/bash "$(command -v bash)")
}

# in_shell <shell> <script> [argument...]: run the script under the shell with
# the clearance and the arm loaded.
in_shell() {
  local shell="$1" script="$2"
  shift 2
  run "$shell" -c '
    library="$1"; shift
    . "$library/autonomy-guarded-spellings.sh"
    . "$library/audit-loop-write-scan.sh"
    . "$library/bash-write-target.sh"
    . "$library/autonomy-statements.sh"
    . "$library/autonomy-assignments.sh"
    . "$library/autonomy-clearance.sh"
    eval "$1"
  ' _ "$LIBRARY" "$script" "$@"
}

# The verdict on each command, one line each (the command shell-quoted, so a
# newline in it stays on the line): CLEAR or ARM.
verdicts() {
  in_shell "$1" 'shift; for command in "$@"; do verdict=ARM; gaia_autonomy_cleared "$command" && verdict=CLEAR; printf "%s %q\n" "$verdict" "$command"; done' "${@:2}"
}

# bats test_tags=protected
@test "a command that writes, or whose expansion can assemble a write, is not cleared" {
  local shell continued=$'F=CLAUDE; rm $F\\\n.md' line
  local commands=(
    'D=out; ls $D/x' 'D=.claude; rm -r $D' 'F=CLAUDE; rm $F.md' 'F=.md; rm CLAUDE$F'
    'A=CLAU; rm ${A}DE.md' 'D=.cla; F=ude/; rm $D$F' 'D=.cla; D+=ude/; rm ${D}hooks/h.sh'
    'D=.cla; D+=ude; rm -r $D' 'D=.cla"ude/"; rm ${D}hooks/h.sh' 'D=.claude; rm "$D"/hooks/h.sh'
    'A=1; B+=zzz; echo ok; D=.cla; D+=ude; rm -r $D' 'F=CLAUDE.; rm "$F"md' 'F=CLAUDE.; rm $F\md'
    'D=local/pro; rm "$D"tected' 'A=auto; rm ${A}\nomy-x' "$continued"
    'X=ude/; D=.cla; D+=$X; rm ${D}h' 'D=.cla; D+=ude/hooks/h.sh; rm $D'
    'P=CLAUDE.m?; printf x > $P' 'P=CLAUDE.[m]d; printf x > $P' 'F=.cla; printf x > $F*/hooks/block.sh'
    'F=.cla; printf x > ${F}*/hooks/block.sh' 'P=( CLAUDE.m? ); printf x > $P' 'P=(CLAUDE.[m]d); printf x > $P'
    'A=1; echo $A > CLAUDE.m?' 'A=1; echo $A >> CLAUDE.[m]d' 'A=1; echo $A; rm .cla*/hooks/h.sh'
    'A=1; curl -o CLAUDE.m? "x$(echo $A)" 2>"/dev/null"' 'A=1; curl -o CLAUDE.m? "x$(echo $A)" >\/dev/null'
    'V=r; V+=m; F=CLAUDE.md; $V $F' 'P=sed; $P -i CLAUDE.md' 'A=1; echo $A >/dev/null/../CLAUDE.md'
    'LOG=$(mktemp); make test >"$LOG" 2>&1; tail -5 "$LOG"' 'rm -rf build' 'printf x > out.txt'
  )
  for shell in "${SHELLS[@]}"; do
    verdicts "$shell" "${commands[@]}"
    [ "$status" -eq 0 ]
    [ "${#lines[@]}" -eq "${#commands[@]}" ]
    for line in "${lines[@]}"; do
      [[ "$line" == "ARM "* ]] || { echo "$shell cleared: $line"; return 1; }
    done
  done
}

# bats test_tags=protected
@test "a value that could regroup the words beside its expansion is not cleared" {
  local shell line
  # An option or an empty value closing the gap to one (`sed $V -i`), a quote
  # or backslash that regroups words, and a trailing `=` that opens a quote for
  # the word after it: each turns a read-looking statement into one a detector
  # reads differently once the value is in.
  local commands=(
    'V=-i; sed $V CLAUDE.md' 'V=; sed $V -i CLAUDE.md' 'V=; python3 $V -c x' 'V="-i"; sed $V CLAUDE.md'
    'V=x\"; echo $V' "V=x\\'; echo \$V"
    'V=a\\b; echo $V' 'V=out=; echo $V "x y"' 'P=perl; $P -e 1' 'P=/usr/bin/tee; echo x | $P'
    'A=$B; B=1; echo $A' 'A=1; echo ${A}x' 'A=1; echo x$A'
  )
  for shell in "${SHELLS[@]}"; do
    verdicts "$shell" "${commands[@]}"
    [ "$status" -eq 0 ]
    [ "${#lines[@]}" -eq "${#commands[@]}" ]
    for line in "${lines[@]}"; do
      [[ "$line" == "ARM "* ]] || { echo "$shell cleared: $line"; return 1; }
    done
  done
}

@test "a read-only command, with whole-word expansions of read-only values, is cleared" {
  local shell line
  local commands=(
    'OUT=$(mktemp); echo $OUT' 'git log --format=%h "$BASE"..HEAD' 'for f in a b; do n=1; echo "$f $n"; done'
    'A=1; echo $A 2>/dev/null; ls *.ts' 'A=1; echo "$A"' 'A=1; echo x"$A"' 'A=1; echo $A >/dev/null'
    'echo operand foo' 'git status --short'
  )
  for shell in "${SHELLS[@]}"; do
    verdicts "$shell" "${commands[@]}"
    [ "$status" -eq 0 ]
    [ "${#lines[@]}" -eq "${#commands[@]}" ]
    for line in "${lines[@]}"; do
      [[ "$line" == "CLEAR "* ]] || { echo "$shell refused: $line"; return 1; }
    done
  done
}

@test "every command the clearance clears is one the arm finds no write in" {
  local shell heredoc_body='' index
  for ((index = 0; index < 60; index++)); do heredoc_body+='value = {"name": "item", "count": 1}'$'\n'; done
  local commands=(
    'OUT=$(mktemp); echo $OUT' 'git log --format=%h "$BASE"..HEAD' 'for f in a b; do n=1; echo "$f $n"; done'
    'A=1; echo $A 2>/dev/null; ls *.ts' 'A=1; echo "$A"' 'A=1; echo x"$A"' 'A=1; echo $A >/dev/null'
    'D=out; ls out' 'rc=0; make test; rc=$?; echo $rc' 'a=(x y); for i in "${a[@]}"; do echo "$i"; done'
    "$(printf 'OUT=$(mktemp)\ncat <<EOF\n%sEOF\necho $OUT' "$heredoc_body")"
  )
  for shell in "${SHELLS[@]}"; do
    # The arm's predicate here accepts every operand but /dev/null, the
    # clearance's own: a cleared command must give the arm no write at all.
    in_shell "$shell" '
      shift
      deny() { echo "DENY $*"; }
      for command in "$@"; do
        gaia_autonomy_cleared "$command" || continue
        echo "CLEARED"
        gaia_autonomy_bash_gate "$command" _gaia_autonomy_clearance_operand deny deny
      done' "${commands[@]}"
    [ "$status" -eq 0 ]
    [[ "$output" == *CLEARED* ]] || return 1
    [[ "$output" != *DENY* ]] || { echo "$output"; return 1; }
  done
}

# bats test_tags=protected
@test "no CLEAR token means no clearance: a crash, a missing detector, a garbled token" {
  local shell
  for shell in "${SHELLS[@]}"; do
    in_shell "$shell" '
      gaia_autonomy_cleared "echo ok" && echo "baseline CLEAR"
      _gaia_autonomy_clearance() { printf "CLEAR\n"; printf x; }
      gaia_autonomy_cleared "echo ok" && echo "garbled CLEAR"
      _gaia_autonomy_clearance() { exit 3; }
      gaia_autonomy_cleared "echo ok" && echo "crash CLEAR"
      . "$library/autonomy-clearance.sh"
      unset -f has_write_verb
      gaia_autonomy_cleared "echo ok" && echo "missing CLEAR"
      true'
    [ "$status" -eq 0 ]
    [[ "$output" == *"baseline CLEAR"* ]] || return 1
    [[ "$output" != *"garbled CLEAR"* ]] || return 1
    [[ "$output" != *"crash CLEAR"* ]] || return 1
    [[ "$output" != *"missing CLEAR"* ]] || return 1
  done
}

@test "the read primitive's splits keep blank lines and backslashes, and leave IFS and noglob as they found them" {
  local shell
  for shell in "${SHELLS[@]}"; do
    run "$shell" -c '
      . "$1/safe-read.sh"
      IFS=: ; set +f
      gaia_safe_read_lines $'"'"'a\n\nb\\c\n'"'"'
      printf "[%s]" "${GAIA_SAFE_LINES[@]}"; echo
      gaia_safe_read_words "x  *  y\\z"$'"'"'\nnext'"'"'
      printf "[%s]" "${GAIA_SAFE_WORDS[@]}"; echo
      gaia_safe_read_all_words $'"'"'a b\nc'"'"'
      printf "[%s]" "${GAIA_SAFE_WORDS[@]}"; echo
      gaia_safe_read_fields "a;b|c" ";|"
      printf "[%s]" "${GAIA_SAFE_FIELDS[@]}"; echo
      [ "$IFS" = : ] && echo "IFS kept"
      case $- in *f*) echo "noglob on" ;; *) echo "noglob off" ;; esac
      set -f
      gaia_safe_read_words "a b"
      case $- in *f*) echo "noglob still on" ;; esac
      # No blank line: the one split of the lines that changes IFS and noglob.
      for mode in -f +f; do
        set $mode
        gaia_safe_read_lines $'"'"'a\nb'"'"'
        printf "[%s]" "${GAIA_SAFE_LINES[@]}"
        [ "$IFS" = : ] && printf " IFS kept"
        case $- in *f*) echo " noglob on" ;; *) echo " noglob off" ;; esac
      done
    ' _ "$LIBRARY"
    [ "$status" -eq 0 ]
    [ "${lines[0]}" = '[a][][b\c][]' ]
    [ "${lines[1]}" = '[x][*][y\z]' ]
    [ "${lines[2]}" = '[a][b][c]' ]
    [ "${lines[3]}" = '[a][b][c]' ]
    [ "${lines[4]}" = 'IFS kept' ]
    [ "${lines[5]}" = 'noglob off' ]
    [ "${lines[6]}" = 'noglob still on' ]
    [ "${lines[7]}" = '[a][b] IFS kept noglob on' ]
    [ "${lines[8]}" = '[a][b] IFS kept noglob off' ]
  done
}

# A ratio of two sizes, best of three each, so a loaded host slows both alike.
# Eight times the lines costs about eight times as much when the walk is linear
# and about sixty-four when each line copies the rest of the text; the bound
# sits between them, far enough above eight that a burst of load does not reach
# it. The multibyte locale is what makes a copying walk slow on bash 3.2.
@test "the line split of a text with blank lines costs in proportion to its length" {
  local shell utf8_locale
  utf8_locale=$(locale -a 2>/dev/null | grep -iE -m 1 '^(en_US|C)\.utf-?8$') || skip 'no en_US or C UTF-8 locale on this host'
  for shell in "${SHELLS[@]}"; do
    run env LC_ALL="$utf8_locale" "$shell" -c '
      . "$1/safe-read.sh"
      TIMEFORMAT=%3R
      block=""
      for ((i = 0; i < 150; i++)); do
        block+=$'"'"'\nvalue = {"name": "item", "count": 1}\n'"'"'
      done
      small="$block$block$block$block"
      large="$small$small$small$small$small$small$small$small"
      best() {
        local run seconds lowest=999999
        for run in 1 2 3; do
          seconds=$( { time gaia_safe_read_lines "$1"; } 2>&1 )
          seconds=$((10#${seconds/[.,]/}))
          [ "$seconds" -ge "$lowest" ] || lowest=$seconds
        done
        printf %s "$lowest"
      }
      echo "$(best "$small") $(best "$large")"
    ' _ "$LIBRARY"
    [ "$status" -eq 0 ]
    # The last line only: anything the shell warns about lands above it.
    local timings="${lines[${#lines[@]} - 1]}"
    local small_milliseconds=${timings% *} large_milliseconds=${timings#* }
    echo "$shell: small=${small_milliseconds}ms large=${large_milliseconds}ms"
    # The floor keeps a near-zero small reading from failing a linear split.
    [ "$small_milliseconds" -ge 10 ] || small_milliseconds=10
    [ "$large_milliseconds" -lt $((small_milliseconds * 40)) ]
  done
}

# bats test_tags=protected
@test "the pipe read reports a failed filter, a short read and a forged sentinel as unread, never as empty" {
  local shell
  for shell in "${SHELLS[@]}"; do
    run "$shell" -c '
      . "$1/safe-read.sh"
      gaia_safe_read_pipe "abc" sed s/b/x/ && echo "ok [$GAIA_SAFE_OUTPUT]"
      gaia_safe_read_pipe "abc" false || echo "failed filter unread [$GAIA_SAFE_OUTPUT]"
      gaia_safe_read_pipe "abc" sh -c "cat; exit 1" || echo "failed exit unread [$GAIA_SAFE_OUTPUT]"
      gaia_safe_read_pipe "a${_GAIA_SAFE_READ_END}b" cat || echo "forged unread [$GAIA_SAFE_OUTPUT]"
      gaia_safe_read_pipe "" cat && echo "empty read [$GAIA_SAFE_OUTPUT]"
    ' _ "$LIBRARY"
    [ "$status" -eq 0 ]
    [ "${lines[0]}" = 'ok [axc]' ]
    [ "${lines[1]}" = 'failed filter unread []' ]
    [ "${lines[2]}" = 'failed exit unread []' ]
    [ "${lines[3]}" = 'forged unread []' ]
    [ "${lines[4]}" = 'empty read []' ]
  done
}
