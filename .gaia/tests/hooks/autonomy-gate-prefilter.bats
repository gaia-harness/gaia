#!/usr/bin/env bats
# The autonomy gate's raw pre-filter (gaia_autonomy_may_assemble_guarded_spelling):
# which commands exit at it and which it sends on to the Bash arm. Each test runs
# a copy of the gate in a scratch tree. The deny cases here also exercise the
# Bash arm's libraries (autonomy-assignments.sh, autonomy-statements.sh,
# bash-write-target.sh, audit-loop-write-scan.sh), named so a change to one of
# them selects this suite.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  . "$REPO_ROOT/.gaia/tests/helpers/autonomy-spellings-tree.sh"
}

# call_with_shell <shell> <command>: run the tree's gate on one Bash command under the given bash.
call_with_shell() {
  local payload
  payload=$(jq -nc --arg cwd "$TREE" --arg command "$2" '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: $command}}')
  # shellcheck disable=SC2016 # the inner shell expands its positional parameters
  run "$1" -c 'printf "%s" "$1" | "$2" "$3"' _ "$payload" "$1" "$HOOK"
}

# slow_scan_deadline: give the tree's gate a deadline far above the 6 s default, so
# a bash 3.2 scan under the runner's parallel load is not refused as unverified
# instead of denied as protected.
slow_scan_deadline() {
  sed -i.bak 's/^AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=.*/AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=60/' "$HOOK"
  grep -qxF 'AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=60' "$HOOK"
}

@test "the raw pre-filter lets a command exit when no assignment can complete a guarded spelling, and sends every shape that can on to the gate" {
  local bin="$BATS_TEST_TMPDIR/catonly" command payload shell continued=$'F=CLAUDE; rm $F\\\n.md'
  spellings_tree
  mkdir -p "$bin"
  ln -s "$(command -v cat)" "$bin/cat"
  # A bare glob's write scan (has_write_spelling) runs sed and reports a write when it cannot; without sed the bare-glob must-exit cases would be admitted.
  ln -s "$(command -v sed)" "$bin/sed"
  # /bin/bash is bash 3.2 on macOS, where the pre-filter's splitting and array
  # expansion behave differently from the bash bats runs under.
  for shell in /bin/bash "$(command -v bash)"; do
    for command in 'ls $TMPDIR' 'git log --format=%H -1' 'D=out; ls out' 'D=out; ls $D' \
      'git log --format=%h "$BASE"..HEAD' 'LOG=$(mktemp); make test >"$LOG" 2>&1; tail -5 "$LOG"' \
      'for f in a b; do n=1; echo "$f $n"; done' 'rc=0; make test; rc=$?; echo $rc' \
      'for f in *.ts; do n=1; echo "$f $n"; done' 'D=out; if [ -f "$D" ]; then echo ok; fi' \
      'a=(x y); for i in "${a[@]}"; do echo "$i"; done' 'A=1; echo $A 2>/dev/null; ls *.ts'; do
      echo "case: $shell exits at the pre-filter: $command"
      payload=$(jq -nc --arg cwd "$TREE" --arg command "$command" '{session_id: "s1", cwd: $cwd, tool_name: "Bash", tool_input: {command: $command}}')
      run env PATH="$bin" "$shell" -c 'printf "%s" "$1" | "$2" -x "$3"' _ "$payload" "$shell" "$HOOK"
      [ "$status" -eq 0 ]
      [[ "$output" == *"exit 0"* ]] || return 1
      [[ "$output" != *"_gate_scripts="* ]] || return 1
    done
    # Past the pre-filter the gate needs tools this PATH lacks, so its exit
    # status says nothing here; the trace alone shows how far it got. Each case
    # is one way an assignment, or a glob in an assigned value or in a word
    # holding an expansion, can complete a guarded spelling, or a write through
    # a glob in a word holding neither. A payload whose command hides a `$` or a
    # fragment behind a JSON unicode escape is not in this list (the matrix
    # sends the command through jq, which never emits one); the escape test
    # below pins that class.
    for command in 'D=out; ls $D/x' 'D=.claude; rm -r $D' 'F=CLAUDE; rm $F.md' 'F=.md; rm CLAUDE$F' \
      'A=CLAU; rm ${A}DE.md' 'D=.cla; F=ude/; rm $D$F' 'D=.cla; D+=ude/; rm ${D}hooks/h.sh' \
      'D=.cla; D+=ude; rm -r $D' 'D=.cla"ude/"; rm ${D}hooks/h.sh' 'D=.claude; rm "$D"/hooks/h.sh' \
      'A=1; B+=zzz; echo ok; D=.cla; D+=ude; rm -r $D' 'F=CLAUDE.; rm "$F"md' 'F=CLAUDE.; rm $F\md' \
      'D=local/pro; rm "$D"tected' 'A=auto; rm ${A}\nomy-x' "$continued" \
      'X=ude/; D=.cla; D+=$X; rm ${D}h' 'D=.cla; D+=ude/hooks/h.sh; rm $D' \
      'P=CLAUDE.m?; printf x > $P' 'P=CLAUDE.[m]d; printf x > $P' 'F=.cla; printf x > $F*/hooks/block.sh' \
      'F=.cla; printf x > ${F}*/hooks/block.sh' 'P=( CLAUDE.m? ); printf x > $P' 'P=(CLAUDE.[m]d); printf x > $P' \
      'A=1; echo $A > CLAUDE.m?' 'A=1; echo $A >> CLAUDE.[m]d' \
      'A=1; echo $A; rm .cla*/hooks/h.sh' \
      'A=1; curl -o CLAUDE.m? "x$(echo $A)" 2>"/dev/null"' 'A=1; curl -o CLAUDE.m? "x$(echo $A)" >\/dev/null'; do
      echo "case: $shell reaches the gate: $command"
      payload=$(jq -nc --arg cwd "$TREE" --arg command "$command" '{session_id: "s1", cwd: $cwd, tool_name: "Bash", tool_input: {command: $command}}')
      run env PATH="$bin" "$shell" -c 'printf "%s" "$1" | "$2" -x "$3"; true' _ "$payload" "$shell" "$HOOK"
      [[ "$output" == *"_gate_scripts="* ]] || return 1
    done
  done
}

# bats test_tags=protected
@test "a write through a glob in an assigned value is denied as protected with the switch live" {
  local command shell
  spellings_tree
  # The gate expands the pattern against its working directory: the tree's own
  # file, so the test holds wherever bats starts.
  touch "$TREE/CLAUDE.md"
  cd "$TREE"
  slow_scan_deadline
  # Where /bin/bash and bash are one shell (Linux CI, a Mac with no Homebrew
  # bash) the loop runs it twice: the bash 3.2 half is local-only.
  for command in 'P=CLAUDE.m?; printf x > $P' 'P=CLAUDE.[m]d; printf x > $P' 'P=( CLAUDE.m? ); printf x > $P'; do
    for shell in /bin/bash "$(command -v bash)"; do
      echo "case: $shell denied: $command"
      call_with_shell "$shell" "$command"
      denied || return 1
      grep -qF -- 'CLAUDE.md governs the harness itself' <<<"$output" || return 1
    done
  done
}

# bats test_tags=protected
@test "a redirect through a glob beside an unrelated assignment and expansion is denied as protected with the switch live" {
  local command shell
  spellings_tree
  touch "$TREE/CLAUDE.md"
  cd "$TREE"
  slow_scan_deadline
  for command in 'A=1; echo $A > CLAUDE.m?' 'A=1; echo $A >> CLAUDE.[m]d'; do
    for shell in /bin/bash "$(command -v bash)"; do
      echo "case: $shell denied: $command"
      call_with_shell "$shell" "$command"
      denied || return 1
      grep -qF -- 'CLAUDE.md governs the harness itself' <<<"$output" || return 1
    done
  done
}

# bats test_tags=protected
@test "a write through a bare glob beside a quoted or escaped /dev/null redirect is denied as protected with the switch live" {
  local command shell
  spellings_tree
  touch "$TREE/CLAUDE.md"
  cd "$TREE"
  slow_scan_deadline
  # With its quotes or backslash removed, the redirect reads as one to /dev/null,
  # which the write scan drops; the arm reads it raw, finds a write and expands
  # the glob.
  for command in 'A=1; curl -o CLAUDE.m? "x$(echo $A)" 2>"/dev/null"' 'A=1; curl -o CLAUDE.m? "x$(echo $A)" >\/dev/null'; do
    for shell in /bin/bash "$(command -v bash)"; do
      echo "case: $shell denied: $command"
      call_with_shell "$shell" "$command"
      denied || return 1
      grep -qF -- 'CLAUDE.md governs the harness itself' <<<"$output" || return 1
    done
  done
}

# bats test_tags=protected
@test "a payload whose command assembles a protected path through JSON unicode escapes reaches the gate and is denied as protected with the switch live" {
  local bin="$BATS_TEST_TMPDIR/catonly" backslash case_line escaped expected payload shell
  spellings_tree
  mkdir -p "$bin"
  ln -s "$(command -v cat)" "$bin/cat"
  # Built at run time: a literal escape in this file is one an editor may decode.
  backslash=$(printf '\134')
  # Each case is `command|expected path`. The first holds the raw `F=` and `$F`
  # that the branch's pre-escape narrowing already admitted; only the second
  # hides the `$` itself and is red against that narrowing.
  for case_line in "F=CLAUDE; rm \$F${backslash}u002e${backslash}u006d${backslash}u0064|CLAUDE.md" \
    "D=.claude; rm ${backslash}u0024D/hooks/h.sh|.claude/hooks/h.sh"; do
    escaped=${case_line%%|*}
    expected=${case_line#*|}
    # jq builds the JSON (so a quote or backslash in $TREE stays valid); only the
    # command's escapes are spliced in afterwards.
    payload=$(jq -nc --arg cwd "$TREE" '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: "COMMAND_PLACEHOLDER"}}')
    payload=${payload/COMMAND_PLACEHOLDER/$escaped}
    jq -e . <<<"$payload" >/dev/null || return 1
    for shell in /bin/bash "$(command -v bash)"; do
      echo "case: $shell reaches the gate: $escaped"
      run env PATH="$bin" "$shell" -c 'printf "%s" "$1" | "$2" -x "$3"; true' _ "$payload" "$shell" "$HOOK"
      [[ "$output" == *"_gate_scripts="* ]] || return 1
      echo "case: $shell denied with the switch live: $escaped"
      run "$shell" -c 'printf "%s" "$1" | "$2" "$3"' _ "$payload" "$shell" "$HOOK"
      denied || return 1
      grep -qF -- "$expected governs the harness itself" <<<"$output" || return 1
    done
  done
}

@test "the raw pre-filter admits an assembled spelling from a pretty-printed payload, under a preset fragment cache and under a caller's empty IFS, and admits a command whose split fails or whose bare glob's write scan cannot run" {
  local bin="$BATS_TEST_TMPDIR/catonly" payload shell
  spellings_tree
  mkdir -p "$bin"
  ln -s "$(command -v cat)" "$bin/cat"
  for shell in /bin/bash "$(command -v bash)"; do
    echo "case: $shell, a raw newline before the command"
    payload=$(jq -n --arg cwd "$TREE" '{session_id: "s1", cwd: $cwd, tool_name: "Bash", tool_input: {command: "D=.cla; D+=ude; rm -r $D"}}')
    run env PATH="$bin" "$shell" -c 'printf "%s" "$1" | "$2" -x "$3"; true' _ "$payload" "$shell" "$HOOK"
    [[ "$output" == *"_gate_scripts="* ]] || return 1
    echo "case: $shell, fragment patterns preset in the environment"
    payload=$(jq -nc --arg cwd "$TREE" '{session_id: "s1", cwd: $cwd, tool_name: "Bash", tool_input: {command: "F=CLAUDE; rm $F.md"}}')
    run env PATH="$bin" _GAIA_AUTONOMY_FRAGMENTS_BUILT=1 _GAIA_AUTONOMY_PREFIXES='(zzz)' _GAIA_AUTONOMY_SUFFIXES='(zzz)' _GAIA_AUTONOMY_SUFFIXES_AFTER_NAME='(zzz)' "$shell" -c 'printf "%s" "$1" | "$2" -x "$3"; true' _ "$payload" "$shell" "$HOOK"
    [[ "$output" == *"_gate_scripts="* ]] || return 1
    echo "case: $shell, the caller's IFS empty"
    run "$shell" -c '. "$1"; IFS=""; gaia_autonomy_may_assemble_guarded_spelling "$2"' _ "$TREE/$SPELLINGS_LIBRARY" \
      ':{"command":"F=CLAUDE.; rm \"$F\"md"}}'
    [ "$status" -eq 0 ]
    # Bash falls back to /tmp when TMPDIR is unwritable, so a failed here-string
    # split is stood in for by a `read` that reads nothing.
    echo "case: $shell, a split that yields nothing admits a command it would let exit"
    # Under the gate's own shell options, so an array the failed `read` left
    # unassigned would end the hook here.
    run "$shell" -c 'set -euo pipefail; . "$1"; read() { return 1; }; gaia_autonomy_may_assemble_guarded_spelling "$2"' _ "$TREE/$SPELLINGS_LIBRARY" \
      ':{"command":"D=out; ls $D"}}'
    [ "$status" -eq 0 ]
    echo "case: $shell, a bare glob it would let exit, with the write scan's library gone"
    run "$shell" -c '. "$1"; gaia_autonomy_may_assemble_guarded_spelling "$2"' _ "$TREE/$SPELLINGS_LIBRARY" \
      ':{"command":"A=1; ls *.ts; echo $A"}}'
    [ "$status" -eq 1 ]
    mv "$TREE/.claude/hooks/lib/audit-loop-write-scan.sh" "$TREE/write-scan.sh"
    run "$shell" -c '. "$1"; gaia_autonomy_may_assemble_guarded_spelling "$2"' _ "$TREE/$SPELLINGS_LIBRARY" \
      ':{"command":"A=1; ls *.ts; echo $A"}}'
    mv "$TREE/write-scan.sh" "$TREE/.claude/hooks/lib/audit-loop-write-scan.sh"
    [ "$status" -eq 0 ]
  done
}

@test "the raw pre-filter admits a payload holding a JSON unicode escape and a command with an assignment and an expansion once the gate's deadline has passed, and the spellings check holds under a caller's empty IFS" {
  local shell backslash
  spellings_tree
  # Built at run time: a literal escape in this file is one an editor may decode.
  backslash=$(printf '\134')
  for shell in /bin/bash "$(command -v bash)"; do
    echo "case: $shell, a spelling's fragment written as JSON unicode escapes"
    run "$shell" -c '. "$1"; gaia_autonomy_may_assemble_guarded_spelling "$2"' _ "$TREE/$SPELLINGS_LIBRARY" \
      ":{\"command\":\"F=CLAUDE; rm \$F${backslash}u002e${backslash}u006d${backslash}u0064\"}}"
    [ "$status" -eq 0 ]
    echo "case: $shell, the expansion's \$ itself written as a JSON unicode escape"
    run "$shell" -c '. "$1"; gaia_autonomy_may_assemble_guarded_spelling "$2"' _ "$TREE/$SPELLINGS_LIBRARY" \
      ":{\"command\":\"D=.claude; rm ${backslash}u0024D/hooks/h.sh\"}}"
    [ "$status" -eq 0 ]
    echo "case: $shell, a command it would let exit, with the deadline already past"
    run "$shell" -c '. "$1"; AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=0; gaia_autonomy_may_assemble_guarded_spelling "$2"' _ \
      "$TREE/$SPELLINGS_LIBRARY" ':{"command":"D=out; ls $D"}}'
    [ "$status" -eq 0 ]
    echo "case: $shell, the spellings check under an empty IFS"
    run "$shell" -c '. "$1"; IFS=""; gaia_autonomy_names_guarded_spelling "rm CLAUDE.md"' _ "$TREE/$SPELLINGS_LIBRARY"
    [ "$status" -eq 0 ]
  done
}

@test "once the gate's deadline has passed, the raw pre-filter sends a command it would let exit on to the Bash arm" {
  local bin="$BATS_TEST_TMPDIR/catonly" payload shell
  spellings_tree
  mkdir -p "$bin"
  ln -s "$(command -v cat)" "$bin/cat"
  sed -i.bak 's/^AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=.*/AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=0/' "$HOOK"
  grep -qxF 'AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=0' "$HOOK"
  payload=$(jq -nc --arg cwd "$TREE" '{session_id: "s1", cwd: $cwd, tool_name: "Bash", tool_input: {command: "D=out; ls $D"}}')
  for shell in /bin/bash "$(command -v bash)"; do
    echo "case: $shell"
    run env PATH="$bin" "$shell" -c 'printf "%s" "$1" | "$2" -x "$3"; true' _ "$payload" "$shell" "$HOOK"
    [[ "$output" == *"_gate_scripts="* ]] || return 1
  done
}

@test "each of the pre-filter's later deadline checks stops the scan once the deadline has passed" {
  local shell
  spellings_tree
  # Each stub moves SECONDS past the deadline at one point, so only the check
  # right after it can answer; with that check gone the scan goes on and the
  # status or the call count changes. The first case moves SECONDS back before
  # the second pass, so the second pass's own check cannot answer for the first
  # pass's. The brace-removal cases pass a deadline already past, then stub the
  # helper's rc 1 to show the caller admits.
  for shell in /bin/bash "$(command -v bash)"; do
    echo "case: $shell, the first quote-removal pass"
    run "$shell" -c '. "$1"; reads=0
      read() { reads=$((reads + 1)); [ "$reads" -ne 1 ] || SECONDS=100; [ "$reads" -ne 2 ] || SECONDS=0; builtin read "$@"; }
      AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=50; _gaia_autonomy_unquoted "$2"' _ "$TREE/$SPELLINGS_LIBRARY" ':{"command":"D=out; ls $D"}}'
    [ "$status" -eq 1 ]
    echo "case: $shell, the second quote-removal pass"
    run "$shell" -c '. "$1"; reads=0
      read() { reads=$((reads + 1)); [ "$reads" -lt 2 ] || SECONDS=100; builtin read "$@"; }
      AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=50; _gaia_autonomy_unquoted "$2"' _ "$TREE/$SPELLINGS_LIBRARY" ':{"command":"D=out; ls $D"}}'
    [ "$status" -eq 1 ]
    echo "case: $shell, before each fragment regex"
    run "$shell" -c '. "$1"; calls=0
      _gaia_autonomy_regex_admits() { calls=$((calls + 1)); SECONDS=100; return 1; }
      AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=50; gaia_autonomy_may_assemble_guarded_spelling "$2"; echo "rc=$? calls=$calls"' _ \
      "$TREE/$SPELLINGS_LIBRARY" ':{"command":"D=out; ls $D"}}'
    [ "$output" = "rc=0 calls=1" ]
    # The fifth call is the word loop's own, on the `B+=` value; the four
    # before it are the fragment checks.
    echo "case: $shell, the word loop"
    run "$shell" -c '. "$1"; calls=0
      _gaia_autonomy_regex_admits() { calls=$((calls + 1)); [ "$calls" -lt 5 ] || SECONDS=100; return 1; }
      AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=50; gaia_autonomy_may_assemble_guarded_spelling "$2"; echo "rc=$? calls=$calls"' _ \
      "$TREE/$SPELLINGS_LIBRARY" ':{"command":"A=1; B+=zzz; echo $A"}}'
    [ "$output" = "rc=0 calls=5" ]
    echo "case: $shell, the brace removal, and the pre-filter admitting on it"
    run "$shell" -c '. "$1"; _gaia_autonomy_mask_glob_braces "x\${a}*" 0' _ "$TREE/$SPELLINGS_LIBRARY"
    [ "$status" -eq 1 ]
    run "$shell" -c '. "$1"; _gaia_autonomy_mask_glob_braces() { return 1; }; gaia_autonomy_may_assemble_guarded_spelling "$2"' _ \
      "$TREE/$SPELLINGS_LIBRARY" ':{"command":"A=1; ls *.ts; echo $A"}}'
    [ "$status" -eq 0 ]
    echo "case: $shell, before the write scan"
    run "$shell" -c '. "$1"; calls=0
      _gaia_autonomy_regex_admits() { calls=$((calls + 1)); [ "$calls" -lt 5 ] || SECONDS=100; return 1; }
      _gaia_autonomy_may_write() { echo scanned; return 1; }
      AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=50; gaia_autonomy_may_assemble_guarded_spelling "$2"; echo "rc=$?"' _ \
      "$TREE/$SPELLINGS_LIBRARY" ':{"command":"A=1; ls *.ts; echo $A; B+=zzz"}}'
    [ "$output" = "rc=0" ]
  done
}

# After the first, the checks below sit before steps that call nothing a stub
# can replace, so each of those cases counts the steps an xtrace shows after
# the clock moved.
@test "the pre-filter's deadline checks before and between its whole-text steps stop the scan, and a globbed word skips the substitutions it does not need" {
  local shell
  spellings_tree
  for shell in /bin/bash "$(command -v bash)"; do
    # No assignment, so past the raw regexes the pre-filter would let it exit.
    echo "case: $shell, before the raw assignment and expansion regexes"
    run "$shell" -c '. "$1"; AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=0; gaia_autonomy_may_assemble_guarded_spelling "$2"' _ \
      "$TREE/$SPELLINGS_LIBRARY" ':{"command":"ls $TMPDIR"}}'
    [ "$status" -eq 0 ]
    echo "case: $shell, inside the spelling-containment loop"
    run "$shell" -c '. "$1"
      _gaia_autonomy_unquoted() { AUTONOMY_UNQUOTED="$1"; SECONDS=100; echo clock-moved >&2; }
      AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=50; set -x; gaia_autonomy_may_assemble_guarded_spelling "$2"' _ \
      "$TREE/$SPELLINGS_LIBRARY" ':{"command":"D=out; ls $D"}}'
    [ "$status" -eq 0 ]
    # The one `[[` left is the glob test ahead of the loop.
    [ "$(sed -n '/^clock-moved$/,$p' <<<"$output" | grep -c '\[\[')" -eq 1 ]
    echo "case: $shell, before the array-assignment regex"
    run "$shell" -c '. "$1"; reads=0
      read() { reads=$((reads + 1)); [ "$reads" -ne 3 ] || { SECONDS=100; echo clock-moved >&2; }; builtin read "$@"; }
      AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=50; set -x; gaia_autonomy_may_assemble_guarded_spelling "$2"' _ \
      "$TREE/$SPELLINGS_LIBRARY" ':{"command":"A=1; B+=zzz; echo $A"}}'
    [ "$status" -eq 0 ]
    [ "$(sed -n '/^clock-moved$/,$p' <<<"$output" | grep -c '=~')" -eq 0 ]
    echo "case: $shell, between the two substitutions on a globbed word"
    run "$shell" -c '. "$1"
      _gaia_autonomy_mask_glob_braces() { AUTONOMY_GLOB_UNBRACED="$1"; SECONDS=100; }
      AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=50; set -x; gaia_autonomy_may_assemble_guarded_spelling "$2"' _ \
      "$TREE/$SPELLINGS_LIBRARY" ':{"command":"A=1; ls *$?$*; echo $A"}}'
    [ "$status" -eq 0 ]
    [ "$(grep -c '^+* glob_word=' <<<"$output")" -eq 2 ]
    echo "case: $shell, a globbed word holding neither \$? nor \$* skips both substitutions"
    run "$shell" -c '. "$1"; set -x; gaia_autonomy_may_assemble_guarded_spelling "$2"' _ \
      "$TREE/$SPELLINGS_LIBRARY" ':{"command":"A=1; ls *.ts; echo $A"}}'
    [ "$status" -eq 1 ]
    [ "$(grep -c '^+* glob_word=' <<<"$output")" -eq 1 ]
  done
}

# A sed that fails after printing part of its output, and one that prints
# nothing, stand in for a scrub that could not run (no sed on PATH, a
# here-string bash 3.2 could not write).
@test "a write scan that cannot run reads as a write in the pre-filter and in both of the Bash arm's readings" {
  local shell stub gate libraries="$REPO_ROOT/.claude/hooks/lib"
  spellings_tree
  for shell in /bin/bash "$(command -v bash)"; do
    for stub in 'sed() { echo ls; return 1; }' 'sed() { cat >/dev/null; }'; do
      echo "case: $shell, $stub, the pre-filter's bare glob"
      run "$shell" -c '. "$1"; eval "$3"; gaia_autonomy_may_assemble_guarded_spelling "$2"' _ "$TREE/$SPELLINGS_LIBRARY" \
        ':{"command":"A=1; ls *.ts; echo $A"}}' "$stub"
      [ "$status" -eq 0 ]
      for gate in _gaia_autonomy_statement_gate _gaia_autonomy_assigned_values_gate; do
        echo "case: $shell, $stub, $gate"
        run "$shell" -c 'for library in audit-loop-write-scan bash-write-target autonomy-statements autonomy-assignments; do
            . "$1/$library.sh"; done
          names_claude() { [ "$1" = CLAUDE.md ]; }; deny() { echo denied; }
          "$3" "$2" names_claude deny; echo stubbed; eval "$4"; "$3" "$2" names_claude deny' _ "$libraries" \
          $'P=CLAUDE.md; cat <<EOF\nCLAUDE.md $P\nEOF' "$gate" "$stub"
        # With sed intact the same text reads as writing nothing.
        [[ "${output%%stubbed*}" != *denied* ]] || return 1
        [[ "${output#*stubbed}" == *denied* ]] || return 1
      done
    done
  done
}

@test "the pre-filter's write scan replaces a has_write_spelling defined before it runs" {
  local shell
  spellings_tree
  for shell in /bin/bash "$(command -v bash)"; do
    echo "case: $shell"
    run "$shell" -c '. "$1"; has_write_spelling() { return 1; }; gaia_autonomy_may_assemble_guarded_spelling "$2"' _ \
      "$TREE/$SPELLINGS_LIBRARY" ':{"command":"A=1; echo $A > CLAUDE.m?"}}'
    [ "$status" -eq 0 ]
  done
}

@test "a spelling holding a regex metacharacter leaves the pre-filter's fragment checks armed" {
  local bin="$BATS_TEST_TMPDIR/catonly" command payload shell
  spellings_tree
  mkdir -p "$bin"
  ln -s "$(command -v cat)" "$bin/cat"
  sed -i.bak "s#^GAIA_AUTONOMY_GUARDED_SPELLINGS=('#GAIA_AUTONOMY_GUARDED_SPELLINGS=('x(y' '#" "$TREE/$SPELLINGS_LIBRARY"
  rm -f "$TREE/$SPELLINGS_LIBRARY.bak"
  bash -c '. "$1"; printf "%s\n" "${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]}"' _ "$TREE/$SPELLINGS_LIBRARY" | grep -qxF 'x(y'
  for shell in /bin/bash "$(command -v bash)"; do
    # One case per fragment check: prefix, braced suffix, unbraced suffix, and a
    # `+=` value that starts with a suffix and runs past the end of the spelling,
    # which only the suffix regex admits.
    for command in 'F=.md; rm CLAUDE$F' 'A=CLAU; rm ${A}DE.md' 'F=CLAUDE; rm $F.md' \
      'D=.cla; D+=ude/hooks/h.sh; rm $D'; do
      echo "case: $shell reaches the gate: $command"
      payload=$(jq -nc --arg cwd "$TREE" --arg command "$command" '{session_id: "s1", cwd: $cwd, tool_name: "Bash", tool_input: {command: $command}}')
      run env PATH="$bin" "$shell" -c 'printf "%s" "$1" | "$2" -x "$3"; true' _ "$payload" "$shell" "$HOOK"
      [[ "$output" == *"_gate_scripts="* ]] || return 1
    done
    # A fragment regex that fails to compile admits every command, so this case
    # is the one that shows the escaped `x(y` fragments compile.
    echo "case: $shell exits at the pre-filter"
    payload=$(jq -nc --arg cwd "$TREE" '{session_id: "s1", cwd: $cwd, tool_name: "Bash", tool_input: {command: "B+=zzz; D=out; ls $D"}}')
    run env PATH="$bin" "$shell" -c 'printf "%s" "$1" | "$2" -x "$3"' _ "$payload" "$shell" "$HOOK"
    [ "$status" -eq 0 ]
    [[ "$output" != *"_gate_scripts="* ]] || return 1
  done
}
