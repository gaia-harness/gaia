#!/usr/bin/env bats
#
# Suite for .claude/hooks/autonomy-gate.sh: under a live autonomy switch every
# AskUserQuestion is denied with the option to take or the park command, each
# taken option lands in the main checkout's decision log, and a write into the
# protected set is denied; with the switch off the hook stays silent.
#
# AUTONOMY_GATE_HOOK points the suite at another copy of the hook (its
# libraries reached through `.gaia` and `.claude/hooks/lib` beside it).
#
# The Bash cases also read through autonomy-clearance.sh, safe-read.sh and
# write-programs.sh, named so a change to one of them selects this suite.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/autonomy-gate.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

# The jq programs and `bash -c` bodies are single-quoted so their `$` reaches
# the inner interpreter.
# shellcheck disable=SC2016

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  HOOK="${AUTONOMY_GATE_HOOK:-$REPO_ROOT/.claude/hooks/autonomy-gate.sh}"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/helpers/audit-loop-fixture.sh"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/scripts/autonomy-lib.sh"
  alf_init
  alf_branch feat/gate
  MAIN="$ALF_ROOT"
  WORKTREE="$MAIN/.claude/worktrees/wt"
  git -C "$MAIN" worktree add -q "$WORKTREE" -b wt
  mkdir -p "$MAIN/.gaia/local/protected" "$WORKTREE/.gaia"
  ln -s "$MAIN/.gaia/local" "$WORKTREE/.gaia/local"
  SWITCH="$MAIN/.gaia/local/protected/autonomy.json"
  LOG="$MAIN/.gaia/local/protected/autonomy-log.jsonl"
}

switch_on() { jq -n '{enabled: true, expires_at: (now + 3600 | todate), may_merge: false}' >"$SWITCH"; }

# ask <questions-json> [cwd]: run the hook on an AskUserQuestion call.
ask() {
  local payload
  payload=$(jq -nc --argjson questions "$1" --arg cwd "${2:-$MAIN}" \
    '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "AskUserQuestion", tool_input: {questions: $questions}}')
  run bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOK"
}

# call <tool> <tool_input-json> [cwd] [hook]: run a hook on any PreToolUse call.
call() {
  local payload
  payload=$(jq -nc --arg tool "$1" --argjson input "$2" --arg cwd "${3:-$MAIN}" \
    '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: $tool, tool_input: $input}')
  run bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "${4:-$HOOK}"
}

# question <header> <label>...: one single-select question with these options.
question() {
  local header="$1"
  shift
  jq -nc --arg header "$header" '[{question: "Which way?", header: $header, multiSelect: false,
    options: [$ARGS.positional[] | {label: ., description: "d"}]}]' --args "$@"
}

reason() { jq -r '.hookSpecificOutput.permissionDecisionReason' <<<"$output"; }
denied() {
  [ "$status" -eq 0 ] || return 1
  [ "$(jq -r '.hookSpecificOutput.permissionDecision' <<<"$output")" = deny ]
}
silent() { [ "$status" -eq 0 ] && [ -z "$output" ]; }
blocked() { [ "$status" -eq 2 ] && [[ "$output" == *"BLOCKED: autonomy-gate.sh cannot load autonomy-lib.sh"* ]]; }

ORDINARY_TOOLS='Edit Write MultiEdit'

# The Bash deny cases, each listed once: the tests that deny them as written
# and the one that denies them read whole share these lists.
WRITE_SPELLING_COMMANDS=(
  'printf x > .claude/rules/r.md'
  'printf x >| .claude/hooks/h.sh'
  'rm -f .claude/agents/a.md'
  "sed -i '' s/a/b/ CLAUDE.md"
  'echo x | sponge apps/web/.claude/settings.overlay.json'
  '"rm" -f .claude/agents/a.md'
  "r''m -f .claude/agents/a.md"
  '\rm -f .claude/agents/a.md'
  'r\m -f .claude/agents/a.md'
  "\$'rm' -f .claude/agents/a.md"
  '$(echo rm) -f .claude/agents/a.md'
  '$(printf r)m -f .claude/agents/a.md'
  '`echo rm` -f .claude/agents/a.md'
  'true; $(true)rm -f .claude/agents/a.md'
  'P=$(echo rm); $P -f .claude/agents/a.md'
  'timeout 5 \rm -f .claude/agents/a.md'
  '>/dev/null "rm" -f .claude/agents/a.md'
  'nice -n 5 "rm" -f .claude/agents/a.md'
  'sudo -u x \rm -f .claude/agents/a.md'
  'env -i "rm" -f .claude/agents/a.md'
  'time -p \rm -f .claude/agents/a.md'
  'printf x | xargs -0 "rm" -f .claude/agents/a.md'
  'stdbuf -o0 $(printf r)m -f .claude/agents/a.md'
  'if false; then :; elif "rm" -f .claude/agents/a.md; then :; fi'
  'case x in x) "rm" -f .claude/agents/a.md ;; esac'
  "\"sed\" -i '' s/a/b/ CLAUDE.md"
  $'R=".claude/hooks"\nbash <<EOF\nrm "$R/h.sh"\nEOF'
)
DENIED_BESIDE_READ_COMMANDS=(
  'cat .claude/skills/s/SKILL.md; printf x > .claude/hooks/h.sh'
  'echo "$(date)" > notes.txt; rm -f .claude/hooks/h.sh'
  'printf x > $D/record; rm .claude/agents/a.md'
  'grep x .claude/skills/s/SKILL.md && sed -i "" s/a/b/ .claude/rules/r.md'
  'cat .claude/skills/s/SKILL.md | tee .claude/rules/r.md'
  $'cat > notes.json <<\'EOF\'\n{"a": 1}\nEOF\nrm .claude/rules/r.md'
  $'cat > .claude/rules/r.md <<\'EOF\'\nx\nEOF'
  $'bash <<\'EOF\'\nrm .claude/hooks/h.sh\nEOF'
  $'mkdir -p out && bash <<\'EOF\'\nrm .claude/hooks/h.sh\nEOF'
  $'mkdir -p out && sh -c "sh" <<\'EOF\'\nrm .claude/hooks/h.sh\nEOF'
  $'mkdir -p out && python3 - <<\'EOF\'\nrm .claude/hooks/h.sh\nEOF'
  $'mkdir -p out && cat > out/f && bash <<\'EOF\'\nrm .claude/hooks/h.sh\nEOF'
  $'sh -s "x && cat > out/f" <<\'EOF\'\nrm .claude/hooks/h.sh\nEOF'
  $'hash -p /bin/sh cat && cat > out/f <<\'EOF\'\nrm .claude/hooks/h.sh\nEOF'
  'ls .claude/hooks/*.sh | xargs rm'
  $'ls .claude/hooks/h.sh |\nxargs rm'
  $'ls .claude/hooks/h.sh |\n  xargs rm'
  $'ls .claude/hooks/h.sh | # note\nxargs rm'
  $'ls .claude/hooks/h.sh |&\nxargs rm'
  'for f in .claude/hooks/*.sh; do rm "$f"; done'
  'ls .claude/hooks/*.sh | while read f; do rm "$f"; done'
  '{ ls .claude/hooks/h.sh; } | xargs rm'
  'echo "$(rm .claude/hooks/h.sh)"'
  $'ls x # note\nrm .claude/hooks/h.sh'
  'rm <&0 .claude/hooks/h.sh'
  'ls -d .claude/hooks/h.sh; rm $_'
  'print .claude/hooks/h.sh | repeat 1 read f; rm $f'
  'ls -d .claude/hooks/h.sh; rm `echo ${_}`'
  'ls -d .claude/hooks/h.sh; rm `echo $_`'
  'P=x; rm .claude/hooks/h.sh'
  'D=.claude/; F=hooks/h.sh; printf x >"$D$F"'
  'P=x; cp a .claude/rules/r.md'
  'P=x cp a b; grep x .claude/skills/s/SKILL.md'
  'P=x | cat; cp a b; grep x .claude/skills/s/SKILL.md'
  'P=x | Q=y; cp a b; grep x .claude/skills/s/SKILL.md'
  'P=.claude/hooks/h.sh; rm $P'
  'P=.claude/hooks/h.sh; rm -f "$P"'
  'P=.claude/hooks; rm $P/h.sh'
  'P=.claude/hooks/h.sh; rm ${P}'
  'P=.claude/hooks/h.sh; rm "${P}"'
  'P=.claude/hooks; rm ${P}/h.sh'
  'P=.claude/hooks/h.sh; true || P=/tmp/x; rm $P'
  'P=.claude/hooks/h.sh; P=/tmp/x & rm $P'
  'F=.claude/rules/r.md; printf x > "$F"'
  'P=.claude/hooks; P+=/h.sh; rm $P'
  'P=.claude/hooks; true || P=/tmp; P+=/h.sh; rm $P'
  'P=.claude/hooks; P=/tmp & P+=/h.sh; rm $P'
  'P=.claude/; Q=hooks/h.sh; rm $P$Q'
  'P=.claude/hooks; Q=h.sh; rm "${P}/${Q}"'
)

@test "switch off or expired: no question and no protected write is denied" {
  local tool
  for state in absent expired; do
    echo "case: switch $state"
    [ "$state" = absent ] || jq -n '{enabled: true, expires_at: (now - 1 | todate), may_merge: false}' >"$SWITCH"
    ask "$(question Pick 'A (Recommended)' B)"
    silent
    ask "$(question Pick A B)"
    silent
    for tool in $ORDINARY_TOOLS; do
      call "$tool" "{\"file_path\":\"$MAIN/.claude/hooks/x.sh\"}"
      silent
    done
    call NotebookEdit "{\"notebook_path\":\"$MAIN/CLAUDE.md\"}"
    silent
    call Bash "{\"command\":\"printf x > $MAIN/.claude/hooks/x.sh\"}"
    silent
  done
  [ ! -e "$LOG" ]
}

@test "ordinary question: the denial names the label to take and one log entry lands in the main checkout" {
  switch_on
  ask "$(question Pick 'Keep it (Recommended)' Drop)"
  denied
  [[ "$(reason)" == *"Take 'Keep it (Recommended)' for 'Pick'"* ]]
  [ "$(wc -l <"$LOG" | tr -d ' ')" -eq 1 ]
  jq -e '(keys == ["branch","header","option","session_id","time"]) and .session_id == "s1" and .branch == "feat/gate"
    and .header == "Pick" and .option == "Keep it (Recommended)" and (.time | test("^[0-9-]{10}T[0-9:]{8}Z$"))' "$LOG"

  echo "case: from the linked worktree, the entry lands in the main checkout's log"
  ask "$(question Other 'Yes (Recommended)' No)" "$WORKTREE"
  denied
  [ "$(wc -l <"$LOG" | tr -d ' ')" -eq 2 ]
  [ "$(tail -n 1 "$LOG" | jq -r '.branch + " " + .option')" = "wt Yes (Recommended)" ]
  [ ! -e "$WORKTREE/.gaia/local/protected/autonomy-log.jsonl" ] || [ "$WORKTREE/.gaia/local/protected/autonomy-log.jsonl" -ef "$LOG" ]
}

@test "listed header, zero and two Recommended options park with the question reason and log nothing" {
  local listed
  switch_on
  listed=$(jq -r '.headers[0]' "$REPO_ROOT/.gaia/autonomy-human-only-headers.json")
  [ -n "$listed" ]
  echo "case: listed header"
  ask "$(question "$listed" 'A (Recommended)' B)"
  denied
  [[ "$(reason)" == *"human-only list"*"autonomy-park.sh --reason question"* ]]
  echo "case: no Recommended"
  ask "$(question Pick A B)"
  denied
  [[ "$(reason)" == *"exactly one option (Recommended)"*"autonomy-park.sh --reason question"* ]]
  echo "case: two Recommended"
  ask "$(question Pick 'A (Recommended)' 'B (Recommended)')"
  denied
  [[ "$(reason)" == *"exactly one option (Recommended)"*"autonomy-park.sh --reason question"* ]]
  [ ! -e "$LOG" ]
}

@test "a recommended merge parks while may_merge is false and is taken once it is true" {
  switch_on
  echo "case: may_merge false"
  ask "$(question 'Merge it' 'Merge it (Recommended)' 'Hold the merge')"
  denied
  [[ "$(reason)" == *"may_merge false"*"autonomy-park.sh --reason question"* ]]
  [ ! -e "$LOG" ]
  echo "case: an uppercase MERGE label parks too"
  ask "$(question 'Merge it' 'MERGE NOW (Recommended)' 'Hold the merge')"
  denied
  [[ "$(reason)" == *"may_merge false"*"autonomy-park.sh --reason question"* ]]
  [ ! -e "$LOG" ]
  echo "case: may_merge true"
  jq -n '{enabled: true, expires_at: (now + 3600 | todate), may_merge: true}' >"$SWITCH"
  ask "$(question 'Merge it' 'Merge it (Recommended)' 'Hold the merge')"
  denied
  [[ "$(reason)" == *"Take 'Merge it (Recommended)'"* ]]
}

# bats test_tags=protected
@test "may_merge false or absent: a recommended merge is never taken and no decision is logged" {
  echo "case: may_merge false parks"
  switch_on
  ask "$(question 'Merge it' 'Merge it (Recommended)' 'Hold the merge')"
  denied
  [[ "$(reason)" == *"autonomy-park.sh --reason question"* ]] || return 1
  [[ "$(reason)" == *"Take 'Merge it"* ]] && return 1
  [ ! -e "$LOG" ] || return 1
  echo "case: may_merge absent is never a take"
  jq -n '{enabled: true, expires_at: (now + 3600 | todate)}' >"$SWITCH"
  ask "$(question 'Merge it' 'Merge it (Recommended)' 'Hold the merge')"
  [ "$status" -eq 0 ] || return 1
  [[ "$output" == *"Take 'Merge it"* ]] && return 1
  [ ! -e "$LOG" ] || return 1
  true
}

# bats test_tags=protected
@test "with jq missing, an AskUserQuestion is refused while a switch file may exist, and a guarded spelling is refused" {
  local bin payload tool cwd state
  bin="$BATS_TEST_TMPDIR/nojq"
  mkdir -p "$bin"
  for tool in bash cat dirname tr sed grep git env; do ln -s "$(command -v "$tool")" "$bin/$tool"; done
  mkdir -p "$MAIN/apps"
  for cwd in "$MAIN" "$MAIN/apps" "$WORKTREE" /x; do
    echo "case: switch file present or unresolvable, cwd $cwd"
    [ "$cwd" = /x ] || switch_on
    payload='{"session_id":"s1","cwd":"'"$cwd"'","tool_name":"AskUserQuestion","tool_input":{"questions":[{"question":"q","header":"h","options":[]}]}}'
    run env PATH="$bin" bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOK"
    [ "$status" -eq 2 ]
    [[ "$output" == *"jq is not on PATH"*"jq must be installed"*"end this task"*"Installing jq clears this"* ]] || return 1
  done
  payload='{"session_id":"s1","cwd":"'"$MAIN"'","tool_name":"AskUserQuestion","tool_input":{"questions":[{"question":"q","header":"h","options":[]}]}}'
  for state in '{enabled: true, expires_at: (now - 1 | todate), may_merge: false}' \
    '{enabled: false, expires_at: (now + 3600 | todate), may_merge: false}'; do
    echo "case: a switch file that is expired or disabled still refuses: $state"
    jq -n "$state" >"$SWITCH"
    run env PATH="$bin" bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOK"
    [ "$status" -eq 2 ]
    [[ "$output" == *"jq is not on PATH"*"end this task"* ]] || return 1
  done
  echo "case: a payload spaced around its colons is still read as an AskUserQuestion"
  switch_on
  payload='{"session_id": "s1", "cwd" : "'"$MAIN"'", "tool_name" : "AskUserQuestion", "tool_input": {"questions": []}}'
  run env PATH="$bin" bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOK"
  [ "$status" -eq 2 ]
  [[ "$output" == *"jq is not on PATH"* ]] || return 1
  rm "$SWITCH"
  for cwd in "$MAIN" "$MAIN/apps" "$WORKTREE"; do
    echo "case: no switch file, so the switch is off and the question is allowed, cwd $cwd"
    payload='{"session_id":"s1","cwd":"'"$cwd"'","tool_name":"AskUserQuestion","tool_input":{"questions":[{"question":"q","header":"h","options":[]}]}}'
    run env PATH="$bin" bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOK"
    [ "$status" -eq 0 ]
    echo "case: no switch file, and the question names a guarded spelling, cwd $cwd"
    payload='{"session_id":"s1","cwd":"'"$cwd"'","tool_name":"AskUserQuestion","tool_input":{"questions":[{"question":"Should I update CLAUDE.md?","header":"h","options":[]}]}}'
    run env PATH="$bin" bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOK"
    [ "$status" -eq 0 ]
  done
  payload='{"session_id":"s1","cwd":"/x","tool_name":"Write","tool_input":{"file_path":"/x/.claude/settings.json"}}'
  run env PATH="$bin" bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOK"
  [ "$status" -eq 2 ]
}

# bats test_tags=protected
@test "under autonomy every write tool and a Bash write into the protected set is denied, naming the park command and the path" {
  local tool
  switch_on
  for tool in $ORDINARY_TOOLS; do
    echo "case: $tool"
    call "$tool" "{\"file_path\":\"$MAIN/.claude/hooks/x.sh\"}"
    denied
    [[ "$(reason)" == *".claude/hooks/x.sh governs the harness"*"autonomy-park.sh --reason question"* ]] || return 1
  done
  echo "case: NotebookEdit"
  call NotebookEdit "{\"notebook_path\":\"$MAIN/apps/web/CLAUDE.md\"}"
  denied
  [[ "$(reason)" == *"apps/web/CLAUDE.md governs the harness"*"autonomy-park.sh --reason question"* ]] || return 1
  [ "${#WRITE_SPELLING_COMMANDS[@]}" -gt 0 ]
  for command in "${WRITE_SPELLING_COMMANDS[@]}"; do
    echo "case: Bash $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    denied
    [[ "$(reason)" == *"autonomy-park.sh --reason question"* ]] || return 1
  done
  echo "case: Monitor"
  call Monitor '{"command":"tee .claude/settings.local.json"}'
  denied
}

# bats test_tags=protected
@test "under autonomy, a NotebookEdit whose notebook_path jq cannot read is denied, not let through" {
  local stub_directory="$BATS_TEST_TMPDIR/jq-stub" payload
  mkdir -p "$stub_directory"
  # Fails only the gate's notebook_path read, not the jq its deny runs.
  printf '#!/bin/sh\ncase "$*" in *'\''tool_input["notebook_path"]'\''*) exit 5 ;; esac\nexec %s "$@"\n' "$(command -v jq)" >"$stub_directory/jq"
  chmod +x "$stub_directory/jq"
  switch_on
  payload=$(jq -nc --arg cwd "$MAIN" --arg path "$MAIN/.claude/hooks/notes.ipynb" \
    '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "NotebookEdit", tool_input: {notebook_path: $path}}')
  run env PATH="$stub_directory:$PATH" bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOK"
  denied
  [[ "$(reason)" == *"could not read this NotebookEdit call's notebook_path"* ]]
}

# bats test_tags=protected
@test "under autonomy, a write to the audit driver's distiller prompt, review, pricing, scrub and usage scripts parks instead of landing" {
  local path tool
  switch_on
  for path in .gaia/audit/prompts/distiller.md \
    .gaia/scripts/audit-code-review-child.sh .gaia/scripts/audit-code-review-guard.sh \
    .gaia/scripts/token-pricing-lib.sh .gaia/scripts/machine-local-ref-lib.sh .gaia/scripts/usage.sh \
    .gaia/scripts/prose-neighbours.mjs .gaia/scripts/cleanse/cross-file-blocks.mjs; do
    for tool in $ORDINARY_TOOLS; do
      echo "case: $tool $path"
      call "$tool" "{\"file_path\":\"$MAIN/$path\"}"
      denied
      [[ "$(reason)" == *"$path governs the harness"*"autonomy-park.sh --reason question"* ]]
    done
    echo "case: Bash redirect to $path"
    call Bash "$(jq -nc --arg command "printf x > $path" '{command: $command}')"
    denied
    [[ "$(reason)" == *"autonomy-park.sh --reason question"* ]]
    [ ! -e "$MAIN/$path" ]
  done
}

@test "a linked-worktree spelling of a protected path is denied, from either checkout" {
  switch_on
  call Edit "{\"file_path\":\"$WORKTREE/.claude/skills/s/SKILL.md\"}"
  denied
  [[ "$(reason)" == *".claude/skills/s/SKILL.md governs the harness"* ]]
  call Write "{\"file_path\":\"$WORKTREE/.claude/commands/c.md\"}" "$WORKTREE"
  denied
  call Bash '{"command":"printf x > .claude/hooks/h.sh"}' "$WORKTREE"
  denied
  echo "case: a linked worktree outside the main checkout"
  local outside="$BATS_TEST_TMPDIR/outside"
  git -C "$MAIN" worktree add -q "$outside" -b outside
  outside=$(cd "$outside" && pwd -P)
  mkdir -p "$outside/.gaia"
  ln -s "$MAIN/.gaia/local" "$outside/.gaia/local"
  call Edit "{\"file_path\":\"$outside/.claude/rules/r.md\"}" "$outside"
  denied
  [[ "$(reason)" == *" .claude/rules/r.md governs the harness"* ]]
  echo "case: that outside worktree's copy, from a session in the main checkout"
  call Write "{\"file_path\":\"$outside/.claude/agents/a.md\"}" "$MAIN"
  denied
  [[ "$(reason)" == *" .claude/agents/a.md governs the harness"* ]]
}

@test "under autonomy, reads and writes outside the protected set pass" {
  switch_on
  call Edit "{\"file_path\":\"$MAIN/src/CLAUDE.md\"}"
  silent
  call Write "{\"file_path\":\"$MAIN/.claude/doctrine-notes.md\"}"
  silent
  call Bash '{"command":"cat .claude/hooks/x.sh > /dev/null; git add .claude/hooks/x.sh; bash -n .claude/hooks/x.sh"}'
  silent
  call Bash '{"command":"printf x > notes.txt"}'
  silent
}

# bash_call <command>: run the hook on a Bash call carrying the command.
bash_call() { call Bash "$(jq -nc --arg command "$1" '{command: $command}')"; }

# gate_reads_whole <command>: rc 0 when gaia_autonomy_bash_gate falls back to
# gating <command> whole, an outcome no wall-time bound can show. For a command
# of more than one statement, that fallback is the only path that hands
# _gaia_autonomy_statement_gate the raw command, so
# this redefines that function to record what it is handed: the case couples to
# both names on purpose.
gate_reads_whole() {
  local command="$1" handed
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.claude/hooks/lib/audit-loop-write-scan.sh"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.claude/hooks/lib/bash-write-target.sh"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.claude/hooks/lib/autonomy-statements.sh"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.claude/hooks/lib/autonomy-assignments.sh"
  GATE_HANDED=()
  _gaia_autonomy_statement_gate() { GATE_HANDED[${#GATE_HANDED[@]}]="$1"; }
  never_protected() { return 1; }
  gaia_autonomy_bash_gate "$command" never_protected true true
  for handed in "${GATE_HANDED[@]+"${GATE_HANDED[@]}"}"; do
    [ "$handed" != "$command" ] || return 0
  done
  return 1
}

@test "under autonomy, a statement that only reads or quotes a protected path passes beside a write elsewhere" {
  local command
  switch_on
  for command in \
    'grep -n x .claude/skills/s/SKILL.md; python3 -c "print(1)"' \
    'printf x > $D/record; ls .claude/skills/s/SKILL.md' \
    'echo "$(date)" > notes.txt; cat .claude/skills/s/SKILL.md' \
    $'cat > notes.json <<\'EOF\'\n{"evidence": "see .claude/skills/s/SKILL.md"}\nEOF' \
    'cat .claude/rules/r.md && printf x >> notes.txt || rm -f notes.txt' \
    $'S=/tmp/s; P=/tmp/p\ncp $S/batch/* $P/\ngrep -n x .claude/skills/s/SKILL.md | head' \
    'P=x Q=y; cp a b; grep x .claude/skills/s/SKILL.md' \
    'P=.claude/rules/r.md; cat $P' \
    'P=/tmp/p; cp a $P/; cat .claude/rules/r.md'; do
    echo "case: $command"
    bash_call "$command"
    silent
  done
}

# bats test_tags=protected
@test "under autonomy, a protected write stays denied beside a read, a heredoc or a substitution, and through a pipe or loop" {
  local command
  switch_on
  [ "${#DENIED_BESIDE_READ_COMMANDS[@]}" -gt 0 ]
  for command in "${DENIED_BESIDE_READ_COMMANDS[@]}"; do
    echo "case: $command"
    bash_call "$command"
    denied
  done
}

# forced_whole <command>: the command with a line the statement splitter always
# declines (a `$((...))`) appended, so the real hook reads it whole.
forced_whole() { printf '%s\n: $((0))' "$1"; }

# bats test_tags=protected
@test "every Bash deny case stays denied when the gate reads it whole" {
  local command forced
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.claude/hooks/lib/autonomy-statements.sh"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.claude/hooks/lib/autonomy-assignments.sh"
  switch_on
  [ "${#WRITE_SPELLING_COMMANDS[@]}" -gt 0 ]
  [ "${#DENIED_BESIDE_READ_COMMANDS[@]}" -gt 0 ]
  for command in "${WRITE_SPELLING_COMMANDS[@]}" "${DENIED_BESIDE_READ_COMMANDS[@]}"; do
    echo "case: $command"
    forced=$(forced_whole "$command")
    _gaia_autonomy_unbrace "$forced"
    gaia_autonomy_statements "$AUTONOMY_UNBRACED" && return 1
    bash_call "$forced"
    denied
  done
}

# bats test_tags=protected
@test "a protected write assembled from variables and glued to a redirect is denied whether the gate splits the command or reads it whole" {
  local command split
  switch_on
  split='D=.claude/; F=hooks/h.sh; printf x >"$D$F"'
  echo "case: split reading"
  bash_call "$split"
  denied
  for command in "$split" \
    'D=.claude/; F=hooks/h.sh; printf x >$D$F' \
    'D=.claude/; F=hooks/h.sh; cat <in.txt >"$D$F"'; do
    echo "case: whole reading of $command"
    bash_call "$(forced_whole "$command")"
    denied
  done
}

# bats test_tags=protected
@test "a protected path is refused however a plain assignment assembles it, even when the command never spells a guarded path whole" {
  local command tool
  switch_on
  for tool in Bash Monitor; do
    for command in \
      'D=.claude; rm $D/hooks/h.sh' \
      'CLAUDE_DIR=.claude; rm $CLAUDE_DIR/hooks/h.sh' \
      'D=.claude; printf x > "$D/hooks/h.sh"' \
      'D=.claude; rm ${D}/rules/r.md' \
      'F=CLAUDE; rm $F.md' \
      'D=.gaia/scr; F=ipts/main-root-lib.sh; rm $D$F'; do
      echo "case: $tool $command"
      call "$tool" "$(jq -nc --arg command "$command" '{command: $command}')"
      denied
    done
  done
  for command in 'D=/tmp/d; rm $D/x' 'D=out; printf x > $D/x' 'ls -la /tmp'; do
    echo "case: allowed $command"
    bash_call "$command"
    silent
  done
}

# padded_past_cap <cap>: a command that binds P to a protected path, pads past
# <cap> so the gate reads it whole, then removes $P.
padded_past_cap() {
  local command='P=.claude/hooks/h.sh;' index name
  case "$1" in
    bound-values) for ((index = 0; index < 60; index++)); do command="${command}a$index=1;"; done ;;
    combinations)
      for name in a b c d e f g; do command="${command}${name}=1;${name}=2;"; done
      command="${command}cat \$a\$b\$c\$d\$e\$f\$g;"
      ;;
    characters)
      command="${command}a=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa;cat"
      for ((index = 0; index < 400; index++)); do command="$command \$a"; done
      command="$command;"
      ;;
    work-budget)
      command="${command}u=1;u=2;cat "
      for ((index = 0; index < 1100; index++)); do command="${command}\$u"; done
      command="$command;"
      ;;
    work-budget-empty)
      # Two names bound empty eight times each: 64 combinations, at the
      # combinations cap but not past it, and no expanded text grows, so only
      # the work cap stops every combination being expanded over every reference.
      for ((index = 0; index < 8; index++)); do command="${command}u=;v=;"; done
      command="${command}cat "
      for ((index = 0; index < 950; index++)); do command="${command}\$u\$v"; done
      command="$command;"
      ;;
    expanded-command)
      command="${command}a=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa;"
      for ((index = 0; index < 40; index++)); do command="${command}cat \$a \$a;"; done
      ;;
  esac
  printf '%s rm $P' "$command"
}

# The long-command tests below bound the gate's work, with
# .gaia/tests/helpers/autonomy-gate-work.sh, whose header says why.
# shellcheck source=/dev/null
. "$BATS_TEST_DIRNAME/../helpers/autonomy-gate-work.sh"

# bats test_tags=protected
@test "a protected path bound before padding past each expansion cap still reaches the writer when the gate reads the command whole" {
  local cap command
  switch_on
  for cap in bound-values combinations characters work-budget work-budget-empty expanded-command; do
    echo "case: $cap"
    command=$(padded_past_cap "$cap")
    [ "${#command}" -le 4096 ]
    bash_call "$command"
    denied
    gate_work_within "$command" "$(cap_work_ceiling "$cap")"
    gate_reads_whole "$command"
  done
}

@test "a protected path bound before padding past a cap passes when nothing in the command writes" {
  local command='P=.claude/rules/r.md;' index
  switch_on
  for ((index = 0; index < 60; index++)); do command="${command}a$index=1;"; done
  command="$command cat \$P"
  bash_call "$command"
  silent
  gate_reads_whole "$command"
}

@test "a command of several hundred plain assignments before a protected rm is still denied, with its work held to a ceiling" {
  local command='' index
  switch_on
  for ((index = 0; index < 580; index++)); do command="${command}a$index=1;"; done
  command="$command rm .claude/hooks/h.sh"
  [ "${#command}" -le 4096 ]
  bash_call "$command"
  denied
  gate_work_within "$command" 308000
  gate_reads_whole "$command"
}

@test "a command whose statements each stay under the expansion cap but sum past it is still denied, with its work held to a ceiling" {
  local command='' name index
  switch_on
  for name in a b c d e f; do command="${command}${name}=1;${name}=2;"; done
  for ((index = 0; index < 200; index++)); do command="${command}cat \$a\$b\$c\$d\$e\$f;"; done
  command="$command rm .claude/hooks/h.sh"
  [ "${#command}" -le 4096 ]
  bash_call "$command"
  denied
  gate_work_within "$command" 390000
  gate_reads_whole "$command"
  # Three statements sum past the expansion cap while their expanded text stays
  # under the character cap, so only the summed cap can make this one fall back.
  command=''
  for name in a b c d e f; do command="${command}${name}=1;${name}=2;"; done
  for ((index = 0; index < 3; index++)); do command="${command}cat \$a\$b\$c\$d\$e\$f;"; done
  echo "case: summed expansion cap alone"
  gate_reads_whole "$command"
}

@test "one long value named many times before a protected rm is still denied, with its work held to a ceiling" {
  local command='a=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa;cat' index
  switch_on
  for ((index = 0; index < 400; index++)); do command="$command \$a"; done
  command="$command; rm .claude/hooks/h.sh"
  [ "${#command}" -le 4096 ]
  bash_call "$command"
  denied
  gate_work_within "$command" 107000
  gate_reads_whole "$command"
}

@test "one name bound many times and named many times before a protected rm is still denied, with its work held to a ceiling" {
  local command='' index
  switch_on
  for ((index = 0; index < 47; index++)); do command="${command}a=$index;"; done
  command="${command}cat"
  for ((index = 0; index < 1200; index++)); do command="$command \$a"; done
  command="$command; rm .claude/hooks/h.sh"
  [ "${#command}" -le 4096 ]
  bash_call "$command"
  denied
  gate_work_within "$command" 374000
  gate_reads_whole "$command"
}

@test "an empty value bound many times and named many times before a protected rm is still denied, with its work held to a ceiling" {
  local command='' index
  switch_on
  for ((index = 0; index < 47; index++)); do command="${command}a=;"; done
  command="${command}cat "
  for ((index = 0; index < 1950; index++)); do command="${command}\$a"; done
  command="$command; rm .claude/hooks/h.sh"
  [ "${#command}" -le 4096 ]
  bash_call "$command"
  denied
  gate_work_within "$command" 291000
  gate_reads_whole "$command"
}

@test "under autonomy, a heredoc written to a file after an && chain may cite a protected path in its body" {
  switch_on
  bash_call $'mkdir -p out && rm -f out/CG.json && cat > out/CG.json <<\'EOF\'\nevidence: .claude/rules/x.md line 50\nEOF'
  silent
}

# A heredoc makes the splitter decline and the scan unsound, so these are read
# word by word, and the hook runs from a directory holding CLAUDE.md, where a
# `*` quoted or in a heredoc body would expand to it.
@test "under autonomy, a bare * in a command read whole stays a word and never expands to the hook's directory" {
  switch_on
  mkdir -p "$WORKTREE/apps/web/app"
  touch "$WORKTREE/CLAUDE.md"
  cd "$WORKTREE"
  bash_call "cd $WORKTREE/apps/web/app && mkdir users"$'\ncat > users/index.ts <<\'EOF\'\nexport * from \'./parsers\';\nEOF\necho "export * from \'./types\';" >> users/index.ts'
  silent
  for command in $'python3 - <<EOF > out/r.txt\nx = 2 * 3\nprint(x)\nEOF' \
    $'gh pr create --title t --body-file - <<\'EOF\'\n* first point\n* second point\nEOF'; do
    echo "case: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')" "$WORKTREE"
    silent
  done
}

# bats test_tags=protected
@test "under autonomy, a command read whole beside a bare * still denies a write into the protected set" {
  switch_on
  mkdir -p "$WORKTREE/apps/web/app"
  touch "$WORKTREE/CLAUDE.md"
  cd "$WORKTREE"
  bash_call "cd $WORKTREE/apps/web/app && mkdir users"$'\ncat > users/index.ts <<\'EOF\'\nexport * from \'./parsers\';\nEOF\necho "export * from \'./types\';" >> users/index.ts\nrm '"$WORKTREE/.claude/rules/r.md"
  denied
  [[ "$(reason)" == *'.claude/rules'* ]]
}

# bats test_tags=protected
@test "under autonomy, a command read whole that removes a protected file through a glob spelling still denies" {
  switch_on
  mkdir -p "$WORKTREE/.claude/rules" "$WORKTREE/apps"
  touch "$WORKTREE/.claude/rules/r.md"
  cd "$WORKTREE"
  local spelling
  for spelling in '.claude/ru*/r.md' '.claude/rule?/r.md' '.claude/rule[s]/r.md'; do
    echo "case: $spelling"
    bash_call "cd $WORKTREE && cat > apps/out.txt <<'EOF'"$'\nexport * from x;\nEOF\nrm '"$spelling"
    denied
  done
}

@test "a short statement naming a twice-bound name many times is still read per statement, so a harness read beside it stays allowed" {
  local command='u=1;u=2;cat' index
  switch_on
  for ((index = 0; index < 50; index++)); do command="$command \$u"; done
  command="$command; cat .claude/rules/r.md"
  [ "${#command}" -le 4096 ]
  bash_call "$command"
  silent
  echo "case: the budget leaves this one split, not read whole"
  run gate_reads_whole "$command"
  [ "$status" -eq 1 ]
}

@test "the statement splitter declines a text one character over 4096, so the gate reads it whole inside the hook timeout" {
  . "$REPO_ROOT/.claude/hooks/lib/autonomy-statements.sh"
  local filler
  # "echo " + filler + "; ls" is 4096 characters at 4087 filler characters.
  filler=$(printf 'a%.0s' {1..4087})
  gaia_autonomy_statements "echo $filler; ls"
  [ "${#AUTONOMY_STATEMENTS[@]}" -eq 2 ]
  echo "case: one character over the bound"
  run gaia_autonomy_statements "echo ${filler}a; ls"
  [ "$status" -eq 1 ]
}

@test "the statement splitter declines a text naming the last argument as \$_ or \${_}, even inside a backtick substitution" {
  . "$REPO_ROOT/.claude/hooks/lib/autonomy-statements.sh"
  local text
  for text in 'ls x; rm $_' 'ls x; rm ${_}' 'ls x; rm `echo ${_}`' 'ls x; rm `echo $_`'; do
    echo "case: $text"
    run gaia_autonomy_statements "$text"
    [ "$status" -eq 1 ]
  done
}

# bats test_tags=protected
@test "a command the gate cannot verify is denied with an Edit or Write retry and no park, while a protected write in a heredoc keeps the park denial" {
  local unverified protected
  switch_on
  # The heredoc line R="$R" binds R to itself, so its expansion passes the character cap.
  unverified=$'R=.claude/worktrees/x/apps/web/app\npython3 - <<EOF\nR="$R"\nopen(R+"/a.ts","w").write("(v) => v")\nEOF'
  bash_call "$unverified"
  denied
  [[ "$(reason)" == *"could not verify this command"*"Edit or Write"* ]]
  grep -qiE 'park|governs the harness|autonomy-protected-paths' <<<"$(reason)" && return 1

  echo "case: past the bound-value cap with no protected path"
  unverified=''
  local index
  for ((index = 0; index < 60; index++)); do unverified="${unverified}a$index=1;"; done
  bash_call "$unverified rm .claude/worktrees/x/apps/web/app/a.ts"
  denied
  [[ "$(reason)" == *"could not verify this command"* ]]
  grep -qi 'park' <<<"$(reason)" && return 1

  echo "case: a heredoc that really writes a protected path"
  # A glued redirect: only the raw write-target reading sees it, and that reading
  # runs after the one that stops at the cap.
  protected=$'R=.claude/worktrees/x\nbash <<EOF\nR="$R"\necho y >.claude/hooks/h.sh\nEOF'
  bash_call "$protected"
  denied
  [[ "$(reason)" == *".claude/hooks/h.sh governs the harness"*"autonomy-park.sh --reason question"* ]]
}

# scan_deadline_value <hook>: the hook's AUTONOMY_GATE_SCAN_DEADLINE_SECONDS.
scan_deadline_value() { sed -n 's/^AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=\([0-9][0-9]*\)$/\1/p' "$1"; }

@test "the gate's registration blocks on a hook failure and times out after the gate's own scan deadline" {
  local deadline registration
  deadline=$(scan_deadline_value "$REPO_ROOT/.claude/hooks/autonomy-gate.sh")
  [ -n "$deadline" ]
  registration=$(jq -c '[.hooks.PreToolUse[].hooks[] | select(.command | endswith("/.claude/hooks/autonomy-gate.sh\""))]' "$REPO_ROOT/.claude/settings.json")
  [ "$(jq length <<<"$registration")" -eq 1 ]
  [ "$(jq -r '.[0].onFailure' <<<"$registration")" = block ]
  [ "$(jq -r '.[0].timeout' <<<"$registration")" -gt "$deadline" ]
}

# bats test_tags=protected
@test "a Bash scan that outruns the gate's deadline is denied with the Edit or Write retry, not let through" {
  local slow="$BATS_TEST_TMPDIR/slow"
  mkdir -p "$slow/.claude" "$slow/.gaia"
  cp -R "$REPO_ROOT/.claude/hooks" "$slow/.claude/hooks"
  cp -R "$REPO_ROOT/.gaia/scripts" "$slow/.gaia/scripts"
  cp "$REPO_ROOT/.gaia/autonomy-protected-paths.json" "$slow/.gaia/"
  sed -i.bak 's/^AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=.*/AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=0/' "$slow/.claude/hooks/autonomy-gate.sh"
  [ "$(scan_deadline_value "$slow/.claude/hooks/autonomy-gate.sh")" = 0 ]
  # A deadline of 0 alone races the kill against a scan that finishes in
  # milliseconds; the slept scan cannot finish before the watchdog fires.
  sed -i.bak 's/^  (gaia_autonomy_cleared /  (sleep 2; gaia_autonomy_cleared /' "$slow/.claude/hooks/autonomy-gate.sh"
  grep -qF '(sleep 2; gaia_autonomy_cleared ' "$slow/.claude/hooks/autonomy-gate.sh"
  switch_on
  echo "case: the real hook lets a read of a protected path through"
  bash_call 'cat .claude/hooks/x.sh'
  silent
  echo "case: past the deadline the same read is refused"
  call Bash '{"command":"cat .claude/hooks/x.sh"}' "$MAIN" "$slow/.claude/hooks/autonomy-gate.sh"
  denied
  [[ "$(reason)" == *"could not verify this command"*"Edit or Write"* ]]
}

# bats test_tags=protected
@test "a Bash scan that fails inside the deadline is denied, not let through as an allow" {
  local crashing="$BATS_TEST_TMPDIR/crashing"
  mkdir -p "$crashing/.claude" "$crashing/.gaia"
  cp -R "$REPO_ROOT/.claude/hooks" "$crashing/.claude/hooks"
  cp -R "$REPO_ROOT/.gaia/scripts" "$crashing/.gaia/scripts"
  cp "$REPO_ROOT/.gaia/autonomy-protected-paths.json" "$crashing/.gaia/"
  # The scan child exits 1 at once: no kill, far inside the real deadline, and
  # no output, which would read as an allow if the failure were not denied.
  sed -i.bak 's/^  (gaia_autonomy_cleared /  (exit 1; gaia_autonomy_cleared /' "$crashing/.claude/hooks/autonomy-gate.sh"
  grep -qF '(exit 1; gaia_autonomy_cleared ' "$crashing/.claude/hooks/autonomy-gate.sh"
  [ "$(scan_deadline_value "$crashing/.claude/hooks/autonomy-gate.sh")" -gt 0 ]
  switch_on
  call Bash '{"command":"cat .claude/hooks/x.sh"}' "$MAIN" "$crashing/.claude/hooks/autonomy-gate.sh"
  denied
  [[ "$(reason)" == *"could not verify this command"*"Edit or Write"* ]]
}

@test "a refusal on the default branch or a detached HEAD names a park command that parks there" {
  # An inherited GAIA_AUDIT_CHILD=1 would refuse every park in this test.
  unset GAIA_AUDIT_CHILD
  switch_on
  git -C "$MAIN" checkout -q main
  bash_call 'printf x > .claude/hooks/h.sh'
  denied
  [[ "$(reason)" == *"autonomy-park.sh --reason question"*"If it reports that a park is already pending, leave this step undone"*"say in your final message what needs a human"* ]]
  echo "case: the park command the refusal names parks the default branch in its run folder"
  run bash "$REPO_ROOT/.gaia/scripts/autonomy-park.sh" --reason question --detail x --root "$MAIN"
  [ "$status" -eq 0 ]
  [[ "$output" == "Parked question on main."* ]]
  jq -e '.reason == "question" and .branch == "main"' "$MAIN/.gaia/local/runs/main/$(jq -r .marker_file "$REPO_ROOT/.gaia/autonomy-park-reasons.json")"
  echo "case: a second park on the default branch is refused while the first's marker stands, and leaves the first's state alone"
  run bash "$REPO_ROOT/.gaia/scripts/autonomy-park.sh" --reason question --detail second --root "$MAIN"
  [ "$status" -eq 2 ]
  [[ "$output" == *"a park is already pending on the default branch"* ]]
  grep -qF -- 'Detail: x' "$MAIN/.gaia/local/runs/main/STATE.md"
  grep -qF -- 'second' "$MAIN/.gaia/local/runs/main/STATE.md" && return 1
  rm -f "$MAIN/.gaia/local/runs/main/$(jq -r .marker_file "$REPO_ROOT/.gaia/autonomy-park-reasons.json")"
  echo "case: on a detached HEAD the same park command saves the state and the marker in the session's run folder"
  git -C "$MAIN" checkout -q --detach
  bash_call 'printf x > .claude/hooks/h.sh'
  denied
  [[ "$(reason)" == *"autonomy-park.sh --reason question"*"--root "*"If it reports that a park is already pending, leave this step undone"* ]]
  CLAUDE_CODE_SESSION_ID=gate-session run bash "$REPO_ROOT/.gaia/scripts/autonomy-park.sh" --reason question --detail x --root "$MAIN"
  [ "$status" -eq 0 ]
  [[ "$output" == "Parked question on a detached HEAD at "* ]]
  local folder="$MAIN/.gaia/local/runs/session-gate-session"
  jq -e '.reason == "question" and .branch == null' "$folder/$(jq -r .marker_file "$REPO_ROOT/.gaia/autonomy-park-reasons.json")"
  grep -qF -- 'Detail: x' "$folder/STATE.md"
  grep -qx -- '## Parked' "$folder/STATE.md"
  echo "case: an interactive pick takes up the park the script wrote"
  # With the switch off and no session entrypoint the picker is interactive.
  rm -f "$SWITCH"
  CLAUDE_CODE_ENTRYPOINT='' CLAUDE_CODE_SESSION_ID=gate-session run --separate-stderr bash "$REPO_ROOT/.gaia/scripts/gaia-next.sh" pick --root "$MAIN"
  [ "$status" -eq 0 ]
  local physical
  physical="$(cd "$folder" && pwd -P)"
  jq -e --arg state "$physical/STATE.md" --arg marker "$physical/$(jq -r .marker_file "$REPO_ROOT/.gaia/autonomy-park-reasons.json")" \
    '.job == "parked" and .branch == null and .state_file == $state and .marker == $marker' <<<"$output"
}

@test "Claude's Edit, Write and Bash writes to the decision log are denied by the protected-folder guard" {
  local guard="$REPO_ROOT/.claude/hooks/block-audit-loop-write.sh"
  for tool in Edit Write; do
    call "$tool" "{\"file_path\":\"$LOG\"}" "$MAIN" "$guard"
    denied
    call "$tool" "{\"file_path\":\"$WORKTREE/.gaia/local/protected/autonomy-log.jsonl\"}" "$WORKTREE" "$guard"
    denied
  done
  call Bash "{\"command\":\"printf x >> $LOG\"}" "$MAIN" "$guard"
  denied
}

# bats test_tags=protected,whole-tree
@test "the protected set matches the self-governing paths and none of the ordinary paths beside them" {
  local globs path
  globs=$(autonomy_protected_globs "$REPO_ROOT")
  [ -n "$globs" ]
  for path in .claude/settings.json apps/web/.claude/settings.json .claude/settings.local.json \
    apps/web/.claude/settings.overlay.json .claude/hooks/x.sh .claude/hooks/lib/y.sh \
    .claude/rules/r.md apps/web/.claude/rules/r.md .claude/agents/a.md .claude/skills/s/SKILL.md \
    .claude/commands/c.md apps/web/.claude/agents/a.md apps/web/.claude/skills/s/SKILL.md \
    apps/web/.claude/commands/c.md .gaia/local/protected/autonomy.json CLAUDE.md apps/web/CLAUDE.md \
    .gaia/autonomy-protected-paths.json .gaia/autonomy-human-only-headers.json .gaia/scripts/autonomy-lib.sh \
    .gaia/scripts/autonomy-park.sh .gaia/scripts/main-root-lib.sh .gaia/scripts/audit-loop-state-lib.sh \
    .gaia/audit/prompts/distiller.md .gaia/scripts/audit-code-review-child.sh \
    .gaia/scripts/audit-code-review-guard.sh .gaia/scripts/token-pricing-lib.sh .gaia/scripts/machine-local-ref-lib.sh .gaia/scripts/usage.sh \
    CLAUDE.local.md apps/web/CLAUDE.local.md apps/web/.claude/settings.local.json \
    .claude/loop.md .gaia/scripts/gaia-next.sh .gaia/scripts/branch-worktree-lib.sh .gaia/scripts/gaia-next-handoff-lib.sh; do
    autonomy_protected_match "$path" "$globs" || { echo "unmatched: $path"; return 1; }
  done
  for path in src/CLAUDE.md .claude/settings.jsonx .claude/doctrine/x.md .gaia/local/runs/x apps/web/src/a.ts README.md .gaia/scripts/other.sh; do
    ! autonomy_protected_match "$path" "$globs" || { echo "matched: $path"; return 1; }
  done
}

# conflicted_lane [<path>]: a copy of the hook's tree in which a lane worktree
# merges a branch that rewrote line 2 of <path> (default
# .gaia/scripts/autonomy-lib.sh) as the lane did, so the file holds conflict
# markers. Sets TREE, LANE and HOOK (the lane's own copy).
conflicted_lane() {
  local conflicted="${1:-.gaia/scripts/autonomy-lib.sh}"
  local other="$BATS_TEST_TMPDIR/other"
  TREE="$BATS_TEST_TMPDIR/conflicted"
  LANE="$TREE/.claude/worktrees/lane"
  mkdir -p "$TREE/.claude/hooks" "$TREE/.gaia"
  cp "$REPO_ROOT/.claude/hooks/autonomy-gate.sh" "$TREE/.claude/hooks/"
  cp -R "$REPO_ROOT/.claude/hooks/lib" "$TREE/.claude/hooks/lib"
  cp -R "$REPO_ROOT/.gaia/scripts" "$TREE/.gaia/scripts"
  git -C "$TREE" init -q -b main
  git -C "$TREE" config user.email t@example.com
  git -C "$TREE" config user.name t
  printf '.claude/worktrees/\n' >"$TREE/.gitignore"
  git -C "$TREE" add -A
  git -C "$TREE" commit -q -m base
  git -C "$TREE" worktree add -q "$LANE" -b lane
  git -C "$TREE" worktree add -q "$other" -b other main
  sed -i.bak '2s/.*/# lane header/' "$LANE/$conflicted"
  sed -i.bak '2s/.*/# other header/' "$other/$conflicted"
  rm -f "$LANE/$conflicted.bak" "$other/$conflicted.bak"
  git -C "$LANE" commit -q -am lane
  git -C "$other" commit -q -am other
  git -C "$LANE" merge -q other >/dev/null 2>&1 || true
  [ -f "$(git -C "$LANE" rev-parse --git-path MERGE_HEAD)" ]
  git -C "$LANE" ls-files -u -z | grep -qz .
  HOOK="$LANE/.claude/hooks/autonomy-gate.sh"
}

# library_conflicted_lane <path>: conflicted_lane for another library the hook
# sources, with the autonomy switch live so the gate does not stand down.
library_conflicted_lane() {
  conflicted_lane "$1"
  mkdir -p "$TREE/.gaia/local/protected"
  jq -n '{enabled: true, expires_at: (now + 3600 | todate), may_merge: false}' >"$TREE/.gaia/local/protected/autonomy.json"
}

# repair_allowed <library>: the abort and a checkout or restore of one
# conflicted library pass silently: the git -C <lane> form from any cwd, the
# plain form from inside the lane.
repair_allowed() {
  local library="$1" command
  for command in \
    "git -C $LANE merge --abort" \
    "git -C $LANE checkout --ours -- $library" \
    "git -C $LANE checkout --theirs -- $library" \
    "git -C $LANE restore --theirs -- $library" \
    "git -C $LANE restore -- $library"; do
    echo "case allowed (git -C): $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')" "$LANE" "$HOOK"
    silent
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')" "$BATS_TEST_TMPDIR" "$HOOK"
    silent
  done
  for command in "git merge --abort" "git checkout --theirs -- $library" "git restore -- $library"; do
    echo "case allowed (cwd-relative): $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')" "$LANE" "$HOOK"
    silent
  done
}

# library_blocked <file name>: the hook refused because that library cannot load.
library_blocked() {
  [ "$status" -eq 2 ] && [[ "$output" == *"BLOCKED: autonomy-gate.sh cannot load $1"* ]]
}

# not_repair_commands <library>: calls that look like a repair and are not one.
not_repair_commands() {
  printf '%s\n' \
    "git -C $LANE checkout --theirs -- .gaia/scripts/other.sh" \
    "git -C $LANE checkout --theirs -- $1 .claude/hooks/x.sh" \
    "git -C $LANE merge --abort; rm -rf $LANE/.claude/hooks" \
    "git -C $LANE merge --abort && printf x > $LANE/.claude/hooks/x.sh" \
    "git -C $LANE rebase --abort" \
    "git -C $LANE merge --continue" \
    "git -C $LANE reset --hard" \
    "ls $LANE/.claude"
}

@test "an unloadable autonomy library mid-merge allows only the narrow repair commands and names them" {
  local library='.gaia/scripts/autonomy-lib.sh' command tool
  conflicted_lane
  for command in \
    "git -C $LANE merge --abort" \
    "git -C $LANE checkout --ours -- $library" \
    "git -C $LANE checkout --theirs -- $library" \
    "git -C $LANE restore --theirs -- $library" \
    "git -C $LANE restore -- $library"; do
    echo "case allowed: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')" "$LANE" "$HOOK"
    silent
  done
  for command in \
    "git -C $LANE checkout --theirs -- .gaia/scripts/other.sh" \
    "git -C $LANE checkout --theirs -- $library .claude/hooks/x.sh" \
    "git -C $LANE merge --abort; rm -rf $LANE/.claude/hooks" \
    "git -C $LANE merge --abort && printf x > $LANE/.claude/hooks/x.sh" \
    "git -C $LANE merge --continue" \
    "git -C $LANE reset --hard" \
    "ls $LANE/.claude"; do
    echo "case denied: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')" "$LANE" "$HOOK"
    blocked
    [[ "$output" == *"git merge --abort"*"git checkout --ours|--theirs -- .gaia/scripts/autonomy-lib.sh"* ]]
  done
  for tool in Write Edit; do
    echo "case denied: $tool"
    call "$tool" "{\"file_path\":\"$LANE/README.md\"}" "$LANE" "$HOOK"
    blocked
    call "$tool" "{\"file_path\":\"$LANE/$library\"}" "$LANE" "$HOOK"
    blocked
  done
}

@test "an unloadable autonomy library with no merge in progress allows no repair and names none" {
  conflicted_lane
  git -C "$LANE" merge --abort
  printf '<<<<<<< x\n' | cat - "$LANE/.gaia/scripts/autonomy-lib.sh" >"$BATS_TEST_TMPDIR/broken"
  cp "$BATS_TEST_TMPDIR/broken" "$LANE/.gaia/scripts/autonomy-lib.sh"
  call Bash "$(jq -nc --arg command "git -C $LANE merge --abort" '{command: $command}')" "$LANE" "$HOOK"
  blocked
  [[ "$output" != *"A merge is in progress"* ]]
}

@test "a conflict hunk late in the autonomy library blocks the call instead of half-loading it" {
  conflicted_lane
  git -C "$LANE" merge --abort
  local library="$LANE/.gaia/scripts/autonomy-lib.sh"
  awk '/^autonomy_protected_match\(\) \{/ { print "<<<<<<< x" } { print }' "$library" >"$BATS_TEST_TMPDIR/late"
  cp "$BATS_TEST_TMPDIR/late" "$library"
  bash -c '. "$1" 2>/dev/null; type autonomy_active' _ "$library" >/dev/null 2>&1
  call Write "{\"file_path\":\"$LANE/.claude/settings.json\"}" "$LANE" "$HOOK"
  blocked
}

@test "a rebase conflict in the autonomy library allows only its abort and the side pick, and warns about the dropped side" {
  local library='.gaia/scripts/autonomy-lib.sh'
  conflicted_lane
  git -C "$LANE" merge --abort
  git -C "$LANE" rebase other >/dev/null 2>&1 || true
  [ -f "$(git -C "$LANE" rev-parse --git-path REBASE_HEAD)" ]
  call Bash "$(jq -nc --arg command "git -C $LANE rebase --abort" '{command: $command}')" "$LANE" "$HOOK"
  silent
  call Bash "$(jq -nc --arg command "git -C $LANE merge --abort" '{command: $command}')" "$LANE" "$HOOK"
  blocked
  [[ "$output" == *"A rebase is in progress"*"git rebase --abort"*"drops the other side's changes"* ]]
  call Bash "$(jq -nc --arg command "git -C $LANE checkout --ours -- $library" '{command: $command}')" "$LANE" "$HOOK"
  silent
}

@test "a merge conflict in a hooks/lib library allows only its repair, in both spellings, and refuses everything else" {
  local library='.claude/hooks/lib/hook-payload.sh' command tool
  library_conflicted_lane "$library"
  repair_allowed "$library"
  while IFS= read -r command; do
    echo "case denied: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')" "$LANE" "$HOOK"
    library_blocked hook-payload.sh
  done < <(
    not_repair_commands "$library"
    printf '%s\n' "git -C $LANE checkout --theirs -- .claude/hooks/lib/jq-availability.sh"
  )
  for tool in Write Edit; do
    echo "case denied: $tool"
    call "$tool" "{\"file_path\":\"$LANE/README.md\"}" "$LANE" "$HOOK"
    library_blocked hook-payload.sh
  done
}

@test "a rebase conflict in a hooks/lib library allows its abort and refuses a merge abort" {
  local library='.claude/hooks/lib/hook-payload.sh'
  library_conflicted_lane "$library"
  git -C "$LANE" merge --abort
  git -C "$LANE" rebase other >/dev/null 2>&1 || true
  [ -f "$(git -C "$LANE" rev-parse --git-path REBASE_HEAD)" ]
  call Bash "$(jq -nc --arg command "git -C $LANE rebase --abort" '{command: $command}')" "$LANE" "$HOOK"
  silent
  call Bash "$(jq -nc --arg command "git -C $LANE merge --abort" '{command: $command}')" "$LANE" "$HOOK"
  library_blocked hook-payload.sh
}

@test "a hooks/lib conflict with no operation in progress allows no repair" {
  library_conflicted_lane .claude/hooks/lib/hook-payload.sh
  git -C "$LANE" merge --abort
  printf '<<<<<<< x\n' | cat - "$LANE/.claude/hooks/lib/hook-payload.sh" >"$BATS_TEST_TMPDIR/broken"
  cp "$BATS_TEST_TMPDIR/broken" "$LANE/.claude/hooks/lib/hook-payload.sh"
  call Bash "$(jq -nc --arg command "git -C $LANE merge --abort" '{command: $command}')" "$LANE" "$HOOK"
  library_blocked hook-payload.sh
  [[ "$output" != *"is in progress"* ]]
}

@test "a refused call during a hooks/lib conflict names the repair commands" {
  library_conflicted_lane .claude/hooks/lib/hook-payload.sh
  call Bash "$(jq -nc --arg command "git -C $LANE checkout --theirs .claude/hooks/lib/hook-payload.sh" '{command: $command}')" "$LANE" "$HOOK"
  library_blocked hook-payload.sh
  [[ "$output" == *"A merge is in progress"*"git merge --abort"*"git checkout --ours|--theirs -- .claude/hooks/lib/hook-payload.sh"*"drops the other side's changes"* ]]
}

@test "a merge conflict in a .gaia/scripts library the gate loads allows its repair and refuses a protected write riding on it" {
  local library='.gaia/scripts/main-root-lib.sh' command
  library_conflicted_lane "$library"
  repair_allowed "$library"
  echo "case: a question reaches the unloadable library"
  ask "$(question 'Pick' 'Take (Recommended)' 'Leave')" "$LANE"
  library_blocked main-root-lib.sh
  for command in \
    "git -C $LANE merge --abort; rm -rf $LANE/.claude/hooks" \
    "git -C $LANE merge --abort && printf x > $LANE/.claude/hooks/x.sh"; do
    echo "case refused: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')" "$LANE" "$HOOK"
    library_blocked main-root-lib.sh
  done
  call Write "{\"file_path\":\"$LANE/.claude/settings.json\"}" "$LANE" "$HOOK"
  library_blocked main-root-lib.sh
}

# bats test_tags=whole-tree
@test "every library the gate loads is in the repair set, or has its own arm" {
  local hook="$REPO_ROOT/.claude/hooks/autonomy-gate.sh" listed sourced name path
  listed=$(awk "/^_gate_conflict_libraries='/{on=1; next} on && /^'/{exit} on{print}" "$hook")
  [ -n "$listed" ]
  sourced=$(sed -n -E 's/^[[:space:]]*load "\$_gate_(directory|scripts)\/([^"]+)" .*/\1 \2/p' "$hook")
  [ -n "$sourced" ]
  while read -r name path; do
    case "$name" in directory) path=".claude/hooks/$path" ;; *) path=".gaia/scripts/$path" ;; esac
    echo "sourced: $path"
    [ "$path" = .gaia/scripts/autonomy-lib.sh ] && continue
    printf '%s\n' "$listed" | grep -qxF -- "$path" || return 1
  done <<<"$sourced"
}
