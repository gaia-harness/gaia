#!/usr/bin/env bats
# The autonomy gate reads its guarded spellings from one library. Each test runs
# a copy of the gate in a scratch tree; the tests that drop a spelling from its
# library fail for a reader that kept its own copy of the list. The last test is
# the deny case for a glob word that can reach a protected path; how the gate
# reads such words is in autonomy-gate-glob.bats.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  SPELLINGS_LIBRARY='.claude/hooks/lib/autonomy-guarded-spellings.sh'
  . "$BATS_TEST_DIRNAME/../helpers/autonomy-gate-tree.sh"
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
  [[ "$output" == *"exit 0"* ]]
  [[ "$output" != *"_gate_scripts="* ]]
  [[ "$output" != *"load "* ]]
}

@test "the raw pre-filter lets an expansion with no assignment exit, and sends an assignment named by an expansion on to the gate" {
  local bin="$BATS_TEST_TMPDIR/catonly" command payload
  spellings_tree
  mkdir -p "$bin"
  ln -s "$(command -v cat)" "$bin/cat"
  for command in 'ls $TMPDIR' 'git log --format=%H -1' 'D=out; ls out'; do
    echo "case: exits at the pre-filter: $command"
    payload=$(jq -nc --arg cwd "$TREE" --arg command "$command" '{session_id: "s1", cwd: $cwd, tool_name: "Bash", tool_input: {command: $command}}')
    run env PATH="$bin" "$(command -v bash)" -c 'printf "%s" "$1" | "$2" -x "$3"' _ "$payload" "$(command -v bash)" "$HOOK"
    [ "$status" -eq 0 ]
    [[ "$output" == *"exit 0"* ]]
    [[ "$output" != *"_gate_scripts="* ]]
  done
  # Past the pre-filter the gate needs tools this PATH lacks, so its exit
  # status says nothing here; the trace alone shows how far it got.
  payload=$(jq -nc --arg cwd "$TREE" '{session_id: "s1", cwd: $cwd, tool_name: "Bash", tool_input: {command: "D=out; ls $D"}}')
  run env PATH="$bin" "$(command -v bash)" -c 'printf "%s" "$1" | "$2" -x "$3"; true' _ "$payload" "$(command -v bash)" "$HOOK"
  [[ "$output" == *"_gate_scripts="* ]]
}

@test "the raw pre-filter reads the library: a dropped spelling lets the call skip a gate that would refuse it" {
  local input
  spellings_tree
  rm "$TREE/.gaia/scripts/autonomy-lib.sh"
  input="{\"file_path\":\"$TREE/CLAUDE.local.md\"}"
  call Write "$input"
  [ "$status" -eq 2 ]
  [[ "$output" == *"cannot load autonomy-lib.sh"* ]]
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
  drop_spelling CLAUDE.local.md
  call Bash "$input" "$bin"
  [ "$status" -eq 0 ]
}

@test "is_protected reads the library: a dropped spelling lets a write the gate denies pass" {
  local input='{"command":"cat .claude/skills/s/SKILL.md; rm CLAUDE.local.md"}'
  spellings_tree
  call Bash "$input"
  denied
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
}

@test "an unset spellings list fails closed: a protected write is still denied with the switch live" {
  local input='{"command":"rm CLAUDE.local.md"}'
  spellings_tree
  sed -i.bak "s#^GAIA_AUTONOMY_GUARDED_SPELLINGS=.*#unset GAIA_AUTONOMY_GUARDED_SPELLINGS#" "$TREE/$SPELLINGS_LIBRARY"
  rm -f "$TREE/$SPELLINGS_LIBRARY.bak"
  [ -z "$(bash -c '. "$1"; printf "%s" "${GAIA_AUTONOMY_GUARDED_SPELLINGS+set}"' _ "$TREE/$SPELLINGS_LIBRARY")" ]
  call Bash "$input"
  denied
}

# bats test_tags=protected
@test "under autonomy, a glob or brace word that can reach a protected path is denied, from the raw pre-filter on" {
  local command
  local -a commands
  glob_tree
  # `m*(.)` (a zsh qualifier) and `m@(d)?` (an extglob) reach the same `(` rule.
  commands=('rm -f CLAUDE.m?' 'rm -f CLAUDE.[m]d' 'rm -f ?claude/agents/a.md' 'rm -f .c*/agents/a.md'
    'rm -f .claude/agen*/a.md' 'rm -f .claude/nomatch*/a.md' 'rm -f {CLAUDE,README}.md' 'rm -f *'
    'rm -f CLAUDE.m*(.)' 'echo x > CLAUDE.m?' 'cp out/x.log CLAUDE.m?'
    'cp out/x.log CLAUDE.m@(d)?' 'rm -f .claude{/agents,}/a.md' 'rm * "$(true)"'
    'rm -f {.,x}/CLAUDE.m?' 'rm -f .*/CLAUDE.m?' 'rm -f CLAUDE.(md|x)' 'rm -f CLAUDE.!(x)'
    'rm -f (.claude/agents)/a.md' 'rm "CLAUDE.m"? "$(true)"' 'rm -r .claude/a*' 'mv .claude/ag?nts out/'
    'rm -f .claude/(agents|x)/a.md "$(true)"' 'rm -f CLAUDE.("md"|x)' 'rm -f (.claude/agents|x)/a.md'
    'rm -f $D/.claude/a*' 'rm -f ${D}/.claude/a*' 'rm -f "$(echo out)"/.claude/a*' 'rm -f $(echo out)/.claude/a*'
    'rm -f `pwd`/.claude/a*' 'rm -f ~/.claude/a*' 'rm -f ~+/.claude/a*' 'echo x | tee ~+/CLAUDE.md*'
    'rm -f $D/{CLAUDE.md,x}'
    # A directory a protected path lies under, which goes with everything in it.
    'rm -rf .c*' 'mv .c* out/' 'rm -rf .g*' 'rm -rf ap*' 'rm -rf .c*/'
    'rm -rf .cl?ude' 'rm -rf .[c]laude' 'rm -rf ap?s/w?b' 'rm -rf .gaia/scr*' 'rm -rf .gaia/loc[a]l/prot*'
    'rm -rf {.claude,out}' 'rm -rf .{gaia,x}' 'mv {apps,x} out/' 'rm -rf apps/{web,x}' 'rm -rf .gaia/{scripts,x}')
  # `**/a.md` names no guarded spelling, so only a bash with globstar can see
  # that it reaches a protected file and park it.
  if [ "$(bash -c 'printf %s "${BASH_VERSINFO[0]}"')" -ge 4 ]; then
    commands+=('rm -f **/a.md')
  fi
  for command in "${commands[@]}"; do
    echo "case: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    denied
    [[ "$(jq -r '.hookSpecificOutput.permissionDecisionReason' <<<"$output")" == *"governs the harness"* ]] || return 1
  done
  # No word here names a guarded spelling, so the expansion alone
  # (a `$` form, a command substitution, a tilde) must be what refuses, as a
  # command to redo and not a park.
  for command in 'rm -f $D/*.log' 'rm -f ${D}/*.log' 'rm -f "$D"/*.log' 'rm -f out/$D*.log' 'rm -f $D/{x,y}.log' \
    'rm -f $(echo out)/*.log' 'rm -f "$(echo out)"/{x,y}.log' 'rm -f `pwd`/out/*.log' \
    'rm -f ~/*.log' 'rm -f ~/{x,y}.log' 'rm -f ~+/out/*.log' 'echo x > $D/x.?' 'echo x | tee $D/x.?' \
    'cp out/x.log ~/x.?' 'echo x | tee ~+/CLAUDE.m?' 'echo x | tee ~+/.c*' 'rm -f $PWD/CLAUDE.m?' \
    'rm -f ${PWD}/.c*' 'rm -f "$(pwd)"/.c*' 'rm -f ${X:-CLAUDE.m?}' 'rm -f {~+,x}/CLAUDE.m?' \
    'rm -f {,x}~+/CLAUDE.m?' 'rm -f $PWD/.c(laude)/agents/a.md' "rm -f \$'.c'*/agents/a.md" \
    'rm -f $=PWD/CLAUDE.m?' 'rm -f $~PWD/.c*/agents/a.md' 'rm -f "$TMPDIR"/gaia-*.json' \
    $'bash <<EOF\nrm \'$PWD/.c\'*\nEOF'; do
    echo "case: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    denied
    [[ "$(jq -r '.hookSpecificOutput.permissionDecisionReason' <<<"$output")" == *"could not verify this command"* ]] || return 1
  done
  echo "case: Monitor, an expansion word naming a guarded spelling"
  call Monitor '{"command":"rm -f $D/.claude/a*"}'
  denied
  [[ "$(jq -r '.hookSpecificOutput.permissionDecisionReason' <<<"$output")" == *"governs the harness"* ]] || return 1
  echo "case: Monitor, an expansion word naming none"
  call Monitor '{"command":"rm -f $D/*.log"}'
  denied
  [[ "$(jq -r '.hookSpecificOutput.permissionDecisionReason' <<<"$output")" == *"could not verify this command"* ]] || return 1
}
