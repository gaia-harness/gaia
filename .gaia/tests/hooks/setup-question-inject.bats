#!/usr/bin/env bats

# .claude/hooks/setup-question-inject.sh: the question whether to run
# /setup-gaia, raised once per session while setup has never completed.
#
# Run under bash 5:
#   .gaia/scripts/bats5.sh .gaia/tests/hooks/setup-question-inject.bats

bats_require_minimum_version 1.5.0

SESSION=11111111-2222-4333-8444-555555555555
OTHER_SESSION=99999999-2222-4333-8444-555555555555

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  . "$REPO_ROOT/.gaia/tests/helpers/path.sh"
  REPO="$(cd "$BATS_TEST_TMPDIR" && pwd -P)/repo"
  mkdir -p "$REPO/.claude/hooks" "$REPO/.gaia/scripts" "$REPO/apps/web"
  cp "$REPO_ROOT/.claude/hooks/setup-question-inject.sh" "$REPO/.claude/hooks/"
  local library
  for library in main-root-lib.sh session-id-lib.sh autonomy-lib.sh; do
    cp "$REPO_ROOT/.gaia/scripts/$library" "$REPO/.gaia/scripts/"
  done
  git -C "$REPO" init -q -b main
  git -C "$REPO" config user.email t@example.com
  git -C "$REPO" config user.name T
  git -C "$REPO" config commit.gpgsign false
  git -C "$REPO" add -A
  git -C "$REPO" commit -q -m init
  STATE="$REPO/.gaia/local/setup-state.json"
  export CLAUDE_CODE_ENTRYPOINT=cli
  # A run inside a Claude Code session inherits that session's start folder.
  unset CLAUDE_PROJECT_DIR
}

# submit <prompt> [cwd] [session id] [extra payload JSON]: one UserPromptSubmit,
# run from the checkout the cwd is in, as the registration resolves it.
submit() {
  local payload cwd="${2:-$REPO}" extra="${4:-}"
  [ -n "$extra" ] || extra='{}'
  payload="$(jq -nc --arg prompt "$1" --arg cwd "$cwd" --arg session "${3:-$SESSION}" --argjson extra "$extra" \
    '{session_id: $session, cwd: $cwd, hook_event_name: "UserPromptSubmit", prompt: $prompt} + $extra')"
  run --separate-stderr bash "$(git -C "$cwd" rev-parse --show-toplevel)/.claude/hooks/setup-question-inject.sh" <<<"$payload"
  [ "$status" -eq 0 ]
  [ -z "$stderr" ]
}

context() { jq -er '.hookSpecificOutput | select(.hookEventName == "UserPromptSubmit") | .additionalContext' <<<"$output"; }
asks() { grep -qF "ask them once with AskUserQuestion" <<<"$(context)"; }
gives_notice() {
  local text
  text="$(context)"
  grep -qF "AskUserQuestion" <<<"$text" && return 1
  grep -qF "Open a session in $REPO and type /setup-gaia." <<<"$text"
}
silent() { [ -z "$output" ]; }
forget() { rm -rf "$REPO/.gaia/local"; }

@test "asks on the first prompt of each session, once, until setup completes" {
  submit "hello"
  asks
  grep -qF "$REPO/.claude/skills/setup-gaia/SKILL.md" <<<"$(context)"

  echo "case: a later prompt of the same session"
  submit "and then?"
  silent
  echo "case: the next session"
  submit "hello" "$REPO" "$OTHER_SESSION"
  asks

  echo "case: setup completed, then its state deleted"
  forget
  mkdir -p "$REPO/.gaia/local"
  printf '{"version":1,"completed_at":"2027-01-01T00:00:00Z"}' >"$STATE"
  submit "hello"
  silent
  rm "$STATE"
  submit "hello"
  asks
}

@test "a later prompt keeps the session's marker from aging out" {
  local marker="$REPO/.gaia/local/cache/setup-question.$SESSION"
  submit "hello"
  asks
  touch -t 202001010000 "$marker"
  submit "and then?"
  silent
  [ -n "$(find "$marker" -mmin -5)" ]
}

@test "an unfinished or unreadable setup state still asks" {
  local state
  for state in '{"completed_at":null,"completed_steps":["install-tools"]}' '{"completed_at":' ''; do
    echo "case: $state"
    forget
    mkdir -p "$REPO/.gaia/local"
    printf '%s' "$state" >"$STATE"
    submit "hello"
    asks
  done
}

@test "a damaged state file that holds a completion date counts as set up" {
  mkdir -p "$REPO/.gaia/local"
  printf '%s' '{"version":1,"completed_at":"2027-01-01T00:00:00Z","completed_steps":[' >"$STATE"
  submit "hello"
  silent
}

@test "the shipped settings register the hook for prompts" {
  local settings
  for settings in "$REPO_ROOT/.claude/settings.json" "$REPO_ROOT/apps/web/.claude/settings.json"; do
    jq -e '[.hooks.UserPromptSubmit[] | .hooks[].command | select(endswith("/.claude/hooks/setup-question-inject.sh\""))] | length == 1' "$settings"
  done
}

@test "a linked worktree and a package folder get the notice, and the main checkout's state" {
  local worktree="$REPO-wt" folder
  git -C "$REPO" worktree add -q "$worktree" -b feature
  for folder in "$worktree" "$REPO/apps/web"; do
    echo "case: $folder"
    forget
    submit "hello" "$folder"
    gives_notice
    submit "again" "$folder"
    silent
  done

  echo "case: a session started in the package folder whose shell moved to the root"
  forget
  export CLAUDE_PROJECT_DIR="$REPO/apps/web"
  submit "hello" "$REPO"
  gives_notice
  unset CLAUDE_PROJECT_DIR

  echo "case: a worktree of a set-up project"
  forget
  mkdir -p "$REPO/.gaia/local"
  printf '{"completed_at":"2027-01-01T00:00:00Z"}' >"$STATE"
  submit "hello" "$worktree"
  silent
}

@test "a session started in the main folder is asked after its shell moved into a subfolder" {
  export CLAUDE_PROJECT_DIR="$REPO"
  submit "hello" "$REPO/apps/web"
  asks
  grep -qF "first run \`cd \"$REPO\"\` in a Bash call of its own" <<<"$(context)"
  grep -qF "an exception to .claude/rules/shell-cwd.md" <<<"$(context)"

  echo "control: a shell still at the root is not told to move"
  submit "hello" "$REPO" "$OTHER_SESSION"
  asks
  grep -qF 'first run `cd ' <<<"$(context)" && return 1
  true
}

@test "silent where nobody can answer, for text no person typed, and around setup itself" {
  local entrypoint prompt
  for entrypoint in sdk-cli sdk-ts remote ''; do
    echo "case: entrypoint '$entrypoint'"
    export CLAUDE_CODE_ENTRYPOINT="$entrypoint"
    submit "hello"
    silent
  done
  export CLAUDE_CODE_ENTRYPOINT=cli
  for prompt in "/setup-gaia" "/setup-gaia --reconfigure" \
    '<cross-session-message from="x">hi</cross-session-message>' '<task-notification>done</task-notification>'; do
    echo "case: $prompt"
    submit "$prompt"
    silent
  done
  echo "case: a sub-agent"
  submit "hello" "$REPO" "$SESSION" '{"agent_id":"a1"}'
  silent

  echo "case: a live autonomy switch"
  mkdir -p "$REPO/.gaia/local/protected"
  printf '{"enabled":true,"expires_at":"2099-01-01T00:00:00Z","may_merge":false}' >"$REPO/.gaia/local/protected/autonomy.json"
  submit "hello"
  silent
  rm "$REPO/.gaia/local/protected/autonomy.json"

  echo "case: setup running"
  touch "$REPO/.gaia/local/setup-running"
  submit "hello"
  silent
  rm "$REPO/.gaia/local/setup-running"

  echo "case: /gaia-init not finished"
  mkdir -p "$REPO/.claude/skills/gaia-init"
  : >"$REPO/.claude/skills/gaia-init/SKILL.md"
  submit "hello"
  silent
  rm -r "$REPO/.claude/skills/gaia-init"

  echo "case: GAIA's source repository"
  mkdir -p "$REPO/.gaia/cli/src"
  submit "hello"
  silent
  rm -r "$REPO/.gaia/cli"

  echo "control: none of the above used up the session's question"
  submit "please run /setup-gaia later"
  asks
}

@test "asks in the VS Code extension and the desktop app, and after a dead setup run" {
  local entrypoint
  for entrypoint in claude-vscode claude-desktop; do
    echo "case: $entrypoint"
    forget
    export CLAUDE_CODE_ENTRYPOINT="$entrypoint"
    submit "hello"
    asks
  done
  echo "case: a setup-running marker older than 120 minutes"
  forget
  mkdir -p "$REPO/.gaia/local"
  touch -t 202001010000 "$REPO/.gaia/local/setup-running"
  submit "hello"
  asks
}

@test "asks on a machine without jq" {
  local payload
  payload="$(jq -nc --arg cwd "$REPO" --arg session "$SESSION" \
    '{session_id: $session, cwd: $cwd, hook_event_name: "UserPromptSubmit", prompt: "hi"}')"
  run env PATH="$(path_shim_without jq)" bash "$REPO/.claude/hooks/setup-question-inject.sh" <<<"$payload"
  [ "$status" -eq 0 ]
  asks
}
