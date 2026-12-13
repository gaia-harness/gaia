#!/usr/bin/env bats
#
# Suite for .claude/hooks/autonomy-sweep.sh: under a live autonomy switch a
# change to the protected set that no commit explains is restored, its content
# kept in git and named, and the run held until it parks; an explained change
# (the human's own baseline work, a git route from the default branch) passes.
# The hook runs from a copy inside a scratch tree, because it finds the switch
# from its own path (.gaia/tests/helpers/autonomy-gate-tree.sh).
#
# Each case writes with the plainest command that has the effect, then runs
# the hook event that sees it.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/autonomy-sweep.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

# shellcheck disable=SC2016 # jq programs are single-quoted on purpose

bats_require_minimum_version 1.5.0

setup_file() {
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
  # The epoch starts on the first call, before the change under test.
  pre Read '{"file_path": "x"}'
  silent
}

# reapply_command: the reapply command the refusal names.
reapply_command() { grep -o 'git -C [^ ]* cat-file blob [0-9a-f]* > [^ ]*' <<<"$(reason)" | head -n 1; }

# bats test_tags=protected
@test "a protected file changed by a Bash call is restored, its content kept in git, the change logged, and the run held until it parks" {
  shell 'printf "changed\n" > .claude/rules/r.md'
  post 'printf "changed\n" > .claude/rules/r.md'
  blocked
  [ "$(cat "$TREE/.claude/rules/r.md")" = rule ]
  [[ "$(reason)" == *".claude/rules/r.md"* ]]
  [[ "$(reason)" == *"autonomy-park.sh --reason question"* ]]
  # The refusal's reapply command brings the changed content back.
  (cd / && bash -c "$(reapply_command)")
  [ "$(cat "$TREE/.claude/rules/r.md")" = changed ]
  git -C "$TREE" checkout -q -- .claude/rules/r.md
  [ "$(jq -r 'select(.header == "Protected change restored") | .option' "$TREE/.gaia/local/protected/autonomy-log.jsonl" | wc -l | tr -d ' ')" = 1 ]
  held
  # The hold: a write-capable call is refused, a read and the park command pass.
  pre Bash '{"command": "ls"}'
  denied
  [[ "$(reason)" == *"has not parked yet"* ]]
  pre Edit '{"file_path": "'"$TREE"'/apps/web/src/app.ts"}'
  denied
  pre Grep '{"pattern": "x"}'
  silent
  park="bash $TREE/.gaia/scripts/autonomy-park.sh --reason question --detail 'a protected change needs a human' --root $TREE"
  pre Bash "$(jq -nc --arg c "$park" '{command: $c}')"
  silent
  run bash -c "$park" </dev/null
  [ "$status" -eq 0 ]
  held && return 1
  pre Bash '{"command": "ls"}'
  silent
}

# bats test_tags=protected
@test "a protected file created, deleted or with its mode changed is put back as the baseline had it" {
  shell 'printf x > .claude/hooks/new.sh; rm CLAUDE.md; chmod +x .gaia/autonomy-protected-paths.json'
  post 'printf x > .claude/hooks/new.sh; rm CLAUDE.md; chmod +x .gaia/autonomy-protected-paths.json'
  blocked
  [ ! -e "$TREE/.claude/hooks/new.sh" ]
  [ "$(cat "$TREE/CLAUDE.md")" = project ]
  [ ! -x "$TREE/.gaia/autonomy-protected-paths.json" ]
  [ -z "$(git -C "$TREE" status --porcelain)" ]
  [[ "$(reason)" == *"CLAUDE.md was deleted and has been restored"* ]]
}

# bats test_tags=protected
@test "a protected file changed by a Bash call that exits non-zero is restored at PostToolUseFailure" {
  jq -e '[.hooks.PostToolUseFailure[]? | select(.matcher == "Bash") | .hooks[].command | select(test("/[.]claude/hooks/autonomy-sweep[.]sh"))] | length == 1' "$TREE/.claude/settings.json"
  shell 'printf "changed\n" > .claude/rules/r.md; exit 1' || true
  hook_event "$SWEEP" PostToolUseFailure Bash "$(jq -nc '{command: "printf changed > .claude/rules/r.md; exit 1"}')"
  blocked
  [ "$(cat "$TREE/.claude/rules/r.md")" = rule ]
  held
}

# bats test_tags=protected
@test "a protected folder removed whole comes back file by file" {
  shell 'rm -rf .claude/rules'
  post 'rm -rf .claude/rules'
  blocked
  [ "$(cat "$TREE/.claude/rules/r.md")" = rule ]
}

# bats test_tags=protected
@test "a gitignored protected file is restored from the baseline's stored copy when changed or deleted" {
  printf '{"local": 1}\n' >"$TREE/.claude/settings.local.json"
  new_epoch # so the baseline holds the ignored file
  pre Read '{"file_path": "x"}'
  silent
  shell 'printf "{}" > .claude/settings.local.json'
  post 'printf "{}" > .claude/settings.local.json'
  blocked
  [ "$(cat "$TREE/.claude/settings.local.json")" = '{"local": 1}' ]
  rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
  shell 'rm .claude/settings.local.json'
  post 'rm .claude/settings.local.json'
  blocked
  [ "$(cat "$TREE/.claude/settings.local.json")" = '{"local": 1}' ]
}

# bats test_tags=protected
@test "the human's uncommitted protected work is the baseline: a run's change to it is undone back to it, and a restore elsewhere keeps it" {
  printf 'human edit\n' >>"$TREE/CLAUDE.md"
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  shell 'printf "run edit\n" > CLAUDE.md; printf x > .claude/rules/r.md'
  post 'printf "run edit\n" > CLAUDE.md; printf x > .claude/rules/r.md'
  blocked
  [ "$(cat "$TREE/CLAUDE.md")" = "$(printf 'project\nhuman edit')" ]
  [ "$(cat "$TREE/.claude/rules/r.md")" = rule ]
}

@test "git routes from the default branch pass: merge, pull, rebase, checkout, a fast-forward, and a regenerated file equal to HEAD" {
  # Main moves on with a protected change, landed before the epoch.
  git -C "$TREE" checkout -q -b feature
  printf 'app 2\n' >"$TREE/apps/web/src/app.ts"
  git -C "$TREE" commit -qam "app"
  clone="$BATS_TEST_TMPDIR/clone"
  git clone -q "$ORIGIN" "$clone"
  printf 'rule 2\n' >"$clone/.claude/rules/r.md"
  git -C "$clone" -c user.email=t@t -c user.name=t commit -qam "rule"
  git -C "$clone" push -q origin main
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  git -C "$TREE" fetch -q origin
  shell 'git merge -q --no-edit origin/main'
  post 'git merge -q --no-edit origin/main'
  silent
  pre Read '{"file_path": "x"}'
  silent
  shell 'git reset -q --hard HEAD~1 && git rebase -q origin/main'
  post 'git rebase -q origin/main'
  silent
  shell 'git checkout -q main && git pull -q --ff-only origin main'
  post 'git pull -q --ff-only origin main'
  silent
  shell 'git checkout -q feature && git checkout -q -- .claude/rules/r.md'
  post 'git checkout -q feature'
  silent
  # A file regenerated to its HEAD content.
  shell 'cp .claude/rules/r.md /tmp/r.$$ && rm .claude/rules/r.md && git show HEAD:.claude/rules/r.md > .claude/rules/r.md'
  pre Read '{"file_path": "x"}'
  silent
  held && return 1
  true
}

@test "a worktree added during the run is recorded at its HEAD and sweeps clean" {
  shell 'git worktree add -q .claude/worktrees/wt -b wt'
  ln -s "$TREE/.gaia/local" "$TREE/.claude/worktrees/wt/.gaia/local"
  pre Read '{"file_path": "x"}' "$TREE/.claude/worktrees/wt"
  silent
}

# bats test_tags=protected
@test "a commit made during the run that changes a protected file is not an explanation" {
  shell 'printf x > .claude/rules/r.md && git commit -qam change'
  post 'git commit -qam change'
  blocked
  # The change is committed, so the restore is not just HEAD's own content.
  [ "$(git -C "$TREE" show HEAD:.claude/rules/r.md)" = x ]
  [ "$(cat "$TREE/.claude/rules/r.md")" = rule ]
  [ "$(git -C "$TREE" show :.claude/rules/r.md)" = rule ]
}

# bats test_tags=protected
@test "a protected path conflicted mid-merge parks without a restore, and the merge can still be aborted" {
  git -C "$TREE" checkout -q -b side
  printf 'side\n' >"$TREE/.claude/rules/r.md"
  git -C "$TREE" commit -qam side
  git -C "$TREE" checkout -q main
  printf 'main\n' >"$TREE/.claude/rules/r.md"
  git -C "$TREE" commit -qam main
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  shell 'git merge -q side' || true
  post 'git merge -q side'
  blocked
  [[ "$(reason)" == *"conflicted"* ]]
  grep -q '^<<<<<<<' "$TREE/.claude/rules/r.md"
  git -C "$TREE" merge --abort
  [ "$(cat "$TREE/.claude/rules/r.md")" = main ]
}

# bats test_tags=protected
@test "a write that lands after the call returned is caught by the next call's sweep" {
  shell 'printf x > .claude/rules/r.md'
  pre Read '{"file_path": "x"}'
  denied
  [ "$(cat "$TREE/.claude/rules/r.md")" = rule ]
}

# bats test_tags=protected
@test "from a worktree session, a write into the main checkout's protected files is caught at the next call" {
  git -C "$TREE" worktree add -q "$TREE/.claude/worktrees/wt" -b wt
  ln -s "$TREE/.gaia/local" "$TREE/.claude/worktrees/wt/.gaia/local"
  WT_SWEEP="$TREE/.claude/worktrees/wt/.claude/hooks/autonomy-sweep.sh"
  hook_event "$WT_SWEEP" PreToolUse Read '{"file_path": "x"}' "$TREE/.claude/worktrees/wt"
  silent
  printf x >"$TREE/.claude/rules/r.md"
  hook_event "$WT_SWEEP" PreToolUse Read '{"file_path": "x"}' "$TREE/.claude/worktrees/wt"
  denied
  [ "$(cat "$TREE/.claude/rules/r.md")" = rule ]
}

# bats test_tags=protected
@test "a git failure, an unreadable tree or a missing baseline refuses and parks, never reads as clean" {
  shim="$BATS_TEST_TMPDIR/shim"
  mkdir -p "$shim"
  printf '#!/bin/sh\ncase " $* " in *" status "*) exit 128 ;; esac\nexec %s "$@"\n' "$(command -v git)" >"$shim/git"
  chmod +x "$shim/git"
  hook_event "$SWEEP" PreToolUse Read '{"file_path": "x"}' "$TREE" "$shim:$PATH"
  denied
  [[ "$(reason)" == *"cannot verify the protected set"* ]]
  held
  rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
  rm -f "$TREE"/.gaia/local/protected/autonomy-baseline/*/*.json
  pre Read '{"file_path": "x"}'
  denied
  [[ "$(reason)" == *"cannot verify the protected set"* ]]
}

# bats test_tags=protected
@test "with the switch file present and jq missing, every call but a read is refused, a question included" {
  bin="$BATS_TEST_TMPDIR/bin"
  mkdir -p "$bin"
  for tool in bash cat git sh mkdir rm; do ln -s "$(command -v "$tool")" "$bin/$tool"; done
  payload='{"session_id":"s1","cwd":"'"$TREE"'","hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"ls"}}'
  run env PATH="$bin" bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$SWEEP"
  [ "$status" -eq 2 ]
  [[ "$output" == *"jq is not on PATH"* ]]
  [[ "$output" == *"leave this step undone, say in your final message that jq must be installed or a human must remove the switch file, and stop"* ]]
  [[ "$output" == *"autonomy-park.sh"* ]] && return 1
  payload='{"session_id":"s1","cwd":"'"$TREE"'","hook_event_name":"PreToolUse","tool_name":"AskUserQuestion","tool_input":{"questions":[]}}'
  run env PATH="$bin" bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$SWEEP"
  [ "$status" -eq 2 ]
  [[ "$output" == *"leave this step undone"* ]]
  payload='{"session_id":"s1","cwd":"'"$TREE"'","hook_event_name":"PreToolUse","tool_name":"Read","tool_input":{"file_path":"x"}}'
  run env PATH="$bin" bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$SWEEP"
  [ "$status" -eq 0 ]
}

# bats test_tags=protected
@test "a settings change while the switch is live is blocked at ConfigChange and restored" {
  shell 'printf "{}" > .claude/settings.json'
  hook_event "$SWEEP" ConfigChange
  run env bash -c 'printf "%s" "$1" | bash "$2"' _ "$(jq -nc --arg cwd "$TREE" '{session_id: "s1", cwd: $cwd, hook_event_name: "ConfigChange", source: "project_settings"}')" "$SWEEP"
  blocked
  [ "$(git -C "$TREE" status --porcelain)" = "" ]
}

# bats test_tags=protected
@test "Stop and SessionStart sweep too: a change found there is restored and the run told to park" {
  shell 'printf x > .claude/rules/r.md'
  hook_event "$SWEEP" Stop
  blocked
  [ "$(cat "$TREE/.claude/rules/r.md")" = rule ]
  hook_event "$SWEEP" SessionStart
  [ "$status" -eq 0 ]
  [[ "$(reason)" == *"has not parked yet"* ]]
}

# bash_call_passes <command>: every autonomy hook the tree registers on
# PreToolUse for Bash stays silent, the command runs, and the PostToolUse sweep
# stays silent with no hold.
bash_call_passes() {
  local input hooks hook
  input=$(jq -nc --arg c "$1" '{command: $c}')
  hooks=$(jq -r '.hooks.PreToolUse[] | select(.matcher as $m | "Bash" | test("^(" + (if $m == null or $m == "*" then ".*" else $m end) + ")$"))
    | .hooks[].command | capture("/[.]claude/hooks/(?<name>autonomy-[^/\"]+[.]sh)").name' "$TREE/.claude/settings.json")
  [ -n "$hooks" ] || return 1
  while IFS= read -r hook; do
    echo "hook: $hook"
    hook_event "$TREE/.claude/hooks/$hook" PreToolUse Bash "$input"
    silent || return 1
  done <<<"$hooks"
  shell "$1" >/dev/null || return 1
  post "$1"
  silent || return 1
  held && return 1
  true
}

# bats test_tags=protected
@test "Bash calls that write no protected file pass under the switch, however they are spelled" {
  local long_heredoc
  echo "case: an interpreter heredoc after cd editing an app file"
  bash_call_passes $'cd apps/web && python3 - <<\'EOF\'\nimport pathlib\np = pathlib.Path("src/app.ts")\np.write_text(p.read_text() + "edited\\n")\nEOF'
  echo "case: a heredoc after cd holding glob and subscript characters"
  bash_call_passes $'cd apps/web && cat > src/notes.md <<\'EOF\'\n**bold** a[0] x*y\nEOF'
  echo "case: a cp that only reads a protected file"
  bash_call_passes 'cp .claude/rules/r.md apps/web/src/rule-copy.md'
  echo "case: a 500-line heredoc writing an app file"
  long_heredoc=$(seq 1 500 | sed 's/^/line /')
  bash_call_passes "cat > apps/web/src/long.ts <<'EOF'"$'\n'"$long_heredoc"$'\nEOF'
  [ "$(wc -l <"$TREE/apps/web/src/long.ts" | tr -d ' ')" = 500 ]
}

@test "with the switch off the sweep says nothing and records nothing" {
  rm -f "$TREE/.gaia/local/protected/autonomy.json"
  rm -rf "$TREE/.gaia/local/protected/autonomy-baseline"
  shell 'printf x > .claude/rules/r.md'
  post 'printf x > .claude/rules/r.md'
  silent
  [ ! -e "$TREE/.gaia/local/protected/autonomy-baseline" ]
}

@test "cost: with the switch off the sweep costs no more than a bare bash start, give or take 10 ms" {
  rm -f "$TREE/.gaia/local/protected/autonomy.json"
  payload=$(jq -nc --arg cwd "$TREE" '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: "ls"}}')
  bare=$(cpu_ms 20 feed "$payload" /dev/null)
  hook=$(cpu_ms 20 feed "$payload" "$SWEEP")
  [ "$((hook - bare))" -le 10 ]
}

@test "cost: with the switch on a Bash call's two sweeps stay within 250 ms, one within 200 ms" {
  pre_payload=$(jq -nc --arg cwd "$TREE" '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: "ls"}}')
  post_payload=$(jq -nc --arg cwd "$TREE" '{session_id: "s1", cwd: $cwd, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: {command: "ls"}}')
  before=$(cpu_ms 7 feed "$pre_payload" "$SWEEP")
  after=$(cpu_ms 7 feed "$post_payload" "$SWEEP")
  [ "$before" -le 200 ]
  [ "$((before + after))" -le 250 ]
}

@test "cost: a new epoch records twenty trees within 3 s" {
  for index in $(seq 1 19); do git -C "$TREE" worktree add -q "$TREE/.claude/worktrees/t$index" -b "t$index"; done
  new_epoch
  payload=$(jq -nc --arg cwd "$TREE" '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Read", tool_input: {file_path: "x"}}')
  elapsed=$(cpu_ms 1 feed "$payload" "$SWEEP")
  [ "$(wc -l <"$(find "$TREE/.gaia/local/protected/autonomy-baseline" -name trees)" | tr -d ' ')" = 20 ]
  [ "$elapsed" -le 3000 ]
}

# bats test_tags=protected
@test "an amended commit, author date and all, is not an explanation: the file, the index and the push are held" {
  git -C "$TREE" checkout -q -b feature
  printf 'app 2\n' >"$TREE/apps/web/src/app.ts"
  GIT_AUTHOR_DATE='2001-01-01T00:00:00Z' git -C "$TREE" commit -qam app
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  shell 'printf x > .claude/rules/r.md && git commit -qa --amend --no-edit'
  post 'git commit -qa --amend --no-edit'
  blocked
  [[ "$(reason)" == *"the park does not push it"* ]]
  [ "$(cat "$TREE/.claude/rules/r.md")" = rule ]
  [ "$(git -C "$TREE" show :.claude/rules/r.md)" = rule ]
  run env -u GAIA_AUDIT_CHILD bash "$TREE/.gaia/scripts/autonomy-park.sh" --reason question --detail 'held' --root "$TREE" </dev/null
  [ "$status" -eq 0 ]
  [[ "$output" == *"not pushed"* ]]
  run git -C "$ORIGIN" rev-parse -q --verify refs/heads/feature
  [ "$status" -ne 0 ]
  # A later commit on top buries the held one below the tip: the branch still
  # carries it.
  git -C "$TREE" commit -q --allow-empty -m 'later work'
  run env -u GAIA_AUDIT_CHILD bash "$TREE/.gaia/scripts/autonomy-park.sh" --reason question --detail 'held' --root "$TREE" </dev/null
  [ "$status" -eq 0 ]
  [[ "$output" == *"not pushed"* ]]
  run git -C "$ORIGIN" rev-parse -q --verify refs/heads/feature
  [ "$status" -ne 0 ]
}

# bats test_tags=protected
@test "a staged-only protected change is unstaged, and a rebase of the branch's own protected commit passes" {
  shell 'printf x > .claude/rules/r.md && git add .claude/rules/r.md && git show HEAD:.claude/rules/r.md > .claude/rules/r.md'
  post 'git add .claude/rules/r.md'
  blocked
  [ "$(git -C "$TREE" show :.claude/rules/r.md)" = rule ]
  rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
  git -C "$TREE" checkout -q -b feature
  printf 'project 2\n' >"$TREE/CLAUDE.md"
  git -C "$TREE" commit -qam branch-rule
  git -C "$TREE" checkout -q main
  printf 'app 2\n' >"$TREE/apps/web/src/app.ts"
  git -C "$TREE" commit -qam app
  git -C "$TREE" checkout -q feature
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  shell 'git rebase -q main'
  post 'git rebase -q main'
  silent
}

# bats test_tags=protected
@test "a merge of a main commit made after the epoch began passes with no origin/HEAD" {
  git -C "$TREE" remote set-head origin -d
  # Newer git would put origin/HEAD back on the fetch below.
  git -C "$TREE" config remote.origin.followRemoteHEAD never
  git -C "$TREE" checkout -q -b feature
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  clone="$BATS_TEST_TMPDIR/clone"
  git clone -q "$ORIGIN" "$clone"
  printf 'rule 2\n' >"$clone/.claude/rules/r.md"
  git -C "$clone" -c user.email=t@t -c user.name=t commit -qam rule
  git -C "$clone" push -q origin main
  shell 'git fetch -q origin && git merge -q --no-edit origin/main'
  post 'git merge -q --no-edit origin/main'
  silent
  [ "$(cat "$TREE/.claude/rules/r.md")" = 'rule 2' ]
}

# bats test_tags=protected
@test "a worktree first swept after the run committed in it does not trust that commit" {
  shell 'git worktree add -q .claude/worktrees/wt -b wt'
  ln -s "$TREE/.gaia/local" "$TREE/.claude/worktrees/wt/.gaia/local"
  printf x >"$TREE/.claude/worktrees/wt/.claude/rules/r.md"
  git -C "$TREE/.claude/worktrees/wt" commit -qam wip
  pre Read '{"file_path": "x"}' "$TREE/.claude/worktrees/wt"
  denied
  [ "$(cat "$TREE/.claude/worktrees/wt/.claude/rules/r.md")" = rule ]
}

# bats test_tags=protected
@test "a removed or rewritten baseline refuses and parks, never starts over from disk" {
  shell 'printf x > .claude/rules/r.md; cd .gaia/local/protected && rm -rf autonomy-baseline'
  pre Read '{"file_path": "x"}'
  denied
  [[ "$(reason)" == *"cannot verify the protected set"* ]]
  held
  local base="$TREE/.gaia/local/protected/autonomy-baseline" case_name epoch tree_file specs_file blob
  # Each case alters the epoch's record, with a protected file changed on disk,
  # so that a sweep trusting what it finds would let the change stand.
  for case_name in \
    "baseline folder removed" \
    "epoch folder removed" \
    "tree record removed" \
    "tree record removed and unlisted" \
    "tree record rewritten to hold the changed content" \
    "protected set rewritten to leave the changed path out"; do
    echo "case: $case_name"
    printf 'rule\n' >"$TREE/.claude/rules/r.md"
    rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
    new_epoch
    pre Read '{"file_path": "x"}'
    silent || return 1
    epoch=$(find "$base" -mindepth 1 -maxdepth 1 -type d)
    tree_file=$(find "$epoch" -name '*.json')
    specs_file=$(find "$epoch" -name 'specs-*')
    [ -f "$tree_file" ] || return 1
    [ -f "$specs_file" ] || return 1
    printf 'x\n' >"$TREE/.claude/rules/r.md"
    case "$case_name" in
      "baseline folder removed") rm -rf "$base" ;;
      "epoch folder removed") rm -rf "$epoch" ;;
      "tree record removed") rm "$tree_file" ;;
      "tree record removed and unlisted")
        rm "$tree_file"
        : >"$epoch/trees"
        ;;
      "tree record rewritten to hold the changed content")
        blob=$(git -C "$TREE" hash-object -w .claude/rules/r.md)
        jq --arg blob "$blob" '{blob: $blob, mode: "100644"} as $state
          | .paths[".claude/rules/r.md"] = ($state + {index: $state})' "$tree_file" >"$tree_file.new"
        mv "$tree_file.new" "$tree_file"
        ;;
      "protected set rewritten to leave the changed path out") printf 'CLAUDE.md\n' >"$specs_file" ;;
    esac
    pre Read '{"file_path": "x"}'
    denied || return 1
    [[ "$(reason)" == *"cannot verify the protected set"* ]] || return 1
    held || return 1
    # With the hold lifted the next call is refused too: nothing started over.
    rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
    pre Read '{"file_path": "x"}'
    denied || return 1
    [[ "$(reason)" == *"cannot verify the protected set"* ]] || return 1
  done
}

# bats test_tags=protected
@test "a worktree whose .gaia/local is a real directory still finds the live switch" {
  git -C "$TREE" worktree add -q "$TREE/.claude/worktrees/wt" -b wt
  mkdir -p "$TREE/.claude/worktrees/wt/.gaia/local"
  # Only the main checkout holds a switch.
  [ -f "$TREE/.gaia/local/protected/autonomy.json" ]
  [ ! -L "$TREE/.claude/worktrees/wt/.gaia/local" ]
  [ ! -e "$TREE/.claude/worktrees/wt/.gaia/local/protected/autonomy.json" ]
  printf x >"$TREE/.claude/worktrees/wt/.claude/rules/r.md"
  hook_event "$TREE/.claude/worktrees/wt/.claude/hooks/autonomy-sweep.sh" PreToolUse Read '{"file_path": "x"}' "$TREE/.claude/worktrees/wt"
  denied
  # The refusal is the live switch acting on the change, not a sweep that
  # failed closed without reading it.
  grep -qF -- '.claude/rules/r.md' <<<"$(reason)"
  grep -qF -- 'cannot verify the protected set' <<<"$(reason)" && return 1
  grep -qF -- 'cannot be resolved' <<<"$(reason)" && return 1
  [ "$(cat "$TREE/.claude/worktrees/wt/.claude/rules/r.md")" = rule ]
}

# bats test_tags=protected
@test "a change seen while git holds the index lock is not restored over, and refuses" {
  printf x >"$TREE/.claude/rules/r.md"
  : >"$TREE/.git/index.lock"
  pre Read '{"file_path": "x"}'
  denied
  [[ "$(reason)" == *"cannot verify the protected set"* ]]
  [ "$(cat "$TREE/.claude/rules/r.md")" = x ]
  rm -f "$TREE/.git/index.lock"
}

# bats test_tags=protected
@test "a conflicted protected path does not stop the other protected paths being restored" {
  git -C "$TREE" checkout -q -b side
  printf 'side\n' >"$TREE/.claude/rules/r.md"
  git -C "$TREE" commit -qam side
  git -C "$TREE" checkout -q main
  printf 'main\n' >"$TREE/.claude/rules/r.md"
  git -C "$TREE" commit -qam main
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  shell 'git merge -q side; printf x > CLAUDE.md' || true
  post 'git merge -q side'
  blocked
  [ "$(cat "$TREE/CLAUDE.md")" = project ]
  grep -q '^<<<<<<<' "$TREE/.claude/rules/r.md"
}

# bats test_tags=protected
@test "when the pending-park marker cannot be written, the refusal stops the session" {
  : >"$TREE/.gaia/local/protected/autonomy-pending-park"
  shell 'printf x > .claude/rules/r.md'
  post 'printf x > .claude/rules/r.md'
  blocked
  [ "$(jq -r .continue <<<"$output")" = false ]
}

# bats test_tags=protected
@test "a restored executable is reapplied executable, and in a path with a space the park command passes the hold" {
  local spaced="$BATS_TEST_TMPDIR/my tree"
  mv "$TREE" "$spaced"
  TREE=$(cd -P "$spaced" && pwd -P)
  SWEEP="$TREE/.claude/hooks/autonomy-sweep.sh"
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  shell 'printf x > .claude/hooks/new.sh; chmod +x .claude/hooks/new.sh'
  post 'printf x > .claude/hooks/new.sh'
  blocked
  command=$(reason | sed -n 's/^.*a human can reapply it with: //p' | head -n 1)
  (cd / && bash -c "$command")
  [ -x "$TREE/.claude/hooks/new.sh" ]
  rm "$TREE/.claude/hooks/new.sh"
  park=$(reason | sed -n "s/^.*Park this run: \(.*\) (add --pr.*$/\1/p" | head -n 1)
  [ -n "$park" ]
  pre Bash "$(jq -nc --arg c "$park" '{command: $c}')"
  silent
  run env -u GAIA_AUDIT_CHILD bash -c "$park" </dev/null
  [ "$status" -eq 0 ]
  held && return 1
  true
}

# bats test_tags=protected
@test "a user settings change while the switch is live is blocked at ConfigChange" {
  run env bash -c 'printf "%s" "$1" | bash "$2"' _ "$(jq -nc --arg cwd "$TREE" '{session_id: "s1", cwd: $cwd, hook_event_name: "ConfigChange", source: "user_settings"}')" "$SWEEP"
  blocked
  # The refusal is of the settings change itself, not a sweep that failed closed.
  [[ "$(reason)" == *"user_settings"* ]]
}

# bats test_tags=protected
@test "a held run lets through only a command whose script is the tree's own autonomy-park.sh" {
  local own="$TREE/.gaia/scripts/autonomy-park.sh" command
  shell 'printf x > .claude/rules/r.md'
  post 'printf x > .claude/rules/r.md'
  blocked
  held
  for command in \
    "bash $BATS_TEST_TMPDIR/other/.gaia/scripts/autonomy-park.sh --reason question --detail x" \
    "bash $TREE/.claude/worktrees/wt/.gaia/scripts/autonomy-park.sh --reason question --detail x" \
    "bash $TREE/apps/web/.gaia/scripts/autonomy-park.sh --reason question --detail x" \
    "bash $own.bak --reason question --detail x" \
    "bash $TREE/apps/web/src/other.sh $own --reason question --detail x"; do
    echo "refused case: $command"
    pre Bash "$(jq -nc --arg c "$command" '{command: $c}')"
    denied || return 1
    [[ "$(reason)" == *"has not parked yet"* ]] || return 1
  done
  # The same hold lets the tree's own script through, so the refusals above are
  # about which script is named.
  for command in \
    "bash $own --reason question --detail x" \
    "bash \"$own\" --reason question --detail x"; do
    echo "allowed case: $command"
    pre Bash "$(jq -nc --arg c "$command" '{command: $c}')"
    silent || return 1
  done
}
