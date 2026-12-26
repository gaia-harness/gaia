#!/usr/bin/env bats
#
# Suite for .claude/hooks/autonomy-gate.sh: under a live autonomy switch every
# AskUserQuestion is denied with the option to take or the park command, each
# taken option lands in the main checkout's decision log, and an edit tool's
# write into the protected set is denied; with the switch off the hook stays
# silent. Bash and Monitor are the sweep's (autonomy-sweep.bats).
#
# The hook runs from a copy inside a scratch tree, because it finds the switch
# from its own path (.gaia/tests/helpers/autonomy-gate-tree.sh).
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/autonomy-gate.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

# The jq programs and `bash -c` bodies are single-quoted so their `$` reaches
# the inner interpreter.
# shellcheck disable=SC2016

bats_require_minimum_version 1.5.0

setup_file() {
  # The cost cases time the hook, which sibling tests under --jobs would skew.
  export BATS_NO_PARALLELIZE_WITHIN_FILE=true
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/helpers/autonomy-gate-tree.sh"
  gate_tree_template
}

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/helpers/autonomy-gate-tree.sh"
  gate_tree
  rm -f "$TREE/.gaia/local/protected/autonomy.json"
  git -C "$TREE" checkout -q -b feat/gate
  MAIN="$TREE"
  HOOK="$GATE"
  WORKTREE="$MAIN/.claude/worktrees/wt"
  git -C "$MAIN" worktree add -q "$WORKTREE" -b wt
  ln -s "$MAIN/.gaia/local" "$WORKTREE/.gaia/local"
  SWITCH="$MAIN/.gaia/local/protected/autonomy.json"
  LOG="$MAIN/.gaia/local/protected/autonomy-log.jsonl"
}

# ask <questions-json> [cwd] [hook]: run the hook on an AskUserQuestion call.
ask() {
  local payload
  payload=$(jq -nc --argjson questions "$1" --arg cwd "${2:-$MAIN}" \
    '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "AskUserQuestion", tool_input: {questions: $questions}}')
  run bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "${3:-$HOOK}"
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

ORDINARY_TOOLS='Edit Write MultiEdit'

# bats test_tags=protected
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
  done
  [ ! -e "$LOG" ]
}

@test "with the switch off the gate takes a payload past the pipe buffer whole" {
  rm -f "$SWITCH"
  # An unread payload gives the writer an EPIPE, which the registration's
  # onFailure "block" would treat as a hook failure.
  run bash -c 'set -o pipefail; head -c 300000 /dev/zero | tr "\0" x | bash "$1"' _ "$HOOK"
  silent
}

@test "a switch file left present but off, or expired, ends the gate before any jq run or library load" {
  local spy state
  spy=$(jq_spy)
  # A library that cannot load is never reached: the live switch refuses here.
  printf '<<<<<<< HEAD\n' >"$MAIN/.gaia/scripts/autonomy-lib.sh"
  for state in '{}' '{"usage_line_five_hour": 80}' '{"enabled": false, "may_merge": false}' expired; do
    echo "case: $state"
    if [ "$state" = expired ]; then switch_expired; else printf '%s\n' "$state" >"$SWITCH"; fi
    rm -f "$BATS_TEST_TMPDIR/jq-runs"
    hook_event "$HOOK" PreToolUse Write "{\"file_path\":\"$MAIN/.claude/hooks/x.sh\"}" "$MAIN" "$spy:$PATH"
    silent || return 1
    hook_event "$HOOK" PreToolUse AskUserQuestion "{\"questions\":$(question Pick 'A (Recommended)' B)}" "$MAIN" "$spy:$PATH"
    silent || return 1
    [ ! -e "$BATS_TEST_TMPDIR/jq-runs" ] || return 1
  done
  switch_on
  call Write "{\"file_path\":\"$MAIN/notes.txt\"}"
  [ "$status" -eq 2 ]
}

@test "ordinary question: the denial names the label to take and one log entry lands in the main checkout" {
  switch_on
  ask "$(question Pick 'Keep it (Recommended)' Drop)"
  denied
  [[ "$(reason)" == *"Take 'Keep it (Recommended)' for 'Pick'"* ]]
  [ "$(wc -l <"$LOG" | tr -d ' ')" -eq 1 ]
  jq -e '(keys == ["branch","header","option","session_id","time"]) and .session_id == "s1" and .branch == "feat/gate"
    and .header == "Pick" and .option == "Keep it (Recommended)" and (.time | test("^[0-9-]{10}T[0-9:]{8}Z$"))' "$LOG"

  echo "case: from the linked worktree, its own copy of the hook logs to the main checkout's log"
  ask "$(question Other 'Yes (Recommended)' No)" "$WORKTREE" "$WORKTREE/.claude/hooks/autonomy-gate.sh"
  denied
  [ "$(wc -l <"$LOG" | tr -d ' ')" -eq 2 ]
  [ "$(tail -n 1 "$LOG" | jq -r '.branch + " " + .option')" = "wt Yes (Recommended)" ]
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
@test "with the switch file present and jq missing, a question and an edit are refused; with no switch file both pass" {
  local bin tool
  bin="$BATS_TEST_TMPDIR/nojq"
  mkdir -p "$bin"
  for tool in bash cat git dirname tr sed grep; do ln -s "$(command -v "$tool")" "$bin/$tool"; done
  switch_on
  for tool in AskUserQuestion Write; do
    echo "case: $tool with the switch file present"
    hook_event "$HOOK" PreToolUse "$tool" "{\"questions\":[],\"file_path\":\"$MAIN/notes.txt\"}" "$MAIN" "$bin"
    [ "$status" -eq 2 ]
    [[ "$output" == *"leave this step undone, say in your final message that jq must be installed or a human must remove the switch file, and stop"* ]] || return 1
    [[ "$output" == *"autonomy-park.sh"* ]] && return 1
  done
  rm -f "$SWITCH"
  for tool in AskUserQuestion Write; do
    echo "case: $tool with no switch file"
    hook_event "$HOOK" PreToolUse "$tool" "{\"questions\":[],\"file_path\":\"$MAIN/notes.txt\"}" "$MAIN" "$bin"
    silent
  done
}

# bats test_tags=protected
@test "under autonomy every edit tool's write into the protected set is denied, naming the park command and the path" {
  local tool
  switch_on
  for tool in $ORDINARY_TOOLS; do
    echo "case: $tool"
    call "$tool" "{\"file_path\":\"$MAIN/.claude/hooks/x.sh\"}"
    denied
    [[ "$(reason)" == *".claude/hooks/x.sh governs the harness"*"autonomy-park.sh --reason question"* ]]
  done
  echo "case: NotebookEdit"
  call NotebookEdit "{\"notebook_path\":\"$MAIN/apps/web/CLAUDE.md\"}"
  denied
  [[ "$(reason)" == *"apps/web/CLAUDE.md governs the harness"*"autonomy-park.sh --reason question"* ]]
}

# bats test_tags=protected
@test "under autonomy an edit is matched against the whole protected set, whatever its spelling: an audit data file and a symlink alias are denied" {
  switch_on
  echo "case: a .gaia/audit file outside prompts/, in the main checkout"
  call Edit "{\"file_path\":\"$MAIN/.gaia/audit/path-classes.json\"}"
  denied
  [[ "$(reason)" == *".gaia/audit/path-classes.json governs the harness"* ]]
  echo "case: a symlink outside the set that points into it"
  ln -s "$MAIN/.claude/rules/r.md" "$MAIN/notes-link.md"
  call Write "{\"file_path\":\"$MAIN/notes-link.md\"}"
  denied
  [[ "$(reason)" == *".claude/rules/r.md governs the harness"* ]]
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
    .gaia/scripts/prose-neighbours.mjs .gaia/scripts/prose-neighbours-grep.mjs \
    .gaia/scripts/cleanse/cross-file-blocks.mjs; do
    for tool in $ORDINARY_TOOLS; do
      echo "case: $tool $path"
      call "$tool" "{\"file_path\":\"$MAIN/$path\"}"
      denied
      [[ "$(reason)" == *"$path governs the harness"*"autonomy-park.sh --reason question"* ]]
    done
  done
}

# bats test_tags=protected
@test "a linked-worktree spelling of a protected path is denied, from either checkout" {
  switch_on
  call Edit "{\"file_path\":\"$WORKTREE/.claude/skills/s/SKILL.md\"}"
  denied
  [[ "$(reason)" == *".claude/skills/s/SKILL.md governs the harness"* ]]
  call Write "{\"file_path\":\"$WORKTREE/.claude/commands/c.md\"}" "$WORKTREE" "$WORKTREE/.claude/hooks/autonomy-gate.sh"
  denied
  echo "case: a linked worktree outside the main checkout"
  local outside="$BATS_TEST_TMPDIR/outside"
  git -C "$MAIN" worktree add -q "$outside" -b outside
  outside=$(cd "$outside" && pwd -P)
  ln -s "$MAIN/.gaia/local" "$outside/.gaia/local"
  call Edit "{\"file_path\":\"$outside/.claude/rules/r.md\"}" "$outside" "$outside/.claude/hooks/autonomy-gate.sh"
  denied
  [[ "$(reason)" == *" .claude/rules/r.md governs the harness"* ]]
  echo "case: that outside worktree's copy, from a session in the main checkout"
  call Write "{\"file_path\":\"$outside/.claude/agents/a.md\"}" "$MAIN"
  denied
  [[ "$(reason)" == *" .claude/agents/a.md governs the harness"* ]]
}

# bats test_tags=protected
@test "a worktree whose .gaia/local is a real directory still finds the main checkout's live switch" {
  rm "$WORKTREE/.gaia/local"
  mkdir -p "$WORKTREE/.gaia/local"
  switch_on
  [ ! -e "$WORKTREE/.gaia/local/protected/autonomy.json" ]
  call Write "{\"file_path\":\"$WORKTREE/.claude/rules/r.md\"}" "$WORKTREE" "$WORKTREE/.claude/hooks/autonomy-gate.sh"
  denied
  [[ "$(reason)" == *".claude/rules/r.md governs the harness"* ]]
  ask "$(question Pick 'A (Recommended)' B)" "$WORKTREE" "$WORKTREE/.claude/hooks/autonomy-gate.sh"
  denied
  [[ "$(reason)" == *"Take 'A (Recommended)' for 'Pick'"* ]]
}

# bats test_tags=protected
@test "a worktree whose .gaia/local is a real directory reads the main checkout's live switch, never an off copy of its own" {
  rm "$WORKTREE/.gaia/local"
  mkdir -p "$WORKTREE/.gaia/local/protected"
  printf '{"enabled": false}\n' >"$WORKTREE/.gaia/local/protected/autonomy.json"
  switch_on
  call Write "{\"file_path\":\"$WORKTREE/.claude/rules/r.md\"}" "$WORKTREE" "$WORKTREE/.claude/hooks/autonomy-gate.sh"
  denied
  [[ "$(reason)" == *".claude/rules/r.md governs the harness"* ]]
  echo "case: a library that will not load refuses on the live switch"
  printf '<<<<<<< HEAD\n' >"$WORKTREE/.gaia/scripts/autonomy-lib.sh"
  call Write "{\"file_path\":\"$WORKTREE/.claude/rules/r.md\"}" "$WORKTREE" "$WORKTREE/.claude/hooks/autonomy-gate.sh"
  [ "$status" -eq 2 ]
}

# bats test_tags=protected
@test "a worktree whose .gaia/local link dangles still finds the main checkout's live switch" {
  rm "$WORKTREE/.gaia/local"
  ln -s "$BATS_TEST_TMPDIR/moved-away/.gaia/local" "$WORKTREE/.gaia/local"
  switch_on
  call Write "{\"file_path\":\"$WORKTREE/.claude/rules/r.md\"}" "$WORKTREE" "$WORKTREE/.claude/hooks/autonomy-gate.sh"
  denied
  [[ "$(reason)" == *".claude/rules/r.md governs the harness"* ]]
  ask "$(question Pick 'A (Recommended)' B)" "$WORKTREE" "$WORKTREE/.claude/hooks/autonomy-gate.sh"
  denied
  [[ "$(reason)" == *"Take 'A (Recommended)' for 'Pick'"* ]]
}

# bats test_tags=protected
@test "under autonomy, reads and writes outside the protected set pass" {
  switch_on
  call Edit "{\"file_path\":\"$MAIN/src/CLAUDE.md\"}"
  silent
  call Write "{\"file_path\":\"$MAIN/.claude/doctrine-notes.md\"}"
  silent
  call Write "{\"file_path\":\"$BATS_TEST_TMPDIR/elsewhere/notes.txt\"}"
  silent
}

# bats test_tags=protected
@test "a library the gate cannot load refuses only once the switch file is present" {
  mv "$MAIN/.gaia/scripts/autonomy-lib.sh" "$MAIN/.gaia/scripts/autonomy-lib.sh.gone"
  call Write "{\"file_path\":\"$MAIN/.claude/hooks/x.sh\"}"
  silent
  switch_on
  call Write "{\"file_path\":\"$MAIN/notes.txt\"}"
  [ "$status" -eq 2 ]
  [[ "$output" == *"BLOCKED: autonomy-gate.sh cannot load autonomy-lib.sh"* ]]
}

# bats test_tags=protected
@test "a library the gate cannot load refuses only when jq reads the switch as live" {
  printf '<<<<<<< HEAD\n' >"$MAIN/.gaia/scripts/autonomy-lib.sh"
  # The escaped key passes the byte check, so the library load is reached.
  switch_escaped -60
  call Write "{\"file_path\":\"$MAIN/notes.txt\"}"
  silent
  switch_escaped 3600
  call Write "{\"file_path\":\"$MAIN/notes.txt\"}"
  [ "$status" -eq 2 ]
  [[ "$output" == *"cannot load autonomy-lib.sh"* ]]
}

# bats test_tags=protected
@test "a conflict hunk late in the autonomy library blocks the call instead of half-loading it" {
  local library="$MAIN/.gaia/scripts/autonomy-lib.sh"
  awk '/^autonomy_protected_match\(\) \{/ { print "<<<<<<< x" } { print }' "$library" >"$BATS_TEST_TMPDIR/late"
  cp "$BATS_TEST_TMPDIR/late" "$library"
  # The early functions still load, so only a check of every function the gate
  # calls sees the library is half-loaded.
  bash -c '. "$1" 2>/dev/null; type autonomy_active' _ "$library" >/dev/null 2>&1
  switch_on
  call Write "{\"file_path\":\"$MAIN/.claude/settings.json\"}"
  [ "$status" -eq 2 ]
  [[ "$output" == *"cannot load autonomy-lib.sh"* ]]
}

@test "in a checkout path with a space the park command the refusal names parks" {
  unset GAIA_AUDIT_CHILD
  local spaced="$BATS_TEST_TMPDIR/my tree"
  mv "$MAIN" "$spaced"
  TREE=$(cd -P "$spaced" && pwd -P)
  MAIN=$TREE
  HOOK="$MAIN/.claude/hooks/autonomy-gate.sh"
  switch_on
  call Write "{\"file_path\":\"$MAIN/.claude/hooks/h.sh\"}"
  denied
  park=$(reason | sed -n "s/^.*Park this run: \(.*\) (add --pr.*$/\1/p" | head -n 1)
  [ -n "$park" ]
  run bash -c "$park" </dev/null
  [ "$status" -eq 0 ]
  [[ "$output" == "Parked question on feat/gate."* ]]
}

# bats test_tags=protected
@test "a sub-agent's denied edit or question is denied as the main thread's is, and told to report instead of parking" {
  local agent
  local edit="{\"file_path\":\"$MAIN/.claude/hooks/h.sh\"}" question
  question=$(jq -nc --argjson questions "$(question Scope A B)" '{questions: $questions}')
  switch_on
  for agent in '{"agent_id": "a1b2c3", "agent_type": "general-purpose"}' '{"agent_id": "a1b2c3", "agent_type": "fork"}'; do
    echo "sub-agent case: $agent"
    HOOK_AGENT=$agent hook_event "$GATE" PreToolUse Write "$edit"
    denied || return 1
    [[ "$(reason)" == *".claude/hooks/h.sh governs the harness"* ]] || return 1
    reports || return 1
    HOOK_AGENT=$agent hook_event "$GATE" PreToolUse AskUserQuestion "$question"
    denied || return 1
    reports || return 1
  done
  # No usable id: the main thread, which is given the park command. A key inside
  # tool_input is not the payload's.
  for agent in null '{"agent_id": null}' '{"agent_id": ""}' '{"agent_id": 5}' '{"agent_id": {"x": "a1"}}' '{"agent_type": "general-purpose"}' \
    "{\"tool_input\": {\"file_path\": \"$MAIN/.claude/hooks/h.sh\", \"agent_id\": \"a1b2c3\"}}"; do
    echo "main thread case: $agent"
    HOOK_AGENT=$agent hook_event "$GATE" PreToolUse Write "$edit"
    denied || return 1
    [[ "$(reason)" == *"Park this run: "*"autonomy-park.sh --reason question"* ]] || return 1
  done
  echo "case: without the library that reads the caller, the denial stands with the park command"
  rm "$MAIN/.claude/hooks/lib/payload-agent.sh"
  HOOK_AGENT='{"agent_id": "a1b2c3"}' hook_event "$GATE" PreToolUse Write "$edit"
  denied
  [[ "$(reason)" == *"autonomy-park.sh --reason question"* ]]
  echo "case: the same with that library left in conflict, under the bash macOS ships too"
  printf '<<<<<<< HEAD\n' >"$MAIN/.claude/hooks/lib/payload-agent.sh"
  run feed "$(jq -nc --arg cwd "$MAIN" --argjson input "$edit" '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Write", tool_input: $input}')" "$GATE"
  denied
  [[ "$(reason)" == *"autonomy-park.sh --reason question"* ]]
}

@test "a refusal on the default branch or a detached HEAD names a park command that parks there" {
  # An inherited GAIA_AUDIT_CHILD=1 would refuse every park in this test.
  unset GAIA_AUDIT_CHILD
  switch_on
  git -C "$MAIN" checkout -q main
  call Write "{\"file_path\":\"$MAIN/.claude/hooks/h.sh\"}"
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
  call Write "{\"file_path\":\"$MAIN/.claude/hooks/h.sh\"}"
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

# bats test_tags=protected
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
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/scripts/autonomy-lib.sh"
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

# bats test_tags=protected
@test "the gate's registration covers the question and edit tools only, blocks on a hook failure and times out at 10 s" {
  local file
  for file in "$REPO_ROOT/.claude/settings.json" "$REPO_ROOT/apps/web/.claude/settings.json"; do
    echo "case: $file"
    jq -e '[.hooks.PreToolUse[] | select(any(.hooks[]; .command | test("autonomy-gate[.]sh")))]
      | length == 1 and .[0].matcher == "AskUserQuestion|Edit|Write|MultiEdit|NotebookEdit"
        and (.[0].hooks[0] | .onFailure == "block" and .timeout == 10)' "$file"
  done
}

@test "cost: with the switch off the gate costs no more than a bare bash start, give or take 10 ms" {
  local payload bare hook
  payload=$(jq -nc --arg cwd "$MAIN" '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: {file_path: ($cwd + "/.claude/hooks/x.sh")}}')
  bare=$(cpu_ms 20 feed "$payload" /dev/null)
  hook=$(cpu_ms 20 feed "$payload" "$HOOK")
  echo "bare $bare, hook $hook"
  [ "$((hook - bare))" -le 10 ]
}

@test "cost: a switch file left present but off, or expired, costs the gate what an absent one does" {
  local payload bare hook state
  payload=$(jq -nc --arg cwd "$MAIN" '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: {file_path: ($cwd + "/.claude/hooks/x.sh")}}')
  bare=$(cpu_ms 20 feed "$payload" /dev/null)
  for state in '{}' '{"usage_line_five_hour": 80}' expired; do
    echo "case: $state"
    if [ "$state" = expired ]; then switch_expired; else printf '%s\n' "$state" >"$SWITCH"; fi
    hook=$(cpu_ms 20 feed "$payload" "$HOOK")
    echo "bare $bare, hook $hook"
    [ "$((hook - bare))" -le 10 ] || return 1
  done
}

@test "cost: with the switch on an edit of a protected file is judged within 200 ms" {
  local payload measure
  switch_on
  payload=$(jq -nc --arg cwd "$MAIN" '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: {file_path: ($cwd + "/.claude/hooks/x.sh")}}')
  for measure in cpu_ms wall_ms; do
    within_ms 200 "$measure" feed "$payload" "$HOOK" || return 1
  done
}
