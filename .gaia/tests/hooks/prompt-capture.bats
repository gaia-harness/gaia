#!/usr/bin/env bats

# .claude/hooks/prompt-capture.sh and .githooks/post-commit: the record of what
# the user typed and picked, kept per session and linked to the branch's run
# folder. Payload shapes match Claude Code's UserPromptSubmit and
# PostToolUse(AskUserQuestion) events.
#
# Run under bash 5:
#   .gaia/scripts/bats5.sh .gaia/tests/hooks/prompt-capture.bats

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  . "$REPO_ROOT/.gaia/tests/helpers/path.sh"
  TEMPORARY_DIRECTORY="$(cd "$BATS_TEST_TMPDIR" && pwd -P)"
  unset CLAUDE_CODE_SESSION_ID GAIA_AUDIT_CHILD
  REPO="$TEMPORARY_DIRECTORY/repo"
  make_repo
  HOOK="$REPO/.claude/hooks/prompt-capture.sh"
}

make_repo() {
  mkdir -p "$REPO/.claude/hooks" "$REPO/.gaia/scripts" "$REPO/.githooks"
  cp "$REPO_ROOT/.claude/hooks/prompt-capture.sh" "$REPO/.claude/hooks/"
  cp "$REPO_ROOT/.githooks/post-commit" "$REPO/.githooks/"
  local script_name
  for script_name in main-root-lib.sh branch-name-lib.sh usage-lib.sh; do
    cp "$REPO_ROOT/.gaia/scripts/$script_name" "$REPO/.gaia/scripts/"
  done
  git -C "$REPO" init -q -b main
  git -C "$REPO" config user.email t@example.com
  git -C "$REPO" config user.name T
  git -C "$REPO" config commit.gpgsign false
  git -C "$REPO" add -A
  git -C "$REPO" commit -q -m init
  git -C "$REPO" config core.hooksPath .githooks
}

prompt_payload() { # <session id> <cwd> <prompt>
  jq -nc --arg session_id "$1" --arg cwd "$2" --arg prompt "$3" \
    '{session_id: $session_id, cwd: $cwd, hook_event_name: "UserPromptSubmit", prompt: $prompt}'
}

answer_payload() { # <session id> <cwd>
  jq -nc --arg session_id "$1" --arg cwd "$2" '
    {questions: [
      {question: "Color?", header: "Color", options: [{label: "Red"}], multiSelect: false},
      {question: "Sizes?", header: "Sizes", options: [{label: "Small"}], multiSelect: true},
      {question: "Skipped?", header: "Skip", options: [{label: "No"}], multiSelect: false}
    ]} as $asked
    | {answers: {"Color?": "Red", "Sizes?": "Small, Large"},
       annotations: {"Color?": {notes: "make it a \"deep\" red"}}} as $given
    | {session_id: $session_id, cwd: $cwd, hook_event_name: "PostToolUse", tool_name: "AskUserQuestion",
       tool_input: ($asked + $given), tool_response: ($asked + $given)}'
}

run_hook() { # <payload>
  run bash "$HOOK" <<<"$1"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
}

capture_file() { printf '%s/.gaia/local/captures/%s.jsonl' "$REPO" "$1"; }
captures_list() { printf '%s/.gaia/local/runs/%s/captures.list' "$REPO" "$1"; }

@test "a prompt is appended verbatim with its session, cwd and a timestamp" {
  local text=$'line one\nsay "hi" and keep $HOME `x` \\ as typed\n  indented'
  run_hook "$(prompt_payload s-1 "$REPO" "$text")"
  run_hook "$(prompt_payload s-1 "$REPO" second)"
  [ "$(wc -l <"$(capture_file s-1)")" -eq 2 ]
  [ "$(jq -r 'select(.text != "second") | .text' "$(capture_file s-1)")" = "$text" ]
  [ "$(jq -sr '.[0] | [.kind, .session_id, .cwd] | join(" ")' "$(capture_file s-1)")" = "prompt s-1 $REPO" ]
  jq -se '.[0].ts | test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z$")' "$(capture_file s-1)"
}

@test "a message from another session records as a message, not a prompt" {
  local text=$'<cross-session-message from="uds:/x.sock" from-name="peer">\nrule: use tabs\n</cross-session-message>'
  run_hook "$(prompt_payload s-1 "$REPO" "$text")"
  [ "$(jq -r .kind "$(capture_file s-1)")" = message ]
  [ "$(jq -r .text "$(capture_file s-1)")" = "$text" ]
}

@test "a task notification the harness wrote records nothing and links nothing" {
  run_hook "$(prompt_payload s-1 "$REPO" $'<task-notification>\n<task-id>b1</task-id>\n</task-notification>')"
  [ ! -e "$REPO/.gaia/local" ]
}

@test "a prompt that only mentions the wrappers is still the user's" {
  run_hook "$(prompt_payload s-1 "$REPO" 'why does <task-notification> fire a hook?')"
  [ "$(jq -r .kind "$(capture_file s-1)")" = prompt ]
}

@test "each answered question records its answer, with notes when typed" {
  run_hook "$(answer_payload s-1 "$REPO")"
  [ "$(wc -l <"$(capture_file s-1)")" -eq 2 ]
  jq -se 'map([.kind, .question, .answer, (.notes // "none")]) ==
    [["answer", "Color?", "Red", "make it a \"deep\" red"], ["answer", "Sizes?", "Small, Large", "none"]]' \
    "$(capture_file s-1)"
  jq -se 'all(.[]; (has("notes") and .notes == "") | not)' "$(capture_file s-1)"
  [ "$(cat "$(captures_list session-s-1)")" = s-1 ]
}

@test "another tool's PostToolUse and a sub-agent's payload record nothing" {
  run_hook "$(answer_payload s-1 "$REPO" | jq -c '.tool_name = "Bash"')"
  run_hook "$(prompt_payload s-1 "$REPO" hi | jq -c '.agent_id = "a1"')"
  [ ! -e "$REPO/.gaia/local" ]
}

@test "an audit child's prompt records nothing, from the hook, --link and a commit" {
  GAIA_AUDIT_CHILD=1 run_hook "$(prompt_payload s-1 "$REPO" hi)"
  GAIA_AUDIT_CHILD=1 bash "$HOOK" --link s-1 "$REPO"
  git -C "$REPO" switch -q -c feat/one
  GAIA_AUDIT_CHILD=1 CLAUDE_CODE_SESSION_ID=s-1 git -C "$REPO" commit -q --allow-empty -m work
  [ ! -e "$REPO/.gaia/local" ]
}

@test "on the default branch and a detached HEAD the session folder holds the link" {
  run_hook "$(prompt_payload s-1 "$REPO" hi)"
  [ "$(cat "$(captures_list session-s-1)")" = s-1 ]
  git -C "$REPO" switch -q --detach
  run_hook "$(prompt_payload s-2 "$REPO" hi)"
  [ "$(cat "$(captures_list session-s-2)")" = s-2 ]
}

@test "on a branch the branch's run folder lists each session once" {
  git -C "$REPO" switch -q -c feat/one
  run_hook "$(prompt_payload s-1 "$REPO" first)"
  run_hook "$(prompt_payload s-1 "$REPO" again)"
  run_hook "$(prompt_payload s-2 "$REPO" later)"
  [ "$(cat "$(captures_list feat/one)")" = $'s-1\ns-2' ]
  [ ! -e "$(captures_list session-s-1)" ]
}

@test "a linked worktree's cwd writes to the main checkout under the worktree's branch" {
  git -C "$REPO" worktree add -q -b worktree-feat+two "$TEMPORARY_DIRECTORY/tree"
  run_hook "$(prompt_payload s-1 "$TEMPORARY_DIRECTORY/tree" hi)"
  [ -f "$(capture_file s-1)" ]
  [ "$(cat "$(captures_list feat/two)")" = s-1 ]
  [ ! -e "$TEMPORARY_DIRECTORY/tree/.gaia/local" ]
}

@test "a commit links the committing session from the main checkout and from a worktree" {
  git -C "$REPO" switch -q -c feat/one
  CLAUDE_CODE_SESSION_ID=s-1 git -C "$REPO" commit -q --allow-empty -m work
  [ "$(cat "$(captures_list feat/one)")" = s-1 ]
  git -C "$REPO" worktree add -q -b feat/two "$TEMPORARY_DIRECTORY/tree" main
  CLAUDE_CODE_SESSION_ID=s-2 git -C "$TEMPORARY_DIRECTORY/tree" commit -q --allow-empty -m work
  [ "$(cat "$(captures_list feat/two)")" = s-2 ]
}

@test "a commit outside a Claude Code session links nothing and succeeds" {
  git -C "$REPO" switch -q -c feat/one
  run git -C "$REPO" commit -q --allow-empty -m work
  [ "$status" -eq 0 ]
  [ -z "$output" ]
  [ ! -e "$REPO/.gaia/local" ]
}

# bats test_tags=protected
@test "the capture directory and capture files are owner-only under a permissive umask" {
  umask 000
  run_hook "$(prompt_payload s-1 "$REPO" hi)"
  run_hook "$(answer_payload s-2 "$REPO")"
  # `ls` rather than `stat`, whose format flags differ between BSD and GNU.
  # Characters 5-10 of the mode string are the group and other permissions.
  [ "$(ls -ld "$REPO/.gaia/local/captures" | cut -c1,5-10)" = 'd------' ]
  [ "$(ls -ld "$(capture_file s-1)" | cut -c1,5-10)" = '-------' ]
  [ "$(ls -ld "$(capture_file s-2)" | cut -c1,5-10)" = '-------' ]
}

@test "never exits non-zero or writes for input it cannot use" {
  run_hook ""
  run_hook "not json"
  run_hook "$(prompt_payload s-1 /nonexistent-directory hi)"
  run_hook "$(prompt_payload s-1 "$TEMPORARY_DIRECTORY" 'outside any repository')"
  run_hook "$(prompt_payload '../../escape' "$REPO" hi)"
  run_hook "$(prompt_payload s-1 "$REPO" hi | jq -c '.tool_response = "x" | .hook_event_name = "PostToolUse" | .tool_name = "AskUserQuestion"')"
  run bash "$HOOK" --link '../../escape' "$REPO"
  [ "$status" -eq 0 ]
  [ ! -e "$REPO/.gaia/local" ]
}

@test "without its libraries the hook does nothing and exits 0" {
  rm "$REPO/.gaia/scripts/main-root-lib.sh"
  run_hook "$(prompt_payload s-1 "$REPO" hi)"
  [ ! -e "$REPO/.gaia/local" ]
}

@test "without jq the hook is a silent no-op" {
  local payload
  payload="$(prompt_payload s-1 "$REPO" hi)"
  PATH="$(path_shim_without jq)" run bash "$HOOK" <<<"$payload"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
  [ ! -e "$REPO/.gaia/local" ]
}

@test "the shipped settings register the hook for prompts and menu answers" {
  local settings
  for settings in "$REPO_ROOT/.claude/settings.json" "$REPO_ROOT/apps/web/.claude/settings.json"; do
    jq -e '[.hooks.UserPromptSubmit[] | .hooks[].command | select(endswith("/.claude/hooks/prompt-capture.sh\""))] | length == 1' "$settings"
    jq -e '[.hooks.PostToolUse[] | select(.matcher == "AskUserQuestion") | .hooks[].command | select(endswith("/.claude/hooks/prompt-capture.sh\""))] | length == 1' "$settings"
  done
}
