#!/usr/bin/env bats
# The autonomy gate reads its guarded spellings from one library. Each test runs
# a copy of the gate in a scratch tree; the tests that drop a spelling from its
# library fail for a reader that kept its own copy of the list. The deny cases
# here also exercise the Bash arm's libraries (autonomy-assignments.sh,
# autonomy-statements.sh, bash-write-target.sh, audit-loop-write-scan.sh), named
# so a change to one of them selects this suite. The raw pre-filter's own
# matrix lives in autonomy-gate-prefilter.bats.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  . "$REPO_ROOT/.gaia/tests/helpers/autonomy-spellings-tree.sh"
}

# drop_spelling <spelling>: remove one spelling from the tree's library, and
# prove it went, so a no-op edit cannot pass for a removal.
drop_spelling() {
  local library="$TREE/$SPELLINGS_LIBRARY"
  sed -i.bak "s#'$1' ##" "$library"
  rm -f "$library.bak"
  ! bash -c '. "$1"; printf "%s\n" "${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]}"' _ "$library" | grep -qxF -- "$1"
}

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
  # The path taken, not the wall time: a copy of the gate says on stderr and
  # exits when a call gets past the raw pre-filter, and its deadline is raised
  # past what a loaded runner reaches, since the pre-filter admits once the
  # deadline has passed.
  cp "$HOOK" "$trace_hook"
  sed -i.bak 's/^_gate_scripts=/echo past-the-pre-filter >\&2; exit 0; &/' "$trace_hook"
  grep -qF 'echo past-the-pre-filter >&2; exit 0; _gate_scripts=' "$trace_hook"
  sed -i.bak 's/^AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=.*/AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=60/' "$trace_hook"
  grep -qxF 'AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=60' "$trace_hook"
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
