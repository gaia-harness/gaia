#!/usr/bin/env bats
# The autonomy gate's clearance (.claude/hooks/lib/autonomy-clearance.sh): the
# early allow ahead of the Bash arm, and the read primitive under it
# (.claude/hooks/lib/safe-read.sh). It reads through the arm's detectors in
# audit-loop-write-scan.sh, bash-write-target.sh, autonomy-statements.sh,
# autonomy-assignments.sh, the heredoc view and redirect pattern in
# verb-arming-walk.sh and the verb-arming-view.sh, verb-arming-live-helpers.sh
# and verb-arming-live-view.sh it sources, and the program sets in
# write-programs.sh, named so a change to one of them selects this suite. The
# cases about what the hook itself then allows or denies drive
# .claude/hooks/autonomy-gate.sh, or the copy AUTONOMY_GATE_HOOK names; the
# long-heredoc case with blank lines always drives a copy of the repo's hook
# with a raised deadline.
#
# Each clearance case runs under /bin/bash and `bash`: on a Mac /bin/bash is
# bash 3.2, whose splitting and here-strings differ; Linux CI runs bash 5 twice.

# The jq programs and `bash -c` bodies are single-quoted so their `$` reaches
# the inner interpreter.
# shellcheck disable=SC2016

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
    'V=x\"; echo $V' 'V=x\'\''; echo $V'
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

# gate_fixture: a main checkout with the autonomy switch on, for the cases that
# run the hook.
gate_fixture() {
  HOOK="${AUTONOMY_GATE_HOOK:-$REPO_ROOT/.claude/hooks/autonomy-gate.sh}"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/helpers/audit-loop-fixture.sh"
  alf_init
  alf_branch feat/gate
  MAIN="$ALF_ROOT"
  mkdir -p "$MAIN/.gaia/local/protected"
  jq -n '{enabled: true, expires_at: (now + 3600 | todate), may_merge: false}' >"$MAIN/.gaia/local/protected/autonomy.json"
}

# run_hook <shell> <hook> <command>: run the hook on a Bash call, stderr
# dropped since bash 3.2 reports the killed watchdog there.
run_hook() {
  local payload
  payload=$(jq -nc --arg cwd "$MAIN" --arg command "$3" \
    '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: $command}}')
  run "$1" -c 'printf "%s" "$1" | "$2" "$3" 2>/dev/null' _ "$payload" "$1" "$2"
}

denied() {
  [ "$status" -eq 0 ] || return 1
  [ "$(jq -r '.hookSpecificOutput.permissionDecision' <<<"$output")" = deny ]
}

# The shapes only a form of the text other than the raw one shows as a write: a
# quote in a comment or in a heredoc body redirected to a file (/dev/null
# included, either side of the heredoc operator) that joins the lines after it,
# and a verb that ends at a separator.
# bats test_tags=protected
@test "under autonomy, a protected write is denied after a quoted comment or heredoc body, and before a separator" {
  local command
  gate_fixture
  for command in \
    $'echo start # \'note\nsed -e s/x/y/ -i \'\' .claude/hooks/h.sh # end' \
    $'echo start # \'note\necho hi | sponge .claude/settings.json # end\'' \
    $'cat >/dev/null <<\'EOF\'\n\'\nEOF\nsed -e s/x/y/ -i \'\' .claude/hooks/h.sh # end' \
    $'cat >/dev/null <<EOF\n"\nEOF\nsed -e s/x/y/ -i \'\' .claude/hooks/h.sh # end"' \
    $'cat >/dev/null <<-\'EOF\'\n\t\'\n\tEOF\nsed -e s/x/y/ -i \'\' .claude/hooks/h.sh # end\'' \
    $'cat >/dev/null <<\'EOF\'\n\'\nEOF\necho hi | sponge .claude/settings.json # end\'' \
    $'cat <<\'EOF\' >/dev/null\n\'\nEOF\nsed -e s/x/y/ -i \'\' .claude/hooks/h.sh # end\'' \
    $'cat <<\'EOF\' > /dev/null\n\'\nEOF\nsed -e s/x/y/ -i \'\' .claude/hooks/h.sh # end\'' \
    $'cat >>/dev/null <<\'EOF\'\n\'\nEOF\nsed -e s/x/y/ -i \'\' .claude/hooks/h.sh # end\'' \
    $'cat >notes.txt <<\'EOF\'\n\'\nEOF\nsed -e s/x/y/ -i \'\' .claude/hooks/h.sh # end\'' \
    'ls .claude/hooks/h.sh | xargs rm; true' \
    'ls .claude/hooks/h.sh | xargs rm&& true'; do
    echo "case: $command"
    run_hook bash "$HOOK" "$command"
    denied
  done
}

# Apart from the value's own shape, nothing in these commands reads as a write
# before the value is expanded into them. The last one's `=` opens a quoted run
# that regroups the words after it.
# bats test_tags=protected
@test "under autonomy, a protected write is denied when an expanded value is empty, starts with - or ends with =" {
  local command
  gate_fixture
  for command in \
    'V=; perl $V -e 1 .claude/hooks/h.sh' \
    'V=; python3 $V -c pass .claude/hooks/h.sh' \
    'V=-i; sed $V s/x/y/ .claude/hooks/h.sh' \
    "V=out=; echo \$V' ' | sponge .claude/settings.json ''"; do
    echo "case: $command"
    run_hook bash "$HOOK" "$command"
    denied
  done
}

# The deadline is raised in a copy so the verdict does not depend on the host's
# load, and clearance itself is asked first: an allow alone could come from the
# full arm.
@test "under autonomy, a long read-only heredoc with blank lines is allowed" {
  local body='' command index shell patient="$BATS_TEST_TMPDIR/patient"
  gate_fixture
  mkdir -p "$patient/.claude" "$patient/.gaia"
  cp -R "$REPO_ROOT/.claude/hooks" "$patient/.claude/hooks"
  cp -R "$REPO_ROOT/.gaia/scripts" "$patient/.gaia/scripts"
  cp "$REPO_ROOT/.gaia/autonomy-protected-paths.json" "$patient/.gaia/"
  sed -i.bak 's/^AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=.*/AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=120/' "$patient/.claude/hooks/autonomy-gate.sh"
  grep -qx 'AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=120' "$patient/.claude/hooks/autonomy-gate.sh"
  for ((index = 0; index < 600; index++)); do
    [ $((index % 4)) -ne 0 ] || body+=$'\n'
    body+='value = {"name": "item", "count": 1}'$'\n'
  done
  command=$(printf 'OUT=$(mktemp)\ncat <<EOF\n%sEOF\necho $OUT # .claude/hooks' "$body")
  for shell in "${SHELLS[@]}"; do
    verdicts "$shell" "$command"
    [ "$status" -eq 0 ]
    [[ "$output" == "CLEAR "* ]] || { echo "$shell refused clearance"; return 1; }
  done
  run_hook /bin/bash "$patient/.claude/hooks/autonomy-gate.sh" "$command"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
}

# The hook as shipped, its own deadline in force: a read that outruns it is
# refused as unverified. The first heredoc is cleared. The second holds the
# shapes the clearance declines, so it pays the full arm, whose cost grows
# steeply with such a body: it is kept short enough to leave a loaded host room.
@test "under autonomy, long read-only heredocs are allowed inside the gate's own deadline" {
  local cleared='' declined='' index line
  gate_fixture
  for ((index = 0; index < 600; index++)); do
    [ $((index % 4)) -ne 0 ] || cleared+=$'\n'
    cleared+='value = {"name": "item", "count": 1}'$'\n'
  done
  for ((index = 0; index < 10; index++)); do
    for line in 'step one -> step two' '> quoted line' 'then install the package' 'set NAME="item" in the file'; do
      declined+="$line"$'\n'
    done
  done
  cleared=$(printf 'OUT=$(mktemp)\ncat <<EOF\n%sEOF\necho $OUT # .claude/hooks' "$cleared")
  declined=$(printf 'OUT=$(mktemp)\ncat <<EOF\n%sEOF\necho $OUT # .claude/hooks' "$declined")
  verdicts /bin/bash "$cleared" "$declined"
  [ "$status" -eq 0 ]
  [[ "${lines[0]}" == "CLEAR "* ]] || { echo 'the first heredoc was refused clearance'; return 1; }
  [[ "${lines[1]}" == "ARM "* ]] || { echo 'the second heredoc never reaches the arm'; return 1; }
  for line in "$cleared" "$declined"; do
    run_hook /bin/bash "$HOOK" "$line"
    [ "$status" -eq 0 ]
    [ -z "$output" ] || { echo "$output"; return 1; }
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
# Sixteen times the lines costs about sixteen times as much when the walk is
# linear and about 256 times when each line copies the rest of the text. The
# step is wide so the bound can sit well above the linear mark, out of reach of
# a burst of load, and still fail a walk whose cost is only partly quadratic.
# The multibyte locale is what makes a copying walk slow on bash 3.2.
@test "the line split of a text with blank lines costs in proportion to its length" {
  local shell utf8_locale
  utf8_locale=$(locale -a 2>/dev/null | grep -iE -m 1 '^(en_US|C)\.utf-?8$') || skip 'no en_US or C UTF-8 locale on this host'
  for shell in "${SHELLS[@]}"; do
    run env LC_ALL="$utf8_locale" "$shell" -c '
      . "$1/safe-read.sh"
      # CPU time, user then system: a runner that preempts a run adds to its
      # wall time and not to this.
      TIMEFORMAT="%3U %3S"
      block=""
      for ((i = 0; i < 150; i++)); do
        block+=$'"'"'\nvalue = {"name": "item", "count": 1}\n'"'"'
      done
      small="$block$block$block$block"
      large="$small$small$small$small"
      large="$large$large$large$large"
      best() {
        local run seconds user system lowest=999999
        for run in 1 2 3; do
          seconds=$( { time gaia_safe_read_lines "$1"; } 2>&1 )
          user=${seconds% *} system=${seconds#* }
          seconds=$((10#${user/[.,]/} + 10#${system/[.,]/}))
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
    [ "$large_milliseconds" -lt $((small_milliseconds * 48)) ]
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
