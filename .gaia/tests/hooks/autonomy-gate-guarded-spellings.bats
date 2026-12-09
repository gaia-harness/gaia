#!/usr/bin/env bats
# The autonomy gate reads its guarded spellings from one library. Each test runs
# a copy of the gate in a scratch tree; the tests that drop a spelling from its
# library fail for a reader that kept its own copy of the list. The deny cases
# here also exercise the Bash arm's libraries (autonomy-assignments.sh,
# autonomy-statements.sh, bash-write-target.sh, audit-loop-write-scan.sh), named
# so a change to one of them selects this suite.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  SPELLINGS_LIBRARY='.claude/hooks/lib/autonomy-guarded-spellings.sh'
}

# spellings_tree: a git tree holding a copy of the gate, its
# libraries and its protected set, with the switch live. TREE and HOOK name it.
spellings_tree() {
  TREE="$BATS_TEST_TMPDIR/tree"
  mkdir -p "$TREE/.claude/hooks" "$TREE/.gaia/local/protected"
  cp "$REPO_ROOT/.claude/hooks/autonomy-gate.sh" "$TREE/.claude/hooks/"
  cp -R "$REPO_ROOT/.claude/hooks/lib" "$TREE/.claude/hooks/lib"
  cp -R "$REPO_ROOT/.gaia/scripts" "$TREE/.gaia/scripts"
  cp "$REPO_ROOT/.gaia/autonomy-protected-paths.json" "$TREE/.gaia/"
  # The web app's package descriptor: without it the protected set cannot be
  # read and every guarded write is refused for that reason, not as protected.
  mkdir -p "$TREE/apps/web"
  cp "$REPO_ROOT/apps/web/gaia.package.json" "$TREE/apps/web/"
  git -C "$TREE" init -q -b main
  jq -n '{enabled: true, expires_at: (now + 3600 | todate), may_merge: false}' >"$TREE/.gaia/local/protected/autonomy.json"
  HOOK="$TREE/.claude/hooks/autonomy-gate.sh"
}

# drop_spelling <spelling>: remove one spelling from the tree's library, and
# prove it went, so a no-op edit cannot pass for a removal.
drop_spelling() {
  local library="$TREE/$SPELLINGS_LIBRARY"
  sed -i.bak "s#'$1' ##" "$library"
  rm -f "$library.bak"
  ! bash -c '. "$1"; printf "%s\n" "${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]}"' _ "$library" | grep -qxF -- "$1"
}

# call <tool> <tool_input-json> [PATH]: run the tree's gate on one call from its root.
call() {
  local payload
  payload=$(jq -nc --arg tool "$1" --argjson input "$2" --arg cwd "$TREE" \
    '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: $tool, tool_input: $input}')
  run env PATH="${3:-$PATH}" bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOK"
}

denied() {
  [ "$status" -eq 0 ] || return 1
  [ "$(jq -r '.hookSpecificOutput.permissionDecision' <<<"$output")" = deny ]
}
silent() { [ "$status" -eq 0 ] && [ -z "$output" ]; }
spellings_blocked() {
  [ "$status" -eq 2 ] && [[ "$output" == *"BLOCKED: autonomy-gate.sh cannot load autonomy-guarded-spellings.sh"* ]]
}

# no_jq_path: a PATH holding the tools the gate needs before its jq arm, jq absent.
no_jq_path() {
  local bin="$BATS_TEST_TMPDIR/nojq" tool
  mkdir -p "$bin"
  for tool in bash cat dirname tr sed grep; do ln -sf "$(command -v "$tool")" "$bin/$tool"; done
  printf '%s' "$bin"
}

# long_benign_heredoc: a 500-line Python heredoc with a shell assignment and
# `$OUT` expansions that names no guarded spelling and glues no expansion to a
# fragment of one. 500 lines: past the pre-filter, a full scan of it outruns
# the gate's deadline and is refused.
long_benign_heredoc() {
  local index
  printf 'OUT=$(mktemp)\npython3 - "$OUT" <<'"'"'EOF'"'"'\nimport sys, json\n'
  for ((index = 0; index < 500; index++)); do
    printf 'value_%d = {"name": "item%d", "count": %d, "flag": value_%d == 3}\n' "$index" "$index" "$index" "$index"
  done
  printf 'EOF\necho "wrote $OUT"\n'
}

# bats test_tags=protected
@test "a long benign heredoc with assignments exits at the live gate's raw pre-filter on /bin/bash, an assembled protected write after it gets past the pre-filter, and that write alone is denied as protected" {
  local command payload trace_hook="$BATS_TEST_TMPDIR/tree/.claude/hooks/autonomy-gate-trace.sh"
  spellings_tree
  command=$(long_benign_heredoc)
  [ "$(grep -c '^value_' <<<"$command")" -eq 500 ]
  # The path taken, not the wall time, which swings with the runner's load: a
  # copy of the gate says on stderr and exits when a call gets past the raw
  # pre-filter.
  cp "$HOOK" "$trace_hook"
  sed -i.bak 's/^_gate_scripts=/echo past-the-pre-filter >\&2; exit 0; &/' "$trace_hook"
  grep -qF 'echo past-the-pre-filter >&2; exit 0; _gate_scripts=' "$trace_hook"
  payload=$(jq -nc --arg cwd "$TREE" --arg command "$command" \
    '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: $command}}')
  run /bin/bash -c 'printf "%s" "$1" | /bin/bash "$2"' _ "$payload" "$trace_hook"
  silent
  # A long benign prefix must not hide an assembly at its end: no size bound
  # sits ahead of the Bash arm.
  payload=$(jq -nc --arg cwd "$TREE" --arg command "$command"$'\n''D=.claude; rm $D/hooks/h.sh' \
    '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: $command}}')
  run /bin/bash -c 'printf "%s" "$1" | /bin/bash "$2"' _ "$payload" "$trace_hook"
  [[ "$output" == *"past-the-pre-filter"* ]] || return 1
  # The full scan runs against a copy with a deadline no loaded runner outruns,
  # so the denial is the protected path's and not the unverified-command
  # fallback's.
  sed -i.bak 's/^AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=.*/AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=60/' "$HOOK"
  grep -qxF 'AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=60' "$HOOK"
  payload=$(jq -nc --arg cwd "$TREE" --arg command 'D=.claude; rm $D/hooks/h.sh' \
    '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: $command}}')
  run /bin/bash -c 'printf "%s" "$1" | /bin/bash "$2" 2>/dev/null' _ "$payload" "$HOOK"
  denied
  [[ "$output" == *"governs the harness itself"* ]] || return 1
  [[ "$output" != *"could not verify"* ]]
}

# bats test_tags=protected
@test "a missing or unparseable spellings library refuses every call instead of allowing it" {
  local broken="$BATS_TEST_TMPDIR/broken"
  spellings_tree
  rm "$TREE/$SPELLINGS_LIBRARY"
  call Bash '{"command":"ls -la"}'
  spellings_blocked
  call Write "{\"file_path\":\"$TREE/README.md\"}"
  spellings_blocked
  call AskUserQuestion '{"questions":[]}'
  spellings_blocked
  printf '<<<<<<< x\n' | cat - "$REPO_ROOT/$SPELLINGS_LIBRARY" >"$broken"
  cp "$broken" "$TREE/$SPELLINGS_LIBRARY"
  call Bash '{"command":"ls -la"}'
  spellings_blocked
}

@test "an ordinary Bash call exits at the raw pre-filter, with only the spellings library loaded" {
  local bin="$BATS_TEST_TMPDIR/catonly" payload
  spellings_tree
  mkdir -p "$bin"
  ln -s "$(command -v cat)" "$bin/cat"
  payload=$(jq -nc --arg cwd "$TREE" '{session_id: "s1", cwd: $cwd, tool_name: "Bash", tool_input: {command: "ls -la /tmp"}}')
  run env PATH="$bin" "$(command -v bash)" -c 'printf "%s" "$1" | "$2" -x "$3"' _ "$payload" "$(command -v bash)" "$HOOK"
  [ "$status" -eq 0 ]
  [[ "$output" == *"exit 0"* ]] || return 1
  [[ "$output" != *"_gate_scripts="* ]] || return 1
  [[ "$output" != *"load "* ]]
}

@test "the raw pre-filter lets a command exit when no assignment can complete a guarded spelling, and sends every shape that can on to the gate" {
  local bin="$BATS_TEST_TMPDIR/catonly" command payload shell continued=$'F=CLAUDE; rm $F\\\n.md'
  spellings_tree
  mkdir -p "$bin"
  ln -s "$(command -v cat)" "$bin/cat"
  # A bare glob's write scan (has_write_spelling) runs sed; without it that scan sees no write.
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
    # a glob in a word holding neither.
    for command in 'D=out; ls $D/x' 'D=.claude; rm -r $D' 'F=CLAUDE; rm $F.md' 'F=.md; rm CLAUDE$F' \
      'A=CLAU; rm ${A}DE.md' 'D=.cla; F=ude/; rm $D$F' 'D=.cla; D+=ude/; rm ${D}hooks/h.sh' \
      'D=.cla; D+=ude; rm -r $D' 'D=.cla"ude/"; rm ${D}hooks/h.sh' 'D=.claude; rm "$D"/hooks/h.sh' \
      'A=1; B+=zzz; echo ok; D=.cla; D+=ude; rm -r $D' 'F=CLAUDE.; rm "$F"md' 'F=CLAUDE.; rm $F\md' \
      'D=local/pro; rm "$D"tected' 'A=auto; rm ${A}\nomy-x' "$continued" \
      'X=ude/; D=.cla; D+=$X; rm ${D}h' 'D=.cla; D+=ude/hooks/h.sh; rm $D' \
      'P=CLAUDE.m?; printf x > $P' 'P=CLAUDE.[m]d; printf x > $P' 'F=.cla; printf x > $F*/hooks/block.sh' \
      'F=.cla; printf x > ${F}*/hooks/block.sh' 'P=( CLAUDE.m? ); printf x > $P' 'P=(CLAUDE.[m]d); printf x > $P' \
      'A=1; echo $A > CLAUDE.m?' 'A=1; echo $A; rm .cla*/hooks/h.sh'; do
      echo "case: $shell reaches the gate: $command"
      payload=$(jq -nc --arg cwd "$TREE" --arg command "$command" '{session_id: "s1", cwd: $cwd, tool_name: "Bash", tool_input: {command: $command}}')
      run env PATH="$bin" "$shell" -c 'printf "%s" "$1" | "$2" -x "$3"; true' _ "$payload" "$shell" "$HOOK"
      [[ "$output" == *"_gate_scripts="* ]] || return 1
    done
  done
}

# bats test_tags=protected
@test "a write through a glob in an assigned value is denied as protected with the switch live" {
  local command
  spellings_tree
  # The gate expands the pattern against its working directory: the tree's own
  # file, so the test holds wherever bats starts.
  touch "$TREE/CLAUDE.md"
  cd "$TREE"
  for command in 'P=CLAUDE.m?; printf x > $P' 'P=CLAUDE.[m]d; printf x > $P' 'P=( CLAUDE.m? ); printf x > $P'; do
    echo "case: denied: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    denied || return 1
    grep -qF -- 'CLAUDE.md governs the harness itself' <<<"$output" || return 1
  done
}

# bats test_tags=protected
@test "a redirect through a glob beside an unrelated assignment and expansion is denied as protected with the switch live" {
  local command
  spellings_tree
  touch "$TREE/CLAUDE.md"
  cd "$TREE"
  for command in 'A=1; echo $A > CLAUDE.m?' 'A=1; echo $A >> CLAUDE.[m]d'; do
    echo "case: denied: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    denied || return 1
    grep -qF -- 'CLAUDE.md governs the harness itself' <<<"$output" || return 1
  done
}

@test "the raw pre-filter admits an assembled spelling from a pretty-printed payload, under a preset fragment cache and under a caller's empty IFS, and admits a command whose split fails or whose bare glob's write scan cannot load" {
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
  # The first three cases' stubs move SECONDS past the deadline at one point, so
  # only the check right after it can answer; with that check gone the scan goes
  # on and the status or the call count changes. The brace-removal case passes a
  # deadline already past, then stubs the helper's rc 1 to show the caller admits.
  for shell in /bin/bash "$(command -v bash)"; do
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
    echo "case: $shell, the word loop"
    run "$shell" -c '. "$1"; calls=0
      _gaia_autonomy_regex_admits() { calls=$((calls + 1)); [ "$calls" -lt 4 ] || SECONDS=100; return 1; }
      AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=50; gaia_autonomy_may_assemble_guarded_spelling "$2"; echo "rc=$? calls=$calls"' _ \
      "$TREE/$SPELLINGS_LIBRARY" ':{"command":"A=1; B+=zzz; echo $A"}}'
    [ "$output" = "rc=0 calls=4" ]
    echo "case: $shell, the brace removal, and the pre-filter admitting on it"
    run "$shell" -c '. "$1"; _gaia_autonomy_unbraced "x\${a}*" 0' _ "$TREE/$SPELLINGS_LIBRARY"
    [ "$status" -eq 1 ]
    run "$shell" -c '. "$1"; _gaia_autonomy_unbraced() { return 1; }; gaia_autonomy_may_assemble_guarded_spelling "$2"' _ \
      "$TREE/$SPELLINGS_LIBRARY" ':{"command":"A=1; ls *.ts; echo $A"}}'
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

@test "the raw pre-filter reads the library: a dropped spelling lets the call skip a gate that would refuse it" {
  local input
  spellings_tree
  rm "$TREE/.gaia/scripts/autonomy-lib.sh"
  input="{\"file_path\":\"$TREE/CLAUDE.local.md\"}"
  call Write "$input"
  [ "$status" -eq 2 ]
  [[ "$output" == *"cannot load autonomy-lib.sh"* ]] || return 1
  drop_spelling CLAUDE.local.md
  call Write "$input"
  silent
}

@test "the jq arm reads the library: with jq absent a dropped spelling stops being refused" {
  local input='{"command":"rm CLAUDE.local.md","description":"tidy the .claude/ notes"}' bin
  bin=$(no_jq_path)
  spellings_tree
  call Bash "$input" "$bin"
  [ "$status" -eq 2 ]
  grep -qF -- 'BLOCKED: jq is not on PATH' <<<"$output" || return 1
  drop_spelling CLAUDE.local.md
  call Bash "$input" "$bin"
  [ "$status" -eq 0 ]
}

@test "is_protected reads the library: a dropped spelling lets a write the gate denies pass" {
  local input='{"command":"cat .claude/skills/s/SKILL.md; rm CLAUDE.local.md"}'
  spellings_tree
  call Bash "$input"
  denied
  grep -qF -- 'CLAUDE.local.md governs the harness itself' <<<"$output" || return 1
  drop_spelling CLAUDE.local.md
  call Bash "$input"
  silent
}

@test "an emptied spellings list fails closed: a protected write is still denied with the switch live" {
  local input='{"command":"rm CLAUDE.local.md"}'
  spellings_tree
  sed -i.bak "s#^GAIA_AUTONOMY_GUARDED_SPELLINGS=.*#GAIA_AUTONOMY_GUARDED_SPELLINGS=()#" "$TREE/$SPELLINGS_LIBRARY"
  rm -f "$TREE/$SPELLINGS_LIBRARY.bak"
  [ "$(bash -c '. "$1"; printf "%s" "${#GAIA_AUTONOMY_GUARDED_SPELLINGS[@]}"' _ "$TREE/$SPELLINGS_LIBRARY")" = 0 ]
  call Bash "$input"
  denied
  grep -qF -- 'CLAUDE.local.md governs the harness itself' <<<"$output" || return 1
}

@test "an unset spellings list fails closed: a protected write is still denied with the switch live" {
  local input='{"command":"rm CLAUDE.local.md"}'
  spellings_tree
  sed -i.bak "s#^GAIA_AUTONOMY_GUARDED_SPELLINGS=.*#unset GAIA_AUTONOMY_GUARDED_SPELLINGS#" "$TREE/$SPELLINGS_LIBRARY"
  rm -f "$TREE/$SPELLINGS_LIBRARY.bak"
  [ -z "$(bash -c '. "$1"; printf "%s" "${GAIA_AUTONOMY_GUARDED_SPELLINGS+set}"' _ "$TREE/$SPELLINGS_LIBRARY")" ]
  call Bash "$input"
  denied
  grep -qF -- 'CLAUDE.local.md governs the harness itself' <<<"$output" || return 1
}
