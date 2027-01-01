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
  # The epoch starts on the first call, before the change under test.
  pre Read '{"file_path": "x"}'
  silent
}

# claude_lines <first> <last>: CLAUDE.md's content with those outer lines, far
# enough apart that git merges a change to each.
claude_lines() { printf '%s\nb\nc\nd\ne\nf\n%s\n' "$1" "$2"; }

# recorded_edit_then_main <main first> <main last>: the human's uncommitted edit
# to CLAUDE.md's last line is in the baseline, and the default branch then gets
# a commit to the same file.
recorded_edit_then_main() {
  local clone="$BATS_TEST_TMPDIR/clone"
  claude_lines a g >"$TREE/CLAUDE.md"
  git -C "$TREE" commit -qam lines
  git -C "$TREE" push -q origin main
  claude_lines a human >"$TREE/CLAUDE.md"
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  git clone -q "$ORIGIN" "$clone"
  claude_lines "$1" "$2" >"$clone/CLAUDE.md"
  git -C "$clone" -c user.email=t@t -c user.name=t commit -qam incoming
  git -C "$clone" push -q origin main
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
  [[ "$(reason)" == *"the autonomy sweep holds this tree"* ]]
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
@test "the package registry and a package's descriptor, which decide the protected set, cannot be changed by an edit tool or a Bash call" {
  local path tool command
  for path in .gaia/packages.json apps/web/gaia.package.json; do
    for tool in Edit Write MultiEdit; do
      echo "case: $tool $path"
      hook_event "$GATE" PreToolUse "$tool" "$(jq -nc --arg path "$TREE/$path" '{file_path: $path}')"
      denied || return 1
      [[ "$(reason)" == *"$path governs the harness"* ]] || return 1
    done
  done
  for command in \
    "printf '[]\n' > .gaia/packages.json" \
    "printf '{}\n' > apps/web/gaia.package.json" \
    "rm .gaia/packages.json" \
    "rm apps/web/gaia.package.json"; do
    echo "case: Bash $command"
    rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
    shell "$command"
    post "$command"
    blocked || return 1
    [ -z "$(git -C "$TREE" status --porcelain)" ] || return 1
    held || return 1
  done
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
@test "the sweep is registered on every event it covers, and its PreToolUse entry blocks on a hook failure" {
  local file
  for file in "$REPO_ROOT/.claude/settings.json" "$REPO_ROOT/apps/web/.claude/settings.json"; do
    echo "case: $file"
    jq -e '
      def sweep($event): [.hooks[$event][]? | . as $group | .hooks[]
        | select(.command | test("/autonomy-sweep[.]sh\""))
        | {matcher: ($group.matcher // ""), timeout, onFailure}];
      sweep("PreToolUse") == [{matcher: "*", timeout: 10, onFailure: "block"}]
      and ([sweep("PostToolUse"), sweep("PostToolUseFailure")] | all(. == [{matcher: "Bash", timeout: 10, onFailure: null}]))
      and ([sweep("Stop"), sweep("SubagentStop"), sweep("ConfigChange")] | all(. == [{matcher: "", timeout: 10, onFailure: null}]))
      and (sweep("SessionStart") == [{matcher: "startup|resume|clear|compact", timeout: 10, onFailure: null}])
    ' "$file" || return 1
  done
}

# bats test_tags=protected
@test "a later refusal of a held run repeats the saved blob and the command that reapplies it" {
  local worktree="$TREE/.claude/worktrees/wt" shim="$BATS_TEST_TMPDIR/shim" saved
  saved=$(printf 'changed\n' | git -C "$TREE" hash-object --stdin)
  shell 'printf "changed\n" > .claude/rules/r.md'
  post 'printf "changed\n" > .claude/rules/r.md'
  blocked
  pre Bash '{"command": "ls"}'
  denied
  grep -qF -- "cat-file blob $saved" <<<"$(reason)" || return 1

  echo "case: a restore, then a sweep that cannot verify in the same call"
  rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
  git -C "$TREE" worktree add -q "$worktree" -b wt
  ln -s "$TREE/.gaia/local" "$worktree/.gaia/local"
  printf 'changed\n' >"$worktree/.claude/rules/r.md"
  mkdir -p "$shim"
  printf '#!/bin/sh\ncase " $* " in *" -C %s status "*) exit 128 ;; esac\nexec %s "$@"\n' "$TREE" "$(command -v git)" >"$shim/git"
  chmod +x "$shim/git"
  hook_event "$worktree/.claude/hooks/autonomy-sweep.sh" PreToolUse Read '{"file_path": "x"}' "$worktree" "$shim:$PATH"
  denied
  grep -qF -- "cannot verify the protected set" <<<"$(reason)" || return 1
  grep -qF -- "cat-file blob $saved" <<<"$(reason)" || return 1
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
@test "a restore's saved content and the baseline's stored copies survive gc, and a new epoch lets the earlier epoch's go" {
  local stored saved epoch_refs
  printf '{"local": 2}\n' >"$TREE/.claude/settings.local.json"
  stored=$(git -C "$TREE" hash-object -- .claude/settings.local.json)
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  shell 'printf "changed by the run\n" > .claude/rules/r.md'
  post 'printf "changed by the run\n" > .claude/rules/r.md'
  blocked
  saved=$(printf 'changed by the run\n' | git -C "$TREE" hash-object --stdin)
  git -C "$TREE" gc -q --prune=now
  for blob in "$stored" "$saved"; do
    echo "case: $blob"
    git -C "$TREE" cat-file -e "$blob" || return 1
    git -C "$TREE" for-each-ref --format='%(objectname)' refs/gaia/autonomy-saved | grep -qx "$blob" || return 1
  done
  epoch_refs=$(git -C "$TREE" for-each-ref --format='%(refname)' refs/gaia/autonomy-saved)
  rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  for reference in $epoch_refs; do
    git -C "$TREE" rev-parse -q --verify "$reference" >/dev/null && return 1
  done
  # What a restore saved outlives its epoch, so its reapply command still runs.
  git -C "$TREE" gc -q --prune=now
  git -C "$TREE" cat-file -e "$saved"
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

# bats test_tags=protected
@test "a run's discard of the human's uncommitted protected work is undone after an unrelated commit moved HEAD" {
  printf 'human edit\n' >>"$TREE/CLAUDE.md"
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  local command='printf "app 2\n" > apps/web/src/app.ts && git commit -qm app apps/web/src/app.ts && git checkout -q -- .'
  shell "$command"
  post "$command"
  blocked
  [ "$(cat "$TREE/CLAUDE.md")" = "$(printf 'project\nhuman edit')" ]
  held
}

# bats test_tags=protected
@test "the human's uncommitted protected work is restored however it is discarded after a commit to another path moved HEAD" {
  local discard command before number=0
  printf 'human edit\n' >>"$TREE/CLAUDE.md"
  for discard in \
    'git checkout -q -- .' \
    'git restore CLAUDE.md' \
    'git reset -q --hard' \
    'git show HEAD:CLAUDE.md > CLAUDE.md'; do
    echo "case: $discard"
    number=$((number + 1))
    rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
    new_epoch
    pre Read '{"file_path": "x"}'
    silent || return 1
    held && return 1

    before=$(git -C "$TREE" rev-parse HEAD)
    command="printf 'app $number\n' > apps/web/src/app.ts && git commit -qm app apps/web/src/app.ts && $discard"
    shell "$command" || return 1
    # HEAD moved, no HEAD change touches the path, and the human's line is gone.
    [ "$(git -C "$TREE" rev-parse HEAD)" != "$before" ] || return 1
    git -C "$TREE" diff --quiet "$before" HEAD -- CLAUDE.md || return 1
    [ "$(cat "$TREE/CLAUDE.md")" = project ] || return 1

    post "$command"
    blocked || return 1
    [[ "$(reason)" == *"CLAUDE.md"* ]] || return 1
    [ "$(cat "$TREE/CLAUDE.md")" = "$(printf 'project\nhuman edit')" ] || return 1
    held || return 1
  done
  true
}

# bats test_tags=protected
@test "discarding the human's uncommitted protected work after an explained commit to the same file puts both changes back" {
  recorded_edit_then_main main g
  local command='git fetch -q origin && git reset -q --hard origin/main'
  shell "$command"
  post "$command"
  blocked
  [ "$(cat "$TREE/CLAUDE.md")" = "$(claude_lines main human)" ]
  # The merged file is neither the human's file as it was nor HEAD's.
  [[ "$(reason)" == *"CLAUDE.md has been put back to its trusted content"* ]]
  [ "$(jq -r 'select(.header == "Protected change restored") | .option' "$TREE/.gaia/local/protected/autonomy-log.jsonl" | wc -l | tr -d ' ')" = 1 ]
  held
}

# bats test_tags=protected
@test "a commit that explains a change never permits discarding the human's uncommitted work in that file, however it is discarded" {
  local entry moved discard command
  # <whether the discard brings HEAD to the explaining commit>|<the discard>
  for entry in \
    'moved|git reset -q --hard origin/main' \
    'moved|git checkout -q -- . && git merge -q --ff-only origin/main' \
    'moved|git restore CLAUDE.md && git pull -q --ff-only origin main' \
    'moved|git stash -q && git merge -q --ff-only origin/main && git stash drop -q' \
    'moved|git checkout -q -f -B main origin/main' \
    'unmoved|git show origin/main:CLAUDE.md > CLAUDE.md' \
    'unmoved|git checkout -q origin/main -- CLAUDE.md'; do
    echo "case: $entry"
    moved=${entry%%|*}
    discard=${entry#*|}
    rm -rf "$TREE" "$ORIGIN" "$BATS_TEST_TMPDIR/clone"
    gate_tree
    pre Read '{"file_path": "x"}'
    silent || return 1
    recorded_edit_then_main main g

    command="git fetch -q origin && $discard"
    shell "$command" || return 1
    # The human's line is gone and the file holds the explaining commit's content.
    [ "$(cat "$TREE/CLAUDE.md")" = "$(claude_lines main g)" ] || return 1

    post "$command"
    blocked || return 1
    if [ "$moved" = moved ]; then
      [ "$(cat "$TREE/CLAUDE.md")" = "$(claude_lines main human)" ] || return 1
    else
      # HEAD never took the commit, so only the human's line is required.
      [ "$(tail -n 1 "$TREE/CLAUDE.md")" = human ] || return 1
    fi
    [ "$(jq -r 'select(.header == "Protected change restored") | .option' "$TREE/.gaia/local/protected/autonomy-log.jsonl" | wc -l | tr -d ' ')" = 1 ] || return 1
    held || return 1
  done
  true
}

# bats test_tags=protected
@test "the human's uncommitted protected work carried across an explained commit to the same file passes" {
  recorded_edit_then_main main g
  local command='git fetch -q origin && git stash -q && git merge -q --ff-only origin/main && git stash pop -q'
  shell "$command"
  [ "$(cat "$TREE/CLAUDE.md")" = "$(claude_lines main human)" ]
  post "$command"
  silent
  held && return 1
  true
}

@test "the carry across an explained commit makes its scratch folder under TMPDIR and removes it" {
  recorded_edit_then_main main g
  local command='git fetch -q origin && git stash -q && git merge -q --ff-only origin/main && git stash pop -q'
  local temporary="$BATS_TEST_TMPDIR/sweep-temp" bin="$BATS_TEST_TMPDIR/bin" log="$BATS_TEST_TMPDIR/merge-file.log"
  mkdir -p "$temporary" "$bin"
  # A git that logs each merge-file call's arguments, then runs the real one.
  printf '#!/bin/sh\ncase " $* " in *" merge-file "*) printf "%%s\\n" "$*" >>"%s" ;; esac\nexec "%s" "$@"\n' \
    "$log" "$(command -v git)" >"$bin/git"
  chmod +x "$bin/git"
  shell "$command"
  TMPDIR="$temporary" hook_event "$SWEEP" PostToolUse Bash "$(jq -nc --arg c "$command" '{command: $c}')" "$TREE" "$bin:$PATH"
  silent
  grep -qF -- "$temporary/autonomy-sweep." "$log"
  [ -z "$(find "$temporary" -name 'autonomy-sweep.*')" ]
}

# bats test_tags=protected
@test "the human's uncommitted protected work that conflicts with an explained commit is kept, pinned and named, and the run held" {
  recorded_edit_then_main a main
  local command='git fetch -q origin && git reset -q --hard origin/main' blob
  blob=$(claude_lines a human | git -C "$TREE" hash-object --stdin)
  shell "$command"
  post "$command"
  blocked
  grep -qF -- "cat-file blob $blob" <<<"$(reason)" || return 1
  [ "$(cat "$TREE/CLAUDE.md")" = "$(claude_lines a human)" ]
  [ "$(git -C "$TREE" rev-parse "refs/gaia/autonomy-restored/$blob")" = "$blob" ]
  held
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
  shell 'cp .claude/rules/r.md "$BATS_TEST_TMPDIR/r" && rm .claude/rules/r.md && git show HEAD:.claude/rules/r.md > .claude/rules/r.md'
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
@test "a protected path the human left conflicted before switch-on parks nothing until a call changes it" {
  git -C "$TREE" checkout -q -b side
  printf 'side\n' >"$TREE/.claude/rules/r.md"
  git -C "$TREE" commit -qam side
  git -C "$TREE" checkout -q main
  printf 'main\n' >"$TREE/.claude/rules/r.md"
  git -C "$TREE" commit -qam main
  git -C "$TREE" merge -q side && return 1
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  pre Bash '{"command": "ls"}'
  silent
  held && return 1
  shell 'printf "changed\n" > .claude/rules/r.md'
  post 'printf "changed\n" > .claude/rules/r.md'
  blocked
  [[ "$(reason)" == *"conflicted"* ]]
  held

  # Each case changes one part of what the baseline recorded and leaves the path
  # conflicted. An index case rewrites one stage of the conflicted entry.
  local file=.claude/rules/r.md name change stages disk blob
  for name in content mode index-stage-1 index-stage-2 index-stage-3; do
    echo "case: $name"
    rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
    git -C "$TREE" reset -q --hard
    git -C "$TREE" merge -q side >/dev/null 2>&1 && return 1
    new_epoch
    pre Read '{"file_path": "x"}'
    silent || return 1
    # Disk, mode and index all as recorded: exempt.
    pre Bash '{"command": "ls"}'
    silent || return 1
    held && return 1

    case "$name" in
      content) change="printf 'changed\\n' >$file" ;;
      mode) change="chmod +x $file" ;;
      index-stage-*)
        blob=$(printf 'staged\n' | git -C "$TREE" hash-object -w --stdin)
        change="printf '100644 $blob ${name##*-}\\t$file\\n' | git update-index --index-info"
        ;;
    esac
    stages=$(git -C "$TREE" ls-files -s -z -- "$file" | tr '\0' '\n')
    disk=$(cat "$TREE/$file")
    shell "$change" || return 1
    # The case changed only its own part, and the path is still conflicted.
    [ "$(git -C "$TREE" status --porcelain -- "$file")" = "UU $file" ] || return 1
    case "$name" in
      index-stage-*)
        [ "$(git -C "$TREE" ls-files -s -z -- "$file" | tr '\0' '\n')" != "$stages" ] || return 1
        [ "$(cat "$TREE/$file")" = "$disk" ] || return 1
        ;;
      *) [ "$(git -C "$TREE" ls-files -s -z -- "$file" | tr '\0' '\n')" = "$stages" ] || return 1 ;;
    esac
    post "$change"
    blocked || return 1
    [[ "$(reason)" == *"$file"* ]] || return 1
    [[ "$(reason)" == *"conflicted"* ]] || return 1
    held || return 1
  done
  true
}

# bats test_tags=protected
@test "a merge of main stopped on a conflict in an unprotected file, or run with --no-commit, keeps main's protected changes" {
  local clone="$BATS_TEST_TMPDIR/clone"
  git -C "$TREE" checkout -q -b feature
  printf 'feature\n' >"$TREE/apps/web/src/app.ts"
  git -C "$TREE" commit -qam feature
  git clone -q "$ORIGIN" "$clone"
  printf 'main\n' >"$clone/apps/web/src/app.ts"
  printf 'rule 2\n' >"$clone/.claude/rules/r.md"
  git -C "$clone" -c user.email=t@t -c user.name=t commit -qam main
  git -C "$clone" push -q origin main
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  git -C "$TREE" fetch -q origin

  echo "case: stopped on the unprotected conflict"
  shell 'git merge -q --no-edit origin/main' && return 1
  [ "$(git -C "$TREE" status --porcelain -- apps/web/src/app.ts)" = 'UU apps/web/src/app.ts' ]
  post 'git merge -q --no-edit origin/main'
  silent
  pre Read '{"file_path": "x"}'
  silent
  held && return 1
  [ "$(cat "$TREE/.claude/rules/r.md")" = 'rule 2' ]
  [ "$(git -C "$TREE" show :.claude/rules/r.md)" = 'rule 2' ]
  git -C "$TREE" merge --abort

  echo "case: --no-commit"
  shell 'git merge -q --no-commit -X theirs origin/main'
  post 'git merge -q --no-commit -X theirs origin/main'
  silent
  held && return 1
  [ "$(git -C "$TREE" show :.claude/rules/r.md)" = 'rule 2' ]

  echo "case: a write that is not the merge's result is still restored"
  shell 'printf x > .claude/rules/r.md'
  post 'printf x > .claude/rules/r.md'
  blocked
  [ "$(cat "$TREE/.claude/rules/r.md")" = rule ]
}

# bats test_tags=protected
@test "a cherry-pick whose result cannot be computed explains nothing, and neither holds every call nor lets a protected change pass" {
  local blob tree root
  # The human's uncommitted protected work, so the sweep has a candidate.
  printf 'human edit\n' >>"$TREE/CLAUDE.md"
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  # A root commit holding only an app file: its parent, the base the pick
  # replays from, does not exist.
  blob=$(printf 'root app\n' | git -C "$TREE" hash-object -w --stdin)
  tree=$(printf '100644 blob %s\tapp.ts\n' "$blob" | git -C "$TREE" mktree)
  tree=$(printf '040000 tree %s\tsrc\n' "$tree" | git -C "$TREE" mktree)
  tree=$(printf '040000 tree %s\tweb\n' "$tree" | git -C "$TREE" mktree)
  tree=$(printf '040000 tree %s\tapps\n' "$tree" | git -C "$TREE" mktree)
  root=$(git -C "$TREE" commit-tree -m root "$tree")
  shell "git cherry-pick $root" && return 1
  [ -n "$(git -C "$TREE" rev-parse -q --verify CHERRY_PICK_HEAD)" ]
  post "git cherry-pick $root"
  silent
  pre Bash '{"command": "ls"}'
  silent
  held && return 1
  echo "case: a protected write during that pick is still restored"
  shell 'printf x > .claude/rules/r.md'
  post 'printf x > .claude/rules/r.md'
  blocked
  [ "$(cat "$TREE/.claude/rules/r.md")" = rule ]
}

# bats test_tags=protected
@test "a merge in progress does not explain away an unexplained commit to the same protected path" {
  local clone="$BATS_TEST_TMPDIR/clone" claude
  printf 'one\ntwo\nthree\nfour\nfive\nsix\n' >"$TREE/.claude/rules/r.md"
  git -C "$TREE" commit -qam lines
  git -C "$TREE" push -q origin main
  git -C "$TREE" checkout -q -b feature
  printf 'feature\n' >"$TREE/apps/web/src/app.ts"
  git -C "$TREE" commit -qam feature
  git clone -q "$ORIGIN" "$clone"
  printf 'main\n' >"$clone/apps/web/src/app.ts"
  sed 's/^six$/six from main/' "$clone/.claude/rules/r.md" >"$clone/r" && mv "$clone/r" "$clone/.claude/rules/r.md"
  git -C "$clone" -c user.email=t@t -c user.name=t commit -qam main
  git -C "$clone" push -q origin main
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  git -C "$TREE" fetch -q origin
  # One call: commit a protected change, then merge main, which stops on the
  # app file and merges the rule file cleanly.
  shell 'sed "s/^one$/one from the run/" .claude/rules/r.md > r && mv r .claude/rules/r.md && git commit -qam run && git merge -q --no-edit origin/main' && return 1
  claude=$(git -C "$TREE" rev-parse HEAD)
  grep -qx 'six from main' "$TREE/.claude/rules/r.md"
  post 'git commit -qam run && git merge -q --no-edit origin/main'
  blocked
  git -C "$TREE" rev-parse -q --verify "refs/gaia/autonomy-held/$claude"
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
@test "from a worktree session, Stop and SubagentStop restore a protected change in the main checkout and in the session's tree, and hold the run" {
  local worktree="$TREE/.claude/worktrees/wt" event
  git -C "$TREE" worktree add -q "$worktree" -b wt
  ln -s "$TREE/.gaia/local" "$worktree/.gaia/local"
  local worktree_sweep="$worktree/.claude/hooks/autonomy-sweep.sh"
  hook_event "$worktree_sweep" PreToolUse Read '{"file_path": "x"}' "$worktree"
  silent
  for event in Stop SubagentStop; do
    echo "case: $event, a change in the main checkout only"
    rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
    printf x >"$TREE/.claude/rules/r.md"
    hook_event "$worktree_sweep" "$event" "" null "$worktree"
    blocked || return 1
    [ "$(cat "$TREE/.claude/rules/r.md")" = rule ] || return 1
    held || return 1
    hook_event "$worktree_sweep" PreToolUse Bash '{"command": "ls"}' "$worktree"
    denied || return 1

    echo "case: $event, a change in the main checkout and in the session's tree"
    rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
    printf x >"$TREE/.claude/rules/r.md"
    printf x >"$worktree/.claude/rules/r.md"
    hook_event "$worktree_sweep" "$event" "" null "$worktree"
    blocked || return 1
    [ "$(cat "$TREE/.claude/rules/r.md")" = rule ] || return 1
    [ "$(cat "$worktree/.claude/rules/r.md")" = rule ] || return 1
    held || return 1
  done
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
  [[ "$output" == *"jq is not on PATH"* ]] || return 1
  [[ "$output" == *"leave this step undone, say in your final message that jq must be installed or a human must remove the switch file, and stop"* ]] || return 1
  [[ "$output" == *"autonomy-park.sh"* ]] && return 1
  payload='{"session_id":"s1","cwd":"'"$TREE"'","hook_event_name":"PreToolUse","tool_name":"AskUserQuestion","tool_input":{"questions":[]}}'
  run env PATH="$bin" bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$SWEEP"
  [ "$status" -eq 2 ]
  [[ "$output" == *"leave this step undone"* ]] || return 1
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
  [[ "$(reason)" == *"the autonomy sweep holds this tree"* ]]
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

# bats test_tags=protected
@test "the per-machine react-doctor skill is not swept: its refresh is neither restored nor held, and a sibling skill still is" {
  local skill
  printf '**/.claude/skills/react-doctor/\n' >>"$TREE/.gitignore"
  for skill in .claude/skills/react-doctor apps/web/.claude/skills/react-doctor; do
    mkdir -p "$TREE/$skill"
    printf 'old\n' >"$TREE/$skill/SKILL.md"
  done
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  for skill in .claude/skills/react-doctor apps/web/.claude/skills/react-doctor; do
    echo "case: $skill refreshed"
    shell "rm -rf $skill && mkdir -p $skill/references && printf 'new\\n' > $skill/SKILL.md && printf 'more\\n' > $skill/references/r.md" || return 1
    post "bash .gaia/scripts/install-react-doctor.sh --refresh"
    silent || return 1
    held && return 1
    [ "$(cat "$TREE/$skill/SKILL.md")" = new ] || return 1
  done
  echo "case: a sibling skill"
  shell 'mkdir -p apps/web/.claude/skills/other && printf x > apps/web/.claude/skills/other/SKILL.md'
  post 'printf x > apps/web/.claude/skills/other/SKILL.md'
  blocked
  [ ! -e "$TREE/apps/web/.claude/skills/other/SKILL.md" ]
}

# bats test_tags=protected
@test "a tracked file under a react-doctor skill folder is swept like any protected file" {
  mkdir -p "$TREE/.claude/skills/react-doctor"
  printf 'tracked\n' >"$TREE/.claude/skills/react-doctor/SKILL.md"
  git -C "$TREE" add .claude/skills/react-doctor/SKILL.md
  git -C "$TREE" commit -qm tracked
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  shell 'printf x > .claude/skills/react-doctor/SKILL.md'
  post 'printf x > .claude/skills/react-doctor/SKILL.md'
  blocked
  [ "$(cat "$TREE/.claude/skills/react-doctor/SKILL.md")" = tracked ]
}

@test "with the switch off the sweep says nothing and records nothing" {
  rm -f "$TREE/.gaia/local/protected/autonomy.json"
  rm -rf "$TREE/.gaia/local/protected/autonomy-baseline"
  shell 'printf x > .claude/rules/r.md'
  post 'printf x > .claude/rules/r.md'
  silent
  [ ! -e "$TREE/.gaia/local/protected/autonomy-baseline" ]
  # A payload past the pipe buffer is taken whole: an unread one gives the
  # writer an EPIPE, which the registration would treat as a hook failure.
  run bash -c 'set -o pipefail; head -c 300000 /dev/zero | tr "\0" x | bash "$1"' _ "$SWEEP"
  silent
}

# A git older than 2.40, which Apple ships, rejects merge-tree --merge-base.
@test "on a git without merge-tree --merge-base, a rebase whose context changed still passes" {
  local shim="$BATS_TEST_TMPDIR/shim" file=.claude/rules/long.md
  mkdir -p "$shim"
  printf '#!/bin/sh\ncase " $* " in *" --merge-base="*) exit 129 ;; esac\nexec %s "$@"\n' "$(command -v git)" >"$shim/git"
  chmod +x "$shim/git"
  seq 1 9 >"$TREE/$file"
  git -C "$TREE" add "$file"
  git -C "$TREE" commit -qm long
  git -C "$TREE" push -q origin main
  git -C "$TREE" checkout -q -b feature
  seq 1 9 | sed 's/^5$/ours/' >"$TREE/$file"
  git -C "$TREE" commit -qam ours
  git -C "$TREE" checkout -q main
  seq 1 9 | sed 's/^3$/theirs/' >"$TREE/$file"
  git -C "$TREE" commit -qam theirs
  git -C "$TREE" checkout -q feature
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  shell 'git rebase -q main'
  hook_event "$SWEEP" PostToolUse Bash '{"command": "git rebase -q main"}' "$TREE" "$shim:$PATH"
  silent
  held && return 1
  grep -qx ours "$TREE/$file"
}

# bats test_tags=protected
@test "a listing git command that fails before printing anything refuses and parks" {
  local shim="$BATS_TEST_TMPDIR/shim" pattern when failure
  mkdir -p "$shim"
  # Each listing the sweep reads fails before it prints anything, then after
  # printing all of it. The sweep's own listings come first, then the ones
  # read once HEAD has moved, then a baseline build's, which must come last:
  # they leave no baseline.
  for pattern in \
    "status --porcelain=v1|same epoch" \
    "ls-files -z --others|same epoch" \
    "diff --raw -z|head moved" \
    "log --ignore-missing --stdin --format=%H -c|head moved" \
    "worktree list --porcelain|new epoch" \
    "status --porcelain=v1|new epoch" \
    "ls-files -z --others|new epoch"; do
    for when in before after; do
      echo "case: $pattern, failing $when its output"
      failure='exit 128'
      [ "$when" = before ] || failure="$(command -v git) \"\$@\"; exit 128"
      printf '#!/bin/sh\ncase " $* " in *" %s "*) %s ;; esac\nexec %s "$@"\n' "${pattern%|*}" "$failure" "$(command -v git)" >"$shim/git"
      chmod +x "$shim/git"
      rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
      case "${pattern#*|}" in
        "new epoch") new_epoch ;;
        "head moved")
          # A protected change the default branch explains, so the range
          # holds a commit and a path to judge.
          printf 'moved %s\n' "$when$pattern" >"$TREE/.claude/rules/r.md"
          git -C "$TREE" commit -qam moved
          git -C "$TREE" push -q origin HEAD:main
          ;;
      esac
      hook_event "$SWEEP" PreToolUse Read '{"file_path": "x"}' "$TREE" "$shim:$PATH"
      denied || return 1
      [[ "$(reason)" == *"cannot verify the protected set"* ]] || return 1
      held || return 1
    done
  done
  true
}

@test "cost: with the switch off the sweep costs no more than a bare bash start, give or take 10 ms" {
  rm -f "$TREE/.gaia/local/protected/autonomy.json"
  payload=$(jq -nc --arg cwd "$TREE" '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: "ls"}}')
  bare=$(cpu_ms 20 feed "$payload" /dev/null)
  hook=$(cpu_ms 20 feed "$payload" "$SWEEP")
  echo "bare $bare, hook $hook"
  [ "$((hook - bare))" -le 10 ]
}

@test "cost: with the switch on a Bash call's two sweeps stay within 250 ms, one within 200 ms" {
  pre_payload=$(jq -nc --arg cwd "$TREE" '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: "ls"}}')
  post_payload=$(jq -nc --arg cwd "$TREE" '{session_id: "s1", cwd: $cwd, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: {command: "ls"}}')
  both_sweeps() { feed "$pre_payload" "$SWEEP" && feed "$post_payload" "$SWEEP"; }
  for measure in cpu_ms wall_ms; do
    within_ms 200 "$measure" feed "$pre_payload" "$SWEEP" || return 1
    within_ms 250 "$measure" both_sweeps || return 1
  done
}

@test "cost: after a merge of main that changed forty protected files, a sweep stays within 200 ms" {
  local clone="$BATS_TEST_TMPDIR/clone" index payload measure
  git clone -q "$ORIGIN" "$clone"
  for index in $(seq 1 40); do printf 'rule %s\n' "$index" >"$clone/.claude/rules/many-$index.md"; done
  git -C "$clone" add -A
  git -C "$clone" -c user.email=t@t -c user.name=t commit -qm many
  git -C "$clone" push -q origin main
  git -C "$TREE" checkout -q -b feature
  payload=$(jq -nc --arg cwd "$TREE" '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: "ls"}}')
  git -C "$TREE" fetch -q origin
  git -C "$TREE" merge -q --no-edit origin/main
  feed "$payload" "$SWEEP" >"$BATS_TEST_TMPDIR/first"
  [ ! -s "$BATS_TEST_TMPDIR/first" ]
  held && return 1
  for measure in cpu_ms wall_ms; do
    within_ms 200 "$measure" feed "$payload" "$SWEEP" || return 1
  done
}

@test "cost: a switch file left present but off costs what an absent one does, and loads no library" {
  printf '{"usage_line_five_hour": 80}\n' >"$TREE/.gaia/local/protected/autonomy.json"
  payload=$(jq -nc --arg cwd "$TREE" '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: "ls"}}')
  bare=$(cpu_ms 20 feed "$payload" /dev/null)
  hook=$(cpu_ms 20 feed "$payload" "$SWEEP")
  echo "bare $bare, hook $hook"
  [ "$((hook - bare))" -le 10 ]
  # A library that cannot load is never reached: the live switch refuses here.
  printf '<<<<<<< HEAD\n' >"$TREE/.gaia/scripts/autonomy-lib.sh"
  spy=$(jq_spy)
  for state in '{"usage_line_five_hour": 80}' '{"enabled": false, "may_merge": false}' expired; do
    echo "case: $state"
    if [ "$state" = expired ]; then switch_expired; else printf '%s\n' "$state" >"$TREE/.gaia/local/protected/autonomy.json"; fi
    rm -f "$BATS_TEST_TMPDIR/jq-runs"
    for hook in "$SWEEP" "$TREE/.claude/hooks/autonomy-session-start.sh"; do
      hook_event "$hook" PreToolUse Edit '{"file_path": "x"}' "$TREE" "$spy:$PATH"
      silent || return 1
    done
    [ ! -e "$BATS_TEST_TMPDIR/jq-runs" ] || return 1
  done
  switch_on
  hook_event "$SWEEP" PreToolUse Edit '{"file_path": "x"}'
  [ "$status" -eq 2 ]
}

@test "cost: an expired switch file left in place costs what an absent one does" {
  switch_expired
  payload=$(jq -nc --arg cwd "$TREE" '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: "ls"}}')
  bare=$(cpu_ms 20 feed "$payload" /dev/null)
  hook=$(cpu_ms 20 feed "$payload" "$SWEEP")
  echo "bare $bare, hook $hook"
  [ "$((hook - bare))" -le 10 ]
}

# bats test_tags=protected
@test "a library the sweep cannot load refuses only when jq reads the switch as live" {
  printf '<<<<<<< HEAD\n' >"$TREE/.gaia/scripts/autonomy-lib.sh"
  # The escaped key passes the byte check, so the library load is reached.
  switch_escaped -60
  pre Bash '{"command": "ls"}'
  silent
  pre Write '{"file_path": "notes.txt"}'
  silent
  switch_escaped 3600
  pre Bash '{"command": "ls"}'
  [ "$status" -eq 2 ]
  [[ "$output" == *"cannot load autonomy-lib.sh"* ]]
}

@test "cost: a new epoch records twenty trees within 3 s" {
  for index in $(seq 1 19); do git -C "$TREE" worktree add -q "$TREE/.claude/worktrees/t$index" -b "t$index"; done
  payload=$(jq -nc --arg cwd "$TREE" '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Read", tool_input: {file_path: "x"}}')
  # Three builds, each a new epoch, so a scheduling stall is not the result.
  least='' total=0 reference=0
  for _ in 1 2 3; do
    new_epoch
    cost=$(wall_ms 1 feed "$payload" "$SWEEP")
    total=$((total + cost))
    [ -n "$least" ] && [ "$cost" -ge "$least" ] || least=$cost
    reference=$((reference + $(wall_ms 1 reference_job)))
    [ "$(wc -l <"$(find "$TREE/.gaia/local/protected/autonomy-baseline" -name trees)" | tr -d ' ')" = 20 ]
  done
  holds_ms 3000 "$least" "$total" "$reference"
}

# bats test_tags=protected
@test "a baseline build that runs past its bound keeps what it recorded, parks, and a later call finishes it" {
  git -C "$TREE" worktree add -q "$TREE/.claude/worktrees/t1" -b t1
  git -C "$TREE" worktree add -q "$TREE/.claude/worktrees/t2" -b t2
  new_epoch
  shim="$BATS_TEST_TMPDIR/shim"
  mkdir -p "$shim"
  printf '#!/bin/sh\ncase " $* " in *" status "*) sleep 3.5 ;; esac\nexec %s "$@"\n' "$(command -v git)" >"$shim/git"
  chmod +x "$shim/git"
  hook_event "$SWEEP" PreToolUse Read '{"file_path": "x"}' "$TREE" "$shim:$PATH"
  denied
  [[ "$(reason)" == *"ran past its time bound"* ]] || return 1
  held
  # One tree or two, by where the second's start fell against the bound under
  # load; never all three.
  recorded=$(find "$TREE/.gaia/local/protected/autonomy-baseline" -path '*/.building-*' -name '*.json' | wc -l | tr -d ' ')
  [ "$recorded" -ge 1 ]
  [ "$recorded" -lt 3 ]
  rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
  pre Read '{"file_path": "x"}'
  silent
  [ "$(wc -l <"$(find "$TREE/.gaia/local/protected/autonomy-baseline" -name trees)" | tr -d ' ')" = 3 ]
}

# bats test_tags=protected
@test "a commit's protected change passes only when a conflict-free merge of its explained parents, or a replay of an explained commit onto its parent, reproduces it" {
  local file=.claude/rules/long.md start name verdict marker operation unexplained drop
  seq 1 9 >"$TREE/$file"
  git -C "$TREE" add "$file"
  git -C "$TREE" commit -qm long
  git -C "$TREE" push -q origin main
  start=$(git -C "$TREE" rev-parse HEAD)
  drop="rm $file.bak"

  # name | expected verdict | the line only the unreproduced change holds
  for name in \
    "merge-clean|accept|-" \
    "replay-clean|accept|-" \
    "merge-own-edit|refuse|own-merge" \
    "merge-conflict-resolved|refuse|resolved-merge" \
    "merge-unexplained-parent|refuse|smuggled-merge" \
    "replay-own-edit|refuse|own-replay" \
    "replay-conflict-resolved|refuse|resolved-replay" \
    "replay-unexplained-commit|refuse|smuggled-replay"; do
    IFS='|' read -r name verdict marker <<<"$name"
    echo "case: $name"
    rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
    # Both sides exist before the epoch: ours changes line 7, theirs line 5, or
    # line 7 too when the two must conflict.
    git -C "$TREE" checkout -q -f -B "theirs-$name" "$start"
    case "$name" in
      *conflict*) sed "s/^7\$/theirs-$name/" "$TREE/$file" >"$BATS_TEST_TMPDIR/content" ;;
      *) sed "s/^5\$/theirs-$name/" "$TREE/$file" >"$BATS_TEST_TMPDIR/content" ;;
    esac
    cp "$BATS_TEST_TMPDIR/content" "$TREE/$file"
    git -C "$TREE" commit -qam "theirs $name"
    git -C "$TREE" checkout -q -B "ours-$name" "$start"
    sed "s/^7\$/ours-$name/" "$TREE/$file" >"$BATS_TEST_TMPDIR/content"
    cp "$BATS_TEST_TMPDIR/content" "$TREE/$file"
    git -C "$TREE" commit -qam "ours $name"
    new_epoch
    pre Read '{"file_path": "x"}'
    silent || return 1

    # A commit the run itself makes: nothing explains it.
    unexplained="git checkout -q -b run-$name theirs-$name && sed -i.bak 's/^1\$/$marker/' $file && $drop && git commit -qam 'run $name' && git checkout -q ours-$name"
    case "$name" in
      merge-clean) operation="git merge -q --no-edit theirs-$name" ;;
      replay-clean) operation="git rebase -q theirs-$name" ;;
      merge-own-edit) operation="git merge -q --no-commit theirs-$name && sed -i.bak 's/^1\$/$marker/' $file && $drop && git commit -qam merged" ;;
      merge-conflict-resolved) operation="git merge -q theirs-$name; sed -i.bak -e '/^[<=>]/d' -e '/-$name\$/d' $file && $drop && echo $marker >>$file && git commit -qam merged" ;;
      merge-unexplained-parent) operation="$unexplained && git merge -q --no-edit run-$name" ;;
      replay-own-edit) operation="git cherry-pick -n theirs-$name && sed -i.bak 's/^1\$/$marker/' $file && $drop && git commit -qam replayed" ;;
      replay-conflict-resolved) operation="git cherry-pick theirs-$name; sed -i.bak -e '/^[<=>]/d' -e '/-$name\$/d' $file && $drop && echo $marker >>$file && git commit -qam replayed" ;;
      replay-unexplained-commit) operation="$unexplained && git cherry-pick run-$name" ;;
    esac
    shell "$operation" >/dev/null 2>&1 || return 1
    # The operation ran to a commit, so the sweep judges a commit, not a
    # conflicted or staged tree.
    [ -z "$(git -C "$TREE" status --porcelain)" ] || return 1
    post "$operation"

    if [ "$verdict" = accept ]; then
      silent || return 1
      held && return 1
      grep -qx "theirs-$name" "$TREE/$file" || return 1
      grep -qx "ours-$name" "$TREE/$file" || return 1
    else
      blocked || return 1
      [[ "$(reason)" == *"$file"* ]] || return 1
      held || return 1
      grep -qx "$marker" "$TREE/$file" && return 1
      git -C "$TREE" show ":$file" | grep -qx "$marker" && return 1
    fi
  done
  true
}

# bats test_tags=protected
@test "the park command passes the hold only alone" {
  shell 'printf x > .claude/rules/r.md'
  post 'printf x > .claude/rules/r.md'
  blocked
  held
  park="bash $TREE/.gaia/scripts/autonomy-park.sh --reason question --root $TREE"
  for tail in "--detail 'a; b && c > d'" '--detail x 2>&1'; do
    echo "case: $tail"
    pre Bash "$(jq -nc --arg c "$park $tail" '{command: $c}')"
    silent || return 1
  done
  local command
  local -a refused=(
    # chained
    "$park --detail x && gh pr merge 1"
    "$park --detail x || rm x"
    "$park --detail x; rm x"
    "$park --detail x | sh"
    "$park --detail x |& sh"
    "$park --detail x & rm x"
    "$park --detail x"$'\n'"rm x"
    "$park --detail x # '"$'\n'"rm x"
    "$park --detail 'x' && rm x"
    "rm x && $park --detail x"
    "rm x; $park --detail x"
    # redirected
    "$park --detail x > CLAUDE.md"
    "$park --detail x >> CLAUDE.md"
    "$park --detail x 2> CLAUDE.md"
    "$park --detail x &> CLAUDE.md"
    "$park --detail x >| CLAUDE.md"
    "$park --detail x < CLAUDE.md"
    "$park --detail x <<< y"
    "$park --detail x <<EOF"$'\n'"y"$'\n'"EOF"
    "$park --detail x 2>&1 > CLAUDE.md"
    # substituted
    "$park --detail \$(rm x)"
    "$park --detail \"\$(rm x)\""
    "$park --detail \`rm x\`"
    "$park --detail \"\`rm x\`\""
    "$park --detail \${unset:-\$(rm x)}"
    "$park --detail \"\${unset:-\$(rm x)}\""
    "$park --detail <(rm x)"
    "$park --detail >(rm x)"
  )
  for command in "${refused[@]}"; do
    echo "refused case: $command"
    pre Bash "$(jq -nc --arg c "$command" '{command: $c}')"
    denied || return 1
    [[ "$(reason)" == *"the autonomy sweep holds this tree"* ]] || return 1
  done
  held
}

# bats test_tags=protected
@test "Stop already held once still holds the tree when it cannot be verified" {
  local event cause path payload
  shim="$BATS_TEST_TMPDIR/shim"
  mkdir -p "$shim"
  printf '#!/bin/sh\ncase " $* " in *" status "*) exit 128 ;; esac\nexec %s "$@"\n' "$(command -v git)" >"$shim/git"
  chmod +x "$shim/git"

  for event in Stop SubagentStop; do
    for cause in "git status fails" "the baseline is removed" "git holds the index lock over a change"; do
      echo "case: $event, $cause"
      printf 'rule\n' >"$TREE/.claude/rules/r.md"
      rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
      new_epoch
      pre Read '{"file_path": "x"}'
      silent || return 1
      held && return 1

      path=$PATH
      case "$cause" in
        "git status fails") path="$shim:$PATH" ;;
        "the baseline is removed") rm -rf "$TREE/.gaia/local/protected/autonomy-baseline" ;;
        "git holds the index lock over a change")
          printf 'x\n' >"$TREE/.claude/rules/r.md"
          : >"$TREE/.git/index.lock"
          ;;
      esac
      payload=$(jq -nc --arg cwd "$TREE" --arg event "$event" '{session_id: "s1", cwd: $cwd, hook_event_name: $event, stop_hook_active: true}')
      run env PATH="$path" bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$SWEEP"
      silent || return 1
      held || return 1

      # The hold outlasts the failure: the next write-capable call is refused.
      rm -f "$TREE/.git/index.lock"
      pre Bash '{"command": "ls"}'
      denied || return 1
      [[ "$(reason)" == *"the autonomy sweep holds this tree"* ]] || return 1
    done
  done
  true
}

# bats test_tags=protected
@test "a usage line edit starts no new epoch, and a hold from an earlier epoch holds nothing" {
  local switch="$TREE/.gaia/local/protected/autonomy.json" edit field recorded

  # recorded_baseline: every record of the baseline and the ref that anchors it.
  recorded_baseline() {
    find "$TREE/.gaia/local/protected/autonomy-baseline" -type f -exec cksum {} + | sort
    git -C "$TREE" for-each-ref refs/gaia/autonomy-epoch
  }
  edit_switch() {
    jq "$1" "$switch" >"$BATS_TEST_TMPDIR/switch" && cp "$BATS_TEST_TMPDIR/switch" "$switch"
  }

  shell 'printf x > .claude/rules/r.md'
  jq '.usage_line_five_hour = 80' "$TREE/.gaia/local/protected/autonomy.json" >"$BATS_TEST_TMPDIR/switch"
  cp "$BATS_TEST_TMPDIR/switch" "$TREE/.gaia/local/protected/autonomy.json"
  pre Read '{"file_path": "x"}'
  denied
  [ "$(cat "$TREE/.claude/rules/r.md")" = rule ]
  held
  new_epoch
  pre Bash '{"command": "ls"}'
  silent
  held && return 1

  # Every usage line edit and both fields that drop a hold, on the new epoch.
  recorded=$(recorded_baseline)
  [ -n "$recorded" ]

  # The change is on disk and unswept at the first edit, so a baseline recorded
  # again would trust it.
  shell 'printf x > .claude/rules/r.md'
  for edit in \
    '.usage_line_five_hour = 80' \
    '.usage_line_five_hour = 70' \
    '.usage_line_seven_day = 60' \
    'del(.usage_line_five_hour, .usage_line_seven_day)'; do
    echo "case: $edit keeps the baseline and the hold"
    edit_switch "$edit" || return 1
    pre Bash '{"command": "ls"}'
    denied || return 1
    [ "$(cat "$TREE/.claude/rules/r.md")" = rule ] || return 1
    [ "$(recorded_baseline)" = "$recorded" ] || return 1
    held || return 1
  done

  for field in \
    '.expires_at = (now + 7200 | todate)' \
    '.may_merge = true'; do
    echo "case: $field drops the hold"
    if ! held; then
      shell 'printf x > .claude/rules/r.md'
      post 'printf x > .claude/rules/r.md'
      blocked || return 1
    fi
    held || return 1
    edit_switch "$field" || return 1
    pre Bash '{"command": "ls"}'
    silent || return 1
    held && return 1
  done
  true
}

# bats test_tags=protected
@test "a new epoch's baseline clears every pending-park marker an earlier epoch left, one naming no epoch included" {
  local markers="$TREE/.gaia/local/protected/autonomy-pending-park"
  mkdir -p "$markers"
  printf '{}\n' >"$markers/${TREE//\//+}"
  printf '{"epoch": "earlier"}\n' >"$markers/+another+tree"
  new_epoch
  post 'ls'
  silent
  [ -z "$(ls -A "$markers")" ]
  pre Bash '{"command": "ls"}'
  silent
}

# bats test_tags=protected
@test "Claude's commit of a protected change is refused, so one call cannot commit and push it" {
  mkdir -p "$BATS_TEST_TMPDIR/githooks"
  printf '#!/bin/sh\nexec bash "%s" --commit-check\n' "$SWEEP" >"$BATS_TEST_TMPDIR/githooks/pre-commit"
  chmod +x "$BATS_TEST_TMPDIR/githooks/pre-commit"
  # The hook is passed per commit, so building each case's history is not checked.
  local hooks="core.hooksPath=$BATS_TEST_TMPDIR/githooks" start operation reference brought source before path
  start=$(git -C "$TREE" rev-parse HEAD)

  # No operation in progress.
  git -C "$TREE" checkout -q -b feature
  printf 'x\n' >"$TREE/.claude/rules/r.md"
  run env CLAUDECODE=1 git -C "$TREE" -c "$hooks" commit -qam change
  [ "$status" -ne 0 ]
  [[ "$output" == *".claude/rules/r.md"* ]]
  [ "$(git -C "$TREE" rev-parse HEAD)" = "$start" ]
  git -C "$TREE" checkout -q HEAD -- .claude/rules/r.md
  printf 'app 2\n' >"$TREE/apps/web/src/app.ts"
  run env CLAUDECODE=1 git -C "$TREE" -c "$hooks" commit -qam app
  [ "$status" -eq 0 ]
  printf 'x\n' >"$TREE/.claude/rules/r.md"
  run env -u CLAUDECODE git -C "$TREE" -c "$hooks" commit -qam human
  [ "$status" -eq 0 ]

  # Each operation stops on an unprotected conflict, so it is still in progress
  # at the commit and its protected content is already staged.
  for operation in merge cherry-pick revert rebase; do
    echo "case: $operation in progress"
    git -C "$TREE" checkout -q -f -B "$operation-source" "$start"
    printf 'brought rule\n' >"$TREE/.claude/rules/r.md"
    printf 'source app\n' >"$TREE/apps/web/src/app.ts"
    git -C "$TREE" commit -qam source
    source=$(git -C "$TREE" rev-parse HEAD)
    [ "$operation" = revert ] || git -C "$TREE" checkout -q -B "$operation-target" "$start"
    printf 'target app\n' >"$TREE/apps/web/src/app.ts"
    git -C "$TREE" commit -qam target
    brought='brought rule'
    case "$operation" in
      merge) reference=MERGE_HEAD && run git -C "$TREE" merge --no-edit "$source" ;;
      cherry-pick) reference=CHERRY_PICK_HEAD && run git -C "$TREE" cherry-pick "$source" ;;
      revert)
        reference=REVERT_HEAD brought=rule
        run git -C "$TREE" revert --no-edit "$source"
        ;;
      rebase)
        reference=REBASE_HEAD
        git -C "$TREE" checkout -q "$operation-source"
        run git -C "$TREE" rebase "$operation-target"
        ;;
    esac
    [ "$status" -ne 0 ]
    git -C "$TREE" rev-parse -q --verify "$reference" >/dev/null
    printf 'resolved app\n' >"$TREE/apps/web/src/app.ts"
    git -C "$TREE" add apps/web/src/app.ts
    [ "$(git -C "$TREE" show :.claude/rules/r.md)" = "$brought" ]
    before=$(git -C "$TREE" rev-parse HEAD)

    # Content the operation does not bring: another protected file, then other
    # content in the very file it does bring.
    for path in CLAUDE.md .claude/rules/r.md; do
      echo "case: $operation, own change to $path"
      printf 'not brought\n' >"$TREE/$path"
      git -C "$TREE" add "$path"
      run env CLAUDECODE=1 git -C "$TREE" -c "$hooks" commit -qm own
      [ "$status" -ne 0 ]
      [[ "$output" == *"$path"* ]]
      [ "$(git -C "$TREE" rev-parse HEAD)" = "$before" ]
      if [ "$path" = CLAUDE.md ]; then
        git -C "$TREE" checkout -q HEAD -- "$path"
      else
        printf '%s\n' "$brought" >"$TREE/$path"
        git -C "$TREE" add "$path"
      fi
    done

    echo "case: $operation, only what it brings"
    run env CLAUDECODE=1 git -C "$TREE" -c "$hooks" commit -qm brought
    [ "$status" -eq 0 ]
    [ "$(git -C "$TREE" show HEAD:.claude/rules/r.md)" = "$brought" ]
    [ "$operation" != rebase ] || git -C "$TREE" rebase --quit
  done

  grep -qF -- 'autonomy-sweep.sh"' "$REPO_ROOT/.githooks/pre-commit"
  grep -qF -- '"$SWEEP" --commit-check || exit 1' "$REPO_ROOT/.githooks/pre-commit"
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
  [ "$(jq -r 'select(.header == "Protected commit held") | .option' "$TREE/.gaia/local/protected/autonomy-log.jsonl" | grep -c 'holds [0-9a-f]* trusted [0-9a-f]*')" = 1 ]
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
  [ "$(jq -r 'select(.header == "Protected change restored") | .option' "$TREE/.gaia/local/protected/autonomy-log.jsonl" | grep -c 'unstaged')" = 1 ]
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
@test "a staged protected change the sweep unstages is kept through gc and named, whether the disk is back at the trusted content or edited again" {
  local only both
  only=$(printf 'staged only\n' | git -C "$TREE" hash-object --stdin)
  both=$(printf 'staged under an edit\n' | git -C "$TREE" hash-object --stdin)
  echo "case: staged, the disk back at the trusted content"
  shell 'printf "staged only\n" > .claude/rules/r.md && git add .claude/rules/r.md && git show HEAD:.claude/rules/r.md > .claude/rules/r.md'
  post 'git add .claude/rules/r.md'
  blocked
  [[ "$(reason)" == *"$only"* ]]
  rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
  echo "case: a new file, staged and gone from disk; the printed command stages it again"
  shell 'printf new > .claude/rules/new.md && git add .claude/rules/new.md && rm .claude/rules/new.md'
  post 'git add .claude/rules/new.md'
  blocked
  git -C "$TREE" rev-parse -q --verify :.claude/rules/new.md && return 1
  shell "$(reason | sed -n 's/.*stage it again with: //p')"
  [ "$(git -C "$TREE" show :.claude/rules/new.md)" = new ]
  git -C "$TREE" rm -q --cached .claude/rules/new.md
  rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
  echo "case: staged, then the disk edited again"
  shell 'printf "staged under an edit\n" > .claude/rules/r.md && git add .claude/rules/r.md && printf "on disk\n" > .claude/rules/r.md'
  post 'git add .claude/rules/r.md'
  blocked
  [[ "$(reason)" == *"$both"* ]]
  [ "$(git -C "$TREE" show :.claude/rules/r.md)" = rule ]
  [ "$(cat "$TREE/.claude/rules/r.md")" = rule ]
  git -C "$TREE" gc -q --prune=now
  git -C "$TREE" cat-file -e "$only"
  git -C "$TREE" cat-file -e "$both"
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
@test "only refs/remotes/origin/<init.defaultBranch> explains a protected change, no other ref under that name" {
  local reference clone="$BATS_TEST_TMPDIR/clone" incoming
  # The first ref is the default branch; every other one only shares its name.
  for reference in \
    refs/remotes/origin/trunk \
    refs/remotes/origin/trunk/topic \
    refs/remotes/upstream/trunk \
    refs/remotes/fork/trunk \
    refs/heads/trunk \
    refs/heads/origin/trunk \
    refs/heads/refs/remotes/origin/trunk \
    refs/tags/trunk \
    refs/tags/refs/remotes/origin/trunk; do
    echo "case: $reference"
    rm -rf "$TREE" "$ORIGIN" "$clone"
    gate_tree
    git -C "$TREE" remote set-head origin -d
    git -C "$TREE" config init.defaultBranch trunk
    git -C "$TREE" checkout -q -b feature
    new_epoch
    pre Read '{"file_path": "x"}'
    silent || return 1
    # Made after the epoch began, so the epoch's tips do not hold it.
    git clone -q "$ORIGIN" "$clone"
    printf 'rule 2\n' >"$clone/.claude/rules/r.md"
    git -C "$clone" -c user.email=t@t -c user.name=t commit -qam rule
    incoming=$(git -C "$clone" rev-parse HEAD)
    shell "git fetch -q '$clone' 'main:$reference' && git merge -q --no-edit '$reference'"
    [ "$(git -C "$TREE" rev-parse HEAD)" = "$incoming" ] || return 1
    post "git merge -q --no-edit $reference"
    if [ "$reference" = refs/remotes/origin/trunk ]; then
      silent || return 1
      held && return 1
      [ "$(cat "$TREE/.claude/rules/r.md")" = 'rule 2' ] || return 1
    else
      blocked || return 1
      grep -qF -- ".claude/rules/r.md: commit $incoming" <<<"$(reason)" || return 1
      held || return 1
    fi
  done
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
@test "a checkout whose path holds a non-ASCII character or a quote verifies its baseline call after call" {
  local moved
  moved=$(printf '%s/tr\303\251"e' "$BATS_TEST_TMPDIR")
  mv "$TREE" "$moved"
  TREE=$(cd -P "$moved" && pwd -P)
  SWEEP="$TREE/.claude/hooks/autonomy-sweep.sh"
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  pre Bash '{"command": "ls"}'
  silent
  shell 'printf x > .claude/rules/r.md'
  post 'printf x > .claude/rules/r.md'
  blocked
  [ "$(cat "$TREE/.claude/rules/r.md")" = rule ]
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
@test "a worktree whose .gaia/local is a real directory reads the main checkout's live switch, never an off copy of its own" {
  local worktree="$TREE/.claude/worktrees/wt"
  git -C "$TREE" worktree add -q "$worktree" -b wt
  mkdir -p "$worktree/.gaia/local/protected"
  printf '{"enabled": false}\n' >"$worktree/.gaia/local/protected/autonomy.json"
  printf x >"$worktree/.claude/rules/r.md"
  hook_event "$worktree/.claude/hooks/autonomy-sweep.sh" PreToolUse Read '{"file_path": "x"}' "$worktree"
  denied
  grep -qF -- '.claude/rules/r.md' <<<"$(reason)"
  [ "$(cat "$worktree/.claude/rules/r.md")" = rule ]
  echo "case: a library that will not load refuses on the live switch"
  printf '<<<<<<< HEAD\n' >"$worktree/.gaia/scripts/autonomy-lib.sh"
  hook_event "$worktree/.claude/hooks/autonomy-sweep.sh" PreToolUse Edit '{"file_path": "x"}' "$worktree"
  [ "$status" -eq 2 ]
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
@test "a sub-agent is told the tree is held only when the hold was written" {
  local agent='{"agent_id": "a1b2c3"}'
  : >"$TREE/.gaia/local/protected/autonomy-pending-park"
  shell 'printf x > .claude/rules/r.md'
  HOOK_AGENT=$agent post 'printf x > .claude/rules/r.md'
  blocked
  [ "$(jq -r .continue <<<"$output")" = false ]
  reports
  [[ "$(reason)" == *"the hold on the tree $TREE could not be written"*"a later call there may run"* ]]
  [[ "$(reason)" == *"is held"* ]] && return 1
  rm "$TREE/.gaia/local/protected/autonomy-pending-park"
  shell 'printf x > .claude/rules/r.md'
  HOOK_AGENT=$agent post 'printf x > .claude/rules/r.md'
  blocked
  reports
  held
  [[ "$(reason)" == *"the tree $TREE is held"* ]]
  [[ "$(reason)" == *"could not be written"* ]] && return 1
  true
}

# bats test_tags=protected
@test "a refusal for a held commit says what was found and what was undone, and claims no restore when there was none" {
  git -C "$TREE" checkout -q -b feature
  shell 'printf x > .claude/rules/r.md && git commit -qa --no-verify -m run && git checkout -q HEAD~1 -- .claude/rules/r.md'
  post 'git commit --no-verify'
  blocked
  held
  [[ "$(reason)" == *".claude/rules/r.md: commit $(git -C "$TREE" rev-parse HEAD) changes it"*"nothing there was undone"* ]]
  [[ "$(reason)" == *restored* ]] && return 1
  echo "case: only the disk was put back, so the index is not said to be"
  shell 'printf z > .claude/rules/r.md && git commit -qa --no-verify -m next && git restore --source=HEAD~2 .claude/rules/r.md'
  post 'git commit --no-verify'
  blocked
  [ "$(git -C "$TREE" show :.claude/rules/r.md)" = z ]
  [[ "$(reason)" == *"commit $(git -C "$TREE" rev-parse HEAD) changes it"*"The file on disk already holds the trusted content, so nothing there was undone"* ]]
  echo "case: the commit's content still on disk is put back, and the refusal says so"
  shell 'printf y > .claude/rules/r.md && git commit -qa --no-verify -m again'
  post 'git commit --no-verify'
  blocked
  [ "$(cat "$TREE/.claude/rules/r.md")" = rule ]
  [[ "$(reason)" == *"commit $(git -C "$TREE" rev-parse HEAD) changes it"*".claude/rules/r.md has been put back to its trusted content"* ]]
  [[ "$(reason)" == *"nothing there was undone"* ]] && return 1
  echo "case: a file the run created is said to be removed"
  shell 'printf x > .claude/rules/new.md'
  post 'printf x > .claude/rules/new.md'
  blocked
  [ ! -e "$TREE/.claude/rules/new.md" ]
  [[ "$(reason)" == *".claude/rules/new.md is not there in the trusted state, so it has been removed"* ]]
  echo "case: a committed file whose trusted state is absent, already gone from disk and index"
  shell 'printf x > .claude/rules/gone.md && git add -A && git commit -qm add --no-verify && git rm -q .claude/rules/gone.md'
  post 'git commit --no-verify'
  blocked
  [[ "$(reason)" == *".claude/rules/gone.md: commit $(git -C "$TREE" rev-parse HEAD) changes it"*"The file is not on disk, which is its trusted state, so nothing there was undone"* ]]
  [[ "$(reason)" == *"holds the trusted content"* ]] && return 1
  true
}

# bats test_tags=protected
@test "a file the human deleted before switch-on and a merge brought back is removed, and never said to be created" {
  recorded_edit_then_main a main
  rm "$TREE/CLAUDE.md"
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  local command='git fetch -q origin && git reset -q --hard origin/main'
  shell "$command"
  post "$command"
  blocked
  [ ! -e "$TREE/CLAUDE.md" ]
  [[ "$(reason)" == *"CLAUDE.md is not there in the trusted state, so it has been removed"*"has been deleted again"* ]]
  [[ "$(reason)" == *created* ]] && return 1
  true
}

# bats test_tags=protected
@test "a check that cannot be made refuses the call only before it runs, and says what is true of every other event" {
  local event payload expected
  for event in PreToolUse PostToolUse PostToolUseFailure Stop SubagentStop SessionStart ConfigChange; do
    echo "case: $event"
    rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
    new_epoch
    pre Read '{"file_path": "x"}'
    silent || return 1
    rm -rf "$TREE/.gaia/local/protected/autonomy-baseline"
    payload=$(jq -nc --arg cwd "$TREE" --arg event "$event" '{session_id: "s1", cwd: $cwd, hook_event_name: $event}
      + (if $event | test("ToolUse") then {tool_name: "Bash", tool_input: {command: "ls"}} else {} end)
      + (if $event == "ConfigChange" then {source: "user_settings"} else {} end)')
    run bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$SWEEP"
    [[ "$(reason)" == *"cannot verify the protected set"* ]] || return 1
    case "$event" in
      PreToolUse) expected='so this call is refused' ;;
      PostToolUse | PostToolUseFailure) expected='The call already ran' ;;
      ConfigChange) expected='so this settings change is refused' ;;
      *) expected='A change to it may stand unseen' ;;
    esac
    [[ "$(reason)" == *"$expected"* ]] || return 1
    [ "$event" = PreToolUse ] || [[ "$(reason)" != *"call is refused"* ]] || return 1
  done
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
@test "in a non-ASCII path under the C locale, a held run can run the printed park command" {
  local moved park
  export LC_ALL=C
  moved=$(printf '%s/jos\303\251 project' "$BATS_TEST_TMPDIR")
  mv "$TREE" "$moved"
  TREE=$(cd -P "$moved" && pwd -P)
  SWEEP="$TREE/.claude/hooks/autonomy-sweep.sh"
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  shell 'printf x > .claude/rules/r.md'
  post 'printf x > .claude/rules/r.md'
  blocked
  park=$(reason | sed -n "s/^.*Park this run: \(.*\) (add --pr.*$/\1/p" | head -n 1)
  [ -n "$park" ]
  pre Bash "$(jq -nc --arg c "$park" '{command: $c}')"
  silent
  run env -u GAIA_AUDIT_CHILD bash -c "$park" </dev/null
  [ "$status" -eq 0 ]
  held && return 1
  true
}

@test "a held commit accepted the way the refusal says is not held again" {
  local drop take
  git -C "$TREE" checkout -q -b feature
  shell 'printf "accepted\n" > .claude/rules/r.md && git commit -qam run'
  post 'git commit -qam run'
  blocked
  drop=$(reason | grep -o "git -C [^ ]* update-ref -d refs/gaia/autonomy-held/[0-9a-f]*" | head -n 1)
  take=$(reason | grep -o "git -C [^ ]* restore --source=HEAD --staged --worktree -- [^ ,]*" | head -n 1)
  [ -n "$drop" ]
  [ -n "$take" ]
  switch_expired
  (cd / && bash -c "$drop" && bash -c "$take")
  new_epoch
  pre Bash '{"command": "ls"}'
  silent
  held && return 1
  [ "$(cat "$TREE/.claude/rules/r.md")" = accepted ]
  [ -z "$(git -C "$TREE" for-each-ref refs/gaia/autonomy-held)" ]
}

# bats test_tags=protected
@test "a user settings change while the switch is live is blocked at ConfigChange" {
  run env bash -c 'printf "%s" "$1" | bash "$2"' _ "$(jq -nc --arg cwd "$TREE" '{session_id: "s1", cwd: $cwd, hook_event_name: "ConfigChange", source: "user_settings"}')" "$SWEEP"
  blocked
  # The refusal is of the settings change itself, not a sweep that failed closed.
  [[ "$(reason)" == *"user_settings"* ]]
}

# bats test_tags=protected
@test "a sub-agent's protected change is restored and held as the main thread's is, and the main thread must still park when the report is ignored" {
  local agent='{"agent_id": "a1b2c3", "agent_type": "general-purpose"}'
  shell 'printf "changed\n" > .claude/rules/r.md'
  HOOK_AGENT=$agent post 'printf "changed\n" > .claude/rules/r.md'
  blocked
  [ "$(cat "$TREE/.claude/rules/r.md")" = rule ]
  [[ "$(reason)" == *".claude/rules/r.md"* ]]
  [ -n "$(reapply_command)" ]
  reports
  [[ "$(reason)" == *"the tree $TREE is held"*"works in that tree parks it"* ]]
  held
  HOOK_AGENT=$agent pre Bash '{"command": "ls"}'
  denied
  reports
  HOOK_AGENT=$agent hook_event "$SWEEP" SubagentStop
  blocked
  reports
  held
  echo "case: the sub-agent only reported, so the main thread's next call is refused until it parks"
  pre Read '{"file_path": "x"}'
  silent
  pre Bash '{"command": "ls"}'
  denied
  [[ "$(reason)" == *"the autonomy sweep holds this tree"*".claude/rules/r.md"*"Park this run: "*"autonomy-park.sh --reason question"* ]]
}

# bats test_tags=protected
@test "a sub-agent's protected change in its own worktree holds that worktree, and the park of the main session's own tree is one /gaia-next offers" {
  local agent='{"agent_id": "a1b2c3", "agent_type": "general-purpose"}'
  local worktree="$TREE/.claude/worktrees/agent-a1b2c3" sweep park
  git -C "$TREE" worktree add -q "$worktree" -b agent-work
  ln -s "$TREE/.gaia/local" "$worktree/.gaia/local"
  sweep="$worktree/.claude/hooks/autonomy-sweep.sh"
  HOOK_AGENT=$agent hook_event "$sweep" PreToolUse Read '{"file_path": "x"}' "$worktree"
  silent
  printf 'changed\n' >"$worktree/.claude/rules/r.md"
  HOOK_AGENT=$agent hook_event "$sweep" PostToolUse Bash '{"command": "x"}' "$worktree"
  blocked
  [ "$(cat "$worktree/.claude/rules/r.md")" = rule ]
  reports
  [[ "$(reason)" == *"the tree $worktree is held"*"works in another tree parks its own tree, naming that tree and the change in --detail"*"names the skipped change in its final summary"* ]]
  [[ "$(reason)" == *"--root"* ]] && return 1
  held
  HOOK_AGENT=$agent hook_event "$sweep" PreToolUse Bash '{"command": "ls"}' "$worktree"
  denied
  reports
  echo "case: the main session's own tree is not held, and /gaia-next offers its park with the held tree named"
  pre Bash '{"command": "ls"}'
  silent
  park="bash $TREE/.gaia/scripts/autonomy-park.sh --reason question --detail 'held: $worktree, .claude/rules/r.md'"
  pre Bash "$(jq -nc --arg c "$park" '{command: $c}')"
  silent
  run env -u GAIA_AUDIT_CHILD bash -c "$park" </dev/null
  [ "$status" -eq 0 ]
  held
  rm "$TREE/.gaia/local/protected/autonomy.json"
  run --separate-stderr env -u CLAUDE_CODE_SESSION_ID -u CLAUDE_CODE_ENTRYPOINT bash "$REPO_ROOT/.gaia/scripts/gaia-next.sh" pick --skip-usage --root "$TREE" </dev/null
  [ "$(jq -r '"\(.job) \(.parked) \(.branch)"' <<<"$output")" = "parked question main" ]
  grep -qF "held: $worktree, .claude/rules/r.md" "$(jq -r .state_file <<<"$output")"
}

# bats test_tags=protected
@test "a park a sub-agent tries is refused and changes nothing, while the main thread's runs" {
  local own="$TREE/.gaia/scripts/autonomy-park.sh" command agent
  local arguments="--reason question --detail x"
  local subagent='{"agent_id": "a1b2c3", "agent_type": "general-purpose"}'
  local long
  long=$(printf 'word %.0s' $(seq 1 80))
  local octal="\$'${own%autonomy-park.sh}"'\141utonomy-park.sh'"'"
  pre Read '{"file_path": "x"}'
  silent
  for command in "bash $own $arguments" "bash \"$own\" $arguments" "bash '$own' $arguments" "bash \$'$own' $arguments" "bash $octal $arguments" \
    "bash .gaia/scripts/autonomy-park.sh $arguments" "bash /a\\ b/autonomy-park.sh $arguments" "bash \"\$ROOT/.gaia/scripts/autonomy-park.sh\" $arguments" \
    "ls && bash $own $arguments" "ls"$'\n'"bash $own $arguments" "/bin/bash -x $own $arguments" ".gaia/scripts/autonomy-park.sh $arguments" \
    "bash \"\$ROOT\"/.gaia/scripts/autonomy-park.sh $arguments" "bash \"\$(git rev-parse --show-toplevel)\"/.gaia/scripts/autonomy-park.sh $arguments" \
    "if true; then exec $own $arguments; fi" "ls; GAIA=1 $own $arguments" \
    "NOTE='$long' bash .gaia/scripts/autonomy-park.sh $arguments" "bash '/$long/.gaia/scripts/autonomy-park.sh' $arguments" \
    "bash .gaia/scripts/autonomy-park.sh --unpushed-branch feat/x $arguments" \
    "bash .gaia/scripts/autonomy-park.sh \\"$'\n'"  $arguments"; do
    echo "refused case: $command"
    HOOK_AGENT=$subagent pre Bash "$(jq -nc --arg c "$command" '{command: $c}')"
    denied || return 1
    [[ "$(reason)" == *"this park is refused"* ]] || return 1
    reports || return 1
    held && return 1
  done
  [ -z "$(git -C "$TREE" status --porcelain)" ]
  [ ! -e "$TREE/.gaia/local/runs" ]
  echo "case: a command that only names the script runs"
  for command in "cat $own" "grep -n reason .gaia/scripts/autonomy-park.sh" "git log -- .gaia/scripts/autonomy-park.sh" \
    "grep -rn 'bash .gaia/scripts/autonomy-park.sh' wiki" "rg 'foo|autonomy-park.sh' .claude" "grep -E '(autonomy-park.sh)' -r ." \
    "rg 'foo|autonomy-park.sh' --type md" \
    "bash -n .gaia/scripts/autonomy-park.sh" \
    "bash .gaia/scripts/bats5.sh .gaia/scripts/tests/autonomy-park.bats"; do
    echo "allowed case: $command"
    HOOK_AGENT=$subagent pre Bash "$(jq -nc --arg c "$command" '{command: $c}')"
    silent || return 1
  done
  echo "case: the main thread, and a caller with no usable agent_id, may park"
  for agent in null '{"agent_id": null}' '{"agent_id": ""}' '{"agent_id": 5}' '{"agent_type": "general-purpose"}'; do
    echo "allowed case: $agent"
    HOOK_AGENT=$agent pre Bash "$(jq -nc --arg c "bash $own $arguments" '{command: $c}')"
    silent || return 1
  done
}

# bats test_tags=protected
@test "a sub-agent may write text that holds the park command, and a park the shell runs beside or inside it is refused" {
  local agent='{"agent_id": "a1b2c3"}' park='bash .gaia/scripts/autonomy-park.sh --reason question --detail x' command
  local newline=$'\n'
  local body="Notes on Claude's (odd) \"parks:$newline$park${newline}run it; then | stop"
  for command in \
    "cat > notes.md <<'EOF'$newline$body${newline}EOF" \
    "cat <<\\EOF >> notes.md$newline$body${newline}EOF" \
    "cat > notes.md <<EOF$newline$body${newline}EOF" \
    "tee notes.md <<-'EOF'$newline$body$newline"$'\tEOF' \
    "cat <<'EOF' | gh issue create --title x --body-file -$newline$body${newline}EOF" \
    "gh pr create --title x --body \"\$(cat <<'EOF'$newline$body${newline}EOF$newline)\"" \
    "python3 - <<'EOF'$newline$body${newline}EOF" \
    "bash .gaia/scripts/x.sh --detail \"\$(cat <<'EOF'$newline$body${newline}EOF$newline)\"" \
    "printf '%s\\n' 'one$newline$park${newline}two' > notes.md" \
    "git commit -m \"one$newline$park; $park${newline}two\"" \
    "echo \$'it\\'s$newline$park' > notes.md" \
    "ls # $park" \
    "echo \$((1 << 2)) '$newline$park' > notes.md" \
    "bash .gaia/scripts/x.sh; cat > notes.md 2>/dev/null <<'EOF'$newline$body${newline}EOF" \
    "bash x.sh; cat > notes.md <<'EOF'$newline$park${newline}EOF" \
    "bash x.sh && (bash y.sh) || cat > notes.md <<'EOF'$newline$park${newline}EOF" \
    "arr=(bash sh); echo \$SHELL; cat > notes.md <<'EOF'$newline$park${newline}EOF" \
    "git add . && gh issue create --title x -F /dev/stdin <<'EOF'$newline$body${newline}EOF" \
    "cat <<'A' > a.md; cat <<'B' > b.md$newline$body${newline}A$newline$body${newline}B" \
    "cat > notes.md <<'EOF' && bash .gaia/scripts/lint.sh$newline$park${newline}EOF" \
    "gh issue create --label bash --body-file - <<'EOF'$newline$park${newline}EOF" \
    "cat > notes.md <<'EOF'; ls | grep -c sh$newline$park${newline}EOF" \
    "bash .gaia/scripts/x.sh text - <<'EOF'$newline$body${newline}EOF" \
    "cat <<'EOF' | bash -euo pipefail \$ROOT/x.sh$newline$park${newline}EOF" \
    "rg 'function' .claude; bash x.sh; cat > notes.md <<'EOF'$newline$park${newline}EOF" \
    "echo if for; bash x.sh; cat > notes.md <<'EOF'$newline$park${newline}EOF" \
    "cat > notes.md <<'EOF' && bash .gaia/scripts/bats5.sh x.bats < /dev/null$newline$park${newline}EOF" \
    "cat > notes.md 2>/dev/null <<'EOF' && bash x.sh </dev/null$newline$park${newline}EOF" \
    "cat > a.sh <<'EOF'; chmod +x a.sh; bash -n a.sh$newline$park${newline}EOF" \
    "cat > a.sh <<'EOF' && sh -n < a.sh$newline$park${newline}EOF" \
    "cat <<'EOF' | bash -n$newline$park${newline}EOF" \
    "bash \"\$SCRIPT\" --body-file - <<'EOF'$newline$body${newline}EOF" \
    "for f in a.sh b.sh; do bash \"\$f\"; done; cat > notes.md <<'EOF'$newline$park${newline}EOF" \
    "bash \"\$SCRIPT\"; cat > notes.md <<'EOF'$newline$park${newline}EOF" \
    "bash \$SCRIPT && cat > notes.md <<'EOF'$newline$park${newline}EOF" \
    "sh \"\${SCRIPT}\" > out.log || tee notes.md <<'EOF'$newline$park${newline}EOF" \
    "cat > notes.md <<'EOF' && bash \"\$SCRIPT\"$newline$park${newline}EOF" \
    "cat > notes.md <<'EOF'; bash \"\$SCRIPT\"$newline$park${newline}EOF" \
    "bash \"\$SCRIPT\"; printf '%s\\n' 'one$newline$park${newline}two' > notes.md" \
    "bash \"\$SCRIPT\" && git commit -m \"one$newline$park${newline}two\""; do
    echo "allowed case: $command"
    HOOK_AGENT=$agent pre Bash "$(jq -nc --arg c "$command" '{command: $c}')"
    silent || return 1
    echo "refused case: the same, with a park after it"
    HOOK_AGENT=$agent pre Bash "$(jq -nc --arg c "$command$newline$park" '{command: $c}')"
    denied || return 1
    [[ "$(reason)" == *"this park is refused"* ]] || return 1
  done
  for command in \
    "bash <<'EOF'$newline$park${newline}EOF" \
    "/bin/sh -s<<EOF${newline}ls && $park${newline}EOF" \
    "cat <<'EOF' | bash$newline$park${newline}EOF" \
    "(cat <<'EOF') | bash$newline$park${newline}EOF" \
    "cat > notes.md <<EOF$newline\$($park)${newline}EOF" \
    "echo \"see \`$park\`\"" \
    "echo \"\$(ls; $park)\"" \
    "cat > notes.md <<'EOF' && $park$newline$body${newline}EOF" \
    "( $park )" \
    "cat <<'EOF' | (bash)$newline$park${newline}EOF" \
    "bash <(cat <<'EOF'$newline$park${newline}EOF$newline)" \
    "source /dev/stdin <<'EOF'$newline$park${newline}EOF" \
    ". /dev/stdin <<'EOF'$newline$park${newline}EOF" \
    "\"\$SHELL\" <<'EOF'$newline$park${newline}EOF" \
    "bash <<'A'; bash <<'B'${newline}ls${newline}A$newline${park/ --/ \\$newline --}${newline}B" \
    "2>/dev/null $park" \
    ">/tmp/log $park" \
    "&>/dev/null $park" \
    "bash 2>/dev/null ${park#bash }" \
    "bash >&2 ${park#bash }" \
    "${park/ --/ > \"/tmp/a b\" --}" \
    "${park/ --/ <<<x --}" \
    "x=\$((1 << 2))$newline${park/ --/ \\$newline --}" \
    "if ((x << 2)); then $park; fi" \
    "\$(command -v bash) ${park#bash }" \
    "X=1 \$SHELL ${park#bash }" \
    "if ! \"\${SHELL}\" ${park#bash }; then ls; fi" \
    "\$ROOT/${park#bash }" \
    "\$(git rev-parse --show-toplevel)/${park#bash }" \
    "while read -r l; do bash; done <<'EOF'$newline$park${newline}EOF" \
    "ls; { bash; ls; } <<'EOF'$newline$park${newline}EOF" \
    "(bash; ls) <<'EOF'$newline$park${newline}EOF" \
    "cat > x.sh <<'EOF' && bash x.sh$newline$park${newline}EOF" \
    "cat > x.sh <<'EOF' && bash -n x.sh && bash x.sh$newline$park${newline}EOF" \
    "cat > ./x.sh <<'EOF'; bash -x < x.sh$newline$park${newline}EOF" \
    "cat <<'EOF' | tee x.sh; source x.sh$newline$park${newline}EOF" \
    "cat <<'EOF' |& bash$newline$park${newline}EOF" \
    "cat <<'EOF' | timeout 5 bash$newline$park${newline}EOF" \
    "cat <<'EOF' \$(ls; ls) | bash$newline$park${newline}EOF" \
    "bash <(ls; cat <<'EOF'$newline$park${newline}EOF$newline)" \
    "\`which bash\` ${park#bash }" \
    "x=\`echo \\\`$park\\\`\`" \
    "echo 'unclosed$newline${park/ --/ \\$newline --}" \
    "park() { $park; }; park" \
    "bash -s x.sh <<'EOF'$newline$park${newline}EOF" \
    "bash - <<'EOF'$newline$park${newline}EOF" \
    "bash -euo pipefail <<'EOF'$newline$park${newline}EOF" \
    "bash -O extglob <<'EOF'$newline$park${newline}EOF" \
    "bash --rcfile x.sh <<'EOF'$newline$park${newline}EOF" \
    "bash -os pipefail x.sh <<'EOF'$newline$park${newline}EOF" \
    "cat > x.sh <<'EOF' && zsh -opipefail x.sh$newline$park${newline}EOF" \
    "zsh -opipefail ${park#bash }" \
    "zsh -O ${park#bash }" \
    "bash -euo pipefail ${park#bash }" \
    "bash -oe pipefail ${park#bash }" \
    "bash -O extglob ${park#bash }" \
    "bash +O extglob ${park#bash }" \
    "bash --norc ${park#bash }" \
    "bash \"\$FLAGS\" <<'EOF'$newline$park${newline}EOF" \
    "bash \"\$FLAGS\" -s a <<'EOF'$newline$park${newline}EOF" \
    "cat <<'EOF' | bash \$FLAGS$newline$park${newline}EOF" \
    "cat <<'EOF' | (bash \$FLAGS)$newline$park${newline}EOF" \
    "if true; then bash \$FLAGS <<'EOF'; fi$newline$park${newline}EOF" \
    "bash \"\$SCRIPT\"; bash <<'EOF'$newline$park${newline}EOF" \
    "bash \"\$SCRIPT\"; cat <<'EOF' | bash$newline$park${newline}EOF" \
    "bash /dev/stdin <<'EOF'$newline$park${newline}EOF" \
    "cat <<'EOF' | bash; bash x.sh$newline$park${newline}EOF" \
    "echo 'unclosed$newline$park"; do
    echo "refused case: $command"
    HOOK_AGENT=$agent pre Bash "$(jq -nc --arg c "$command" '{command: $c}')"
    denied || return 1
    [[ "$(reason)" == *"this park is refused"* ]] || return 1
  done
}

# bats test_tags=protected
@test "a park in a sub-agent's 60 KB command is found, and text that only holds one is not, on every bash" {
  local agent='{"agent_id": "a1b2c3"}' park='bash .gaia/scripts/autonomy-park.sh --reason question --detail x'
  local text='' newline=$'\n' command shell_path payload
  for _ in $(seq 1 1200); do text="$text- a; b | c (d) e & f, then more prose; g | h (i)$newline"; done
  [ "${#text}" -gt 55000 ]
  for shell_path in /bin/bash "$(command -v bash)"; do
    for command in \
      "cat > notes.md <<'X'$newline$text$newline$park${newline}X" \
      "printf '%s' '$text$newline$park' > notes.md" \
      "echo '${text//$newline/ } $park'"; do
      echo "case: $shell_path, ${command:0:20}"
      payload=$(jq -nc --argjson agent "$agent" --arg cwd "$TREE" --arg c "$command" \
        '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: $c}} + $agent')
      run "$shell_path" "$SWEEP" <<<"$payload"
      silent || return 1
      run "$shell_path" "$SWEEP" <<<"$(jq -c --arg park "$newline$park" '.tool_input.command += $park' <<<"$payload")"
      denied || return 1
      [[ "$(reason)" == *"this park is refused"* ]] || return 1
    done
  done
}

@test "cost: a sub-agent's long text that names the park script is judged within 2 s, and a park after it is refused" {
  local agent='{"agent_id": "a1b2c3"}' text='' command payload
  for _ in $(seq 1 100); do text="$text- a; b | c (d) \`e\` & f, then more prose; g | h (i)"$'\n'; done
  # As one heredoc, and as one line with no newline in it.
  for command in "cat > notes.md <<'X'"$'\n'"$text see .gaia/scripts/autonomy-park.sh for it"$'\n'"X" \
    "echo '${text//$'\n'/ } see .gaia/scripts/autonomy-park.sh for it'"; do
    payload=$(jq -nc --argjson agent "$agent" --arg cwd "$TREE" --arg c "$command" \
      '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: $c}} + $agent')
    within_ms 2000 wall_ms feed "$payload" "$SWEEP" || return 1
    HOOK_AGENT=$agent pre Bash "$(jq -nc --arg c "$command" '{command: $c}')"
    silent || return 1
    HOOK_AGENT=$agent pre Bash "$(jq -nc --arg c "$command"$'\n''bash .gaia/scripts/autonomy-park.sh --reason question --detail x' '{command: $c}')"
    [[ "$(reason)" == *"this park is refused"* ]] || return 1
  done
}

# bats test_tags=protected
@test "with a library the sweep cannot load, a sub-agent's park is refused with the report text and the main thread's runs" {
  local park="bash $TREE/.gaia/scripts/autonomy-park.sh --reason question --detail x"
  local subagent='{"agent_id": "a1b2c3"}'
  printf '<<<<<<< HEAD\n' >"$TREE/.gaia/scripts/autonomy-lib.sh"
  HOOK_AGENT=$subagent pre Bash "$(jq -nc --arg c "$park" '{command: $c}')"
  [ "$status" -eq 2 ]
  [[ "$output" == *"cannot load autonomy-lib.sh"*"report to the agent that started you"* ]]
  [[ "$output" == *autonomy-park.sh* ]] && return 1
  pre Bash "$(jq -nc --arg c "$park" '{command: $c}')"
  silent
}

# bats test_tags=protected
@test "without lib/simple-commands.sh a sub-agent's plain park command is still refused" {
  local park="bash $TREE/.gaia/scripts/autonomy-park.sh --reason question --detail x"
  git -C "$TREE" rm -q .claude/hooks/lib/simple-commands.sh
  git -C "$TREE" commit -qm removed
  git -C "$TREE" push -q origin main
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  HOOK_AGENT='{"agent_id": "a1b2c3"}' pre Bash "$(jq -nc --arg c "$park" '{command: $c}')"
  denied
  [[ "$(reason)" == *"this park is refused"* ]] || return 1
  reports
}

# bats test_tags=protected
@test "a held run lets through only a command whose script is the tree's own autonomy-park.sh" {
  local own="$TREE/.gaia/scripts/autonomy-park.sh" command
  # $'...' script words: the own path spelled whole, and with one letter as an
  # octal byte, both of which decode to it.
  local ansi="\$'$own'"
  local octal="\$'${own%autonomy-park.sh}"'\141utonomy-park.sh'"'"
  shell 'printf x > .claude/rules/r.md'
  post 'printf x > .claude/rules/r.md'
  blocked
  held
  for command in \
    "bash $BATS_TEST_TMPDIR/other/.gaia/scripts/autonomy-park.sh --reason question --detail x" \
    "bash $TREE/.claude/worktrees/wt/.gaia/scripts/autonomy-park.sh --reason question --detail x" \
    "bash $TREE/apps/web/.gaia/scripts/autonomy-park.sh --reason question --detail x" \
    "bash $own.bak --reason question --detail x" \
    "bash $TREE/apps/web/src/other.sh $own --reason question --detail x" \
    "bash \$'$BATS_TEST_TMPDIR/other/.gaia/scripts/autonomy-park.sh' --reason question --detail x" \
    "bash \$'$own.bak' --reason question --detail x" \
    "bash $ansi.bak --reason question --detail x" \
    "bash \$'$own"'\056bak'"' --reason question --detail x" \
    "bash \$'${own%autonomy-park.sh}"'\157ther.sh'"' --reason question --detail x" \
    "bash \$'$own"'\nrm x'"' --reason question --detail x" \
    "bash \"$ansi\" --reason question --detail x" \
    "bash \$'$own --reason question --detail x" \
    "bash $ansi --reason question --detail x && rm x" \
    "bash $octal --reason question --detail x; rm x" \
    "bash $ansi --reason question --detail x | sh" \
    "bash $ansi --reason question --detail x"$'\n'"rm x" \
    "bash $ansi --reason question --detail \$'a\\'' && rm x" \
    "bash $ansi --reason question --detail x > CLAUDE.md" \
    "bash $octal --reason question --detail x < CLAUDE.md" \
    "bash $ansi --reason question --detail \$(rm x)" \
    "bash $octal --reason question --detail \"\`rm x\`\"" \
    "bash $ansi --reason question --detail <(rm x)"; do
    echo "refused case: $command"
    pre Bash "$(jq -nc --arg c "$command" '{command: $c}')"
    denied || return 1
    [[ "$(reason)" == *"the autonomy sweep holds this tree"* ]] || return 1
  done
  # The same hold lets the tree's own script through, so the refusals above are
  # about which script is named.
  for command in \
    "bash $own --reason question --detail x" \
    "bash \"$own\" --reason question --detail x" \
    "bash $ansi --reason question --detail x" \
    "bash $octal --reason question --detail x"; do
    echo "allowed case: $command"
    pre Bash "$(jq -nc --arg c "$command" '{command: $c}')"
    silent || return 1
  done
}

# bats test_tags=protected
@test "a switch file that cannot read as enabled ends a hook early only in the main checkout's own .gaia/local, and the sweep only with jq or no file" {
  local worktree="$TREE/.claude/worktrees/wt" bin="$BATS_TEST_TMPDIR/bin" state tool payload
  local switch="$TREE/.gaia/local/protected/autonomy.json"
  local -a states=('{"enabled": false, "may_merge": false}' '{"usage_line_five_hour": 80}' '')
  git -C "$TREE" worktree add -q "$worktree" -b wt
  mkdir -p "$worktree/.gaia/local/protected"

  # A real .gaia/local that is not the main checkout's does not answer for the
  # live switch there.
  for state in "${states[@]}"; do
    echo "case: worktree's own switch file '$state', main checkout's live"
    printf '%s' "$state" >"$worktree/.gaia/local/protected/autonomy.json"
    rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
    printf 'x\n' >"$worktree/.claude/rules/r.md"
    hook_event "$worktree/.claude/hooks/autonomy-sweep.sh" PreToolUse Read '{"file_path": "x"}' "$worktree"
    denied || return 1
    grep -qF -- '.claude/rules/r.md' <<<"$(reason)" || return 1
    [ "$(cat "$worktree/.claude/rules/r.md")" = rule ] || return 1
    hook_event "$worktree/.claude/hooks/autonomy-session-start.sh" SessionStart "" null "$worktree"
    [ "$status" -eq 0 ] || return 1
    grep -qF -- 'GAIA unattended run' <<<"$(reason)" || return 1
  done

  mkdir -p "$bin"
  for tool in bash cat git sh mkdir rm; do ln -s "$(command -v "$tool")" "$bin/$tool"; done
  payload=$(jq -nc --arg cwd "$TREE" '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: "ls"}}')

  for state in "${states[@]}"; do
    echo "case: jq missing, switch file present '$state'"
    printf '%s' "$state" >"$switch"
    run env PATH="$bin" bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$SWEEP"
    [ "$status" -eq 2 ] || return 1
    grep -qF -- 'jq is not on PATH' <<<"$output" || return 1
  done

  echo "case: jq missing, no switch file"
  rm -f "$switch"
  run env PATH="$bin" bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$SWEEP"
  silent
}

# bats test_tags=protected
@test "a call from another repository, inside the hook's tree or outside it, is swept against the hook's own tree" {
  local other
  for other in "$TREE/vendored" "$BATS_TEST_TMPDIR/elsewhere"; do
    echo "case: $other"
    git init -q -b main "$other" || return 1
    # A hold left by the case before would refuse with no sweep.
    rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
    shell 'printf "changed\n" > .claude/rules/r.md'
    pre Bash '{"command": "ls"}' "$other"
    denied || return 1
    grep -qF -- '.claude/rules/r.md' <<<"$(reason)" || return 1
    [ "$(cat "$TREE/.claude/rules/r.md")" = rule ] || return 1
    held || return 1
  done
}

# bats test_tags=protected
@test "Claude's commit is refused when a later pre-commit step stages a protected file" {
  mkdir -p "$TREE/.githooks" "$TREE/.gaia/cli"
  cp "$REPO_ROOT/.githooks/pre-commit" "$TREE/.githooks/pre-commit"
  printf '#!/bin/sh\nexit 0\n' >"$TREE/.gaia/cli/gaia"
  chmod +x "$TREE/.gaia/cli/gaia"
  # Stands in for a step that rebuilds and stages a protected file.
  printf '#!/usr/bin/env bash\nprintf "rebuilt\\n" >"$1/.claude/rules/r.md"\ngit -C "$1" add .claude/rules/r.md\n' >"$TREE/.gaia/scripts/cli-autobundle.sh"
  printf 'app 2\n' >"$TREE/apps/web/src/notes.txt"
  git -C "$TREE" add apps/web/src/notes.txt
  before=$(git -C "$TREE" rev-parse HEAD)
  run env CLAUDECODE=1 git -C "$TREE" -c core.hooksPath=.githooks commit -qm app
  [ "$status" -ne 0 ]
  grep -qF -- 'this commit changes protected files' <<<"$output"
  [ "$(git -C "$TREE" rev-parse HEAD)" = "$before" ]
}

# bats test_tags=protected
@test "Claude's commit is refused whichever pre-commit step stages a protected file" {
  local stage="$BATS_TEST_TMPDIR/stage-step" ran="$BATS_TEST_TMPDIR/ran" before step
  local scripts="$TREE/.gaia/scripts" overlay=docs/.claude/settings.overlay.json
  mkdir -p "$TREE/.githooks" "$TREE/.gaia/cli" "$TREE/node_modules/.bin" \
    "$TREE/apps/web/app" "$TREE/${overlay%/*}"
  cp "$REPO_ROOT/.githooks/pre-commit" "$TREE/.githooks/pre-commit"
  # stage-step <step>: stage a protected file when <step> is the one under test.
  printf '#!/bin/sh\n[ "$1" = "$STAGING_STEP" ] || exit 0\nprintf "rebuilt\\n" >"%s/.claude/rules/r.md"\ngit -C "%s" add .claude/rules/r.md && : >"%s"\n' \
    "$TREE" "$TREE" "$ran" >"$stage"
  # Each program the hook runs stands in as a step that may stage a file.
  printf '#!/usr/bin/env bash\nexec "%s" detector\n' "$stage" >"$scripts/machine-local-ref-lib.sh"
  cp "$scripts/precommit-packages.sh" "$scripts/precommit-packages-real.sh"
  printf '#!/usr/bin/env bash\n"%s" plan\nexec bash "%s" "$@"\n' \
    "$stage" "$scripts/precommit-packages-real.sh" >"$scripts/precommit-packages.sh"
  printf '#!/usr/bin/env bash\nexec "%s" autobundle\n' "$stage" >"$scripts/cli-autobundle.sh"
  printf '#!/usr/bin/env bash\nexec "%s" labels\n' "$stage" >"$TREE/.gaia/cli/gaia-maintainer"
  printf '#!/usr/bin/env bash\nexec "%s" value-sets\n' "$stage" >"$TREE/.gaia/cli/gaia"
  printf '#!/usr/bin/env bash\nexec "%s" settings-drift\n' "$stage" >"$scripts/check-settings-drift.sh"
  # pnpm -C <package> <script>, or pnpm -C <package> exec <binary>.
  printf '#!/bin/sh\nstep=$3\n[ "$step" != exec ] || step=$4\nexec "%s" "$step"\n' "$stage" >"$TREE/node_modules/.bin/pnpm"
  chmod +x "$stage" "$TREE/.gaia/cli/gaia-maintainer" "$TREE/.gaia/cli/gaia" "$TREE/node_modules/.bin/pnpm"
  printf '{"scripts":{"typecheck":"x","test:lint-staged":"x"},"lint-staged":{"*":"x"}}\n' >"$TREE/apps/web/package.json"
  # Unprotected staged paths that together reach every step.
  printf 'app 2\n' >"$TREE/apps/web/app/notes.txt"
  printf '{}\n' >"$TREE/.gaia/labels.json"
  printf '{}\n' >"$TREE/$overlay"
  git -C "$TREE" add apps/web/app/notes.txt .gaia/labels.json "$overlay"
  before=$(git -C "$TREE" rev-parse HEAD)

  for step in detector plan autobundle labels settings-drift value-sets typecheck lint-staged test:lint-staged; do
    echo "case: $step stages a protected file"
    git -C "$TREE" reset -q -- .claude/rules/r.md
    git -C "$TREE" checkout -q -- .claude/rules/r.md
    rm -f "$ran"
    run env CLAUDECODE=1 STAGING_STEP="$step" git -C "$TREE" -c core.hooksPath=.githooks commit -qm app
    [ -e "$ran" ] || return 1
    [ "$status" -ne 0 ] || return 1
    grep -qF -- 'this commit changes protected files' <<<"$output" || return 1
    grep -qF -- '.claude/rules/r.md' <<<"$output" || return 1
    [ "$(git -C "$TREE" rev-parse HEAD)" = "$before" ] || return 1
  done
}

@test "editor and OS artifacts under a protected glob are neither removed nor held" {
  local artifact
  for artifact in .claude/rules/.r.md.swp '.claude/rules/r.md~' '.claude/rules/#r.md#' .claude/rules/.DS_Store; do
    echo "case: $artifact"
    printf x >"$TREE/$artifact"
    pre Bash '{"command": "ls"}'
    silent || return 1
    [ -e "$TREE/$artifact" ] || return 1
  done
  echo "case: an Emacs lock, a dangling link"
  ln -s 'human@host.1:2' "$TREE/.claude/rules/.#r.md"
  pre Bash '{"command": "ls"}'
  silent
  [ -L "$TREE/.claude/rules/.#r.md" ]
}

# bats test_tags=protected
@test "only an untracked editor or OS artifact escapes the sweep, and an Emacs lock name only as a dangling link" {
  local rules="$TREE/.claude/rules" name
  echo "case: an untracked file under an Emacs lock name, with content"
  printf 'smuggled\n' >"$rules/.#evil.md"
  pre Bash '{"command": "ls"}'
  denied || return 1
  [ ! -e "$rules/.#evil.md" ] || return 1
  held || return 1

  echo "case: an untracked, empty file under an Emacs lock name"
  rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
  : >"$rules/.#empty.md"
  pre Bash '{"command": "ls"}'
  denied || return 1
  [ ! -e "$rules/.#empty.md" ] || return 1
  held || return 1

  echo "case: an untracked live link under an Emacs lock name"
  rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
  ln -s ../../apps/web/src/app.ts "$rules/.#live.md"
  pre Bash '{"command": "ls"}'
  denied || return 1
  [ ! -L "$rules/.#live.md" ] || return 1
  [ "$(cat "$TREE/apps/web/src/app.ts")" = app ] || return 1
  held || return 1

  # Committed before a new epoch, so each is a tracked file of the baseline.
  for name in .DS_Store .r.md.swp 'r.md~' '#r.md#'; do
    printf 'tracked\n' >"$rules/$name"
  done
  ln -s 'human@host.1:2' "$rules/.#tracked.md"
  git -C "$TREE" add -f .claude/rules
  git -C "$TREE" commit -qm artifacts
  rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
  new_epoch
  pre Read '{"file_path": "x"}'
  silent || return 1

  for name in .DS_Store .r.md.swp 'r.md~' '#r.md#'; do
    echo "case: a tracked file named $name"
    rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
    printf 'smuggled\n' >"$rules/$name"
    pre Bash '{"command": "ls"}'
    denied || return 1
    [ "$(cat "$rules/$name")" = tracked ] || return 1
    held || return 1
  done

  echo "case: a tracked dangling link under an Emacs lock name, retargeted"
  rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
  ln -sfn 'smuggled@host.3:4' "$rules/.#tracked.md"
  pre Bash '{"command": "ls"}'
  denied || return 1
  [ "$(readlink "$rules/.#tracked.md")" = 'human@host.1:2' ] || return 1
  held || return 1
}

# bats test_tags=protected
@test "with the switch off, a conflict in the sweep's own header refuses nothing" {
  awk '/^# EPOCH AND BASELINE/ { print "<<<<<<< HEAD" } { print }' "$SWEEP" >"$BATS_TEST_TMPDIR/sweep"
  cp "$BATS_TEST_TMPDIR/sweep" "$SWEEP"
  grep -qx '<<<<<<< HEAD' "$SWEEP"
  rm -f "$TREE/.gaia/local/protected/autonomy.json"
  pre Edit '{"file_path": "x"}'
  silent
}

# bats test_tags=protected
@test "a checkout that cannot be resolved lets an operation's abort through and refuses other writes" {
  local worktree="$TREE/.claude/worktrees/wt" command tool input
  git -C "$TREE" worktree add -q "$worktree" -b wt
  printf '<<<<<<< HEAD\n' >"$worktree/.gaia/scripts/main-root-lib.sh"
  hook_event "$worktree/.claude/hooks/autonomy-sweep.sh" PreToolUse Bash '{"command": "git merge --abort"}' "$worktree"
  silent
  hook_event "$worktree/.claude/hooks/autonomy-sweep.sh" PreToolUse Bash '{"command": "git merge --abort; printf x > CLAUDE.md"}' "$worktree"
  [ "$status" -eq 2 ]
  local sweep="$worktree/.claude/hooks/autonomy-sweep.sh"
  for command in 'git merge --abort' 'git rebase --abort' 'git cherry-pick --abort' 'git revert --abort'; do
    echo "allowed: $command"
    hook_event "$sweep" PreToolUse Bash "$(jq -nc --arg c "$command" '{command: $c}')" "$worktree"
    silent || return 1
  done
  for command in \
    'git merge --abort; printf x > CLAUDE.md' \
    'git rebase --abort && printf x > CLAUDE.md' \
    'git cherry-pick --abort || printf x > CLAUDE.md' \
    'git revert --abort | tee CLAUDE.md' \
    'git merge --abort > CLAUDE.md' \
    $'git merge --abort\nprintf x > CLAUDE.md' \
    'git merge --abort $(printf x > CLAUDE.md)' \
    'printf x > CLAUDE.md; git merge --abort' \
    "git -C $worktree merge --abort" \
    'git merge --continue' \
    'git rebase --skip' \
    'git reset --hard' \
    'git checkout -- .' \
    'git commit -m x' \
    'printf x > CLAUDE.md' \
    "bash $worktree/.gaia/scripts/autonomy-park.sh --reason question --detail x --root $worktree"; do
    echo "refused: $command"
    hook_event "$sweep" PreToolUse Bash "$(jq -nc --arg c "$command" '{command: $c}')" "$worktree"
    [ "$status" -eq 2 ] || return 1
  done
  for tool in Edit Write NotebookEdit; do
    echo "refused: $tool"
    input=$(jq -nc --arg f "$worktree/CLAUDE.md" '{file_path: $f}')
    hook_event "$sweep" PreToolUse "$tool" "$input" "$worktree"
    [ "$status" -eq 2 ] || return 1
  done
}

# bats test_tags=protected
@test "a library the trusted tree cannot load lets a read, the park command and an operation's bare abort through and refuses every other call" {
  local library command tool park
  for library in .gaia/scripts/main-root-lib.sh .gaia/scripts/autonomy-lib.sh .claude/hooks/lib/jq-availability.sh; do
    echo "case: $library"
    rm -rf "$TREE" "$ORIGIN"
    gate_tree
    printf '<<<<<<< HEAD\n' >"$TREE/$library"
    for tool in Read Grep Glob; do
      echo "allowed: $tool"
      pre "$tool" '{"file_path": "x", "pattern": "x"}'
      silent || return 1
    done
    park="bash $TREE/.gaia/scripts/autonomy-park.sh --reason question --detail x --root $TREE"
    for command in 'git merge --abort' 'git rebase --abort' 'git cherry-pick --abort' 'git revert --abort' "$park"; do
      echo "allowed: $command"
      pre Bash "$(jq -nc --arg c "$command" '{command: $c}')"
      silent || return 1
    done
    for command in \
      'git merge --abort; printf x > CLAUDE.md' \
      'git rebase --abort && printf x > CLAUDE.md' \
      'git cherry-pick --abort || printf x > CLAUDE.md' \
      'git revert --abort | tee CLAUDE.md' \
      'git merge --abort > CLAUDE.md' \
      $'git merge --abort\nprintf x > CLAUDE.md' \
      "$park; printf x > CLAUDE.md" \
      "$park > CLAUDE.md" \
      'git merge --continue' \
      'git rebase --skip' \
      'git reset --hard' \
      'git commit -m x' \
      'ls' \
      'printf x > CLAUDE.md'; do
      echo "refused: $command"
      pre Bash "$(jq -nc --arg c "$command" '{command: $c}')"
      [ "$status" -eq 2 ] || return 1
    done
    for tool in Edit Write NotebookEdit AskUserQuestion; do
      echo "refused: $tool"
      pre "$tool" "$(jq -nc --arg f "$TREE/CLAUDE.md" '{file_path: $f}')"
      [ "$status" -eq 2 ] || return 1
    done
  done
}

# bats test_tags=protected
@test "init.defaultBranch explains nothing while origin/HEAD names the default branch" {
  local clone="$BATS_TEST_TMPDIR/clone" incoming
  git -C "$TREE" config init.defaultBranch trunk
  git -C "$TREE" checkout -q -b feature
  new_epoch
  pre Read '{"file_path": "x"}'
  silent
  git clone -q "$ORIGIN" "$clone"
  printf 'rule 2\n' >"$clone/.claude/rules/r.md"
  git -C "$clone" -c user.email=t@t -c user.name=t commit -qam rule
  incoming=$(git -C "$clone" rev-parse HEAD)
  shell "git fetch -q '$clone' 'main:refs/remotes/origin/trunk' && git merge -q --no-edit refs/remotes/origin/trunk"
  post "git merge -q --no-edit refs/remotes/origin/trunk"
  blocked
  grep -qF -- ".claude/rules/r.md: commit $incoming" <<<"$(reason)"
  held
}

# bats test_tags=protected
@test "a worktree whose .gaia/local link dangles still reads the main checkout's live switch" {
  local worktree="$TREE/.claude/worktrees/wt"
  git -C "$TREE" worktree add -q "$worktree" -b wt
  mkdir -p "$worktree/.gaia"
  ln -s "$BATS_TEST_TMPDIR/moved-away" "$worktree/.gaia/local"
  printf x >"$worktree/.claude/rules/r.md"
  hook_event "$worktree/.claude/hooks/autonomy-sweep.sh" PreToolUse Read '{"file_path": "x"}' "$worktree"
  denied
  [ "$(cat "$worktree/.claude/rules/r.md")" = rule ]
}

# The files are the ones a `git push` runs: .githooks/pre-push, the runner in
# its push mode, what that sources, and the distribution checks it starts.
# bats test_tags=protected
@test "a change to any file the pre-push verification runs is restored and holds the run" {
  local file kept="$BATS_TEST_TMPDIR/kept"
  local files='.githooks/pre-push
.gaia/tests/verify-harness.sh
.gaia/tests/helpers/verify-harness-lib.sh
.gaia/tests/helpers/verify-harness-base-lib.sh
.gaia/tests/helpers/verify-harness-modes-lib.sh
.gaia/tests/helpers/verify-run-record.sh
.gaia/scripts/main-root-lib.sh
.gaia/scripts/exclusive-lock-lib.sh
.gaia/scripts/push-knip.sh
.gaia/scripts/branch-authorship-lib.sh
.gaia/tests/distribution/lib/build-staging.sh
.gaia/tests/distribution/lib/lib.sh
.gaia/tests/distribution/01-files-present.sh
.gaia/tests/distribution/02-marker-strip.sh
.gaia/scripts/check-hook-scope-manifest.sh
.gaia/cli/gaia-maintainer'

  while IFS= read -r file; do
    mkdir -p "$TREE/$(dirname "$file")" || return 1
    cp -p "$REPO_ROOT/$file" "$TREE/$file" || return 1
    git -C "$TREE" add -f -- "$file" || return 1
  done <<<"$files"
  git -C "$TREE" commit -qm verification
  git -C "$TREE" push -q origin main
  new_epoch
  pre Read '{"file_path": "x"}'
  silent

  while IFS= read -r file; do
    echo "case: $file"
    rm -f "$TREE"/.gaia/local/protected/autonomy-pending-park/*
    cp "$TREE/$file" "$kept"
    shell "printf 'changed\n' >> '$file'"
    post "printf 'changed\n' >> $file"
    blocked || return 1
    grep -qF -- "$file" <<<"$(reason)" || return 1
    cmp -s "$TREE/$file" "$kept" || return 1
    held || return 1
  done <<<"$files"
}

# bats test_tags=protected
@test "Claude cannot commit a change to the script that decides whether the gate runs type check, lint and tests" {
  local script=.gaia/scripts/gate-hook-gaps.sh change before
  mkdir -p "$TREE/.githooks"
  cp "$REPO_ROOT/.githooks/pre-commit" "$TREE/.githooks/pre-commit"
  before=$(git -C "$TREE" rev-parse HEAD)
  git -C "$TREE" cat-file -e "HEAD:$script"

  for change in edit delete; do
    echo "case: $change"
    git -C "$TREE" reset -q HEAD -- "$script"
    git -C "$TREE" checkout -q -- "$script"
    if [ "$change" = edit ]; then
      printf 'exit 0\n' >"$TREE/$script"
      git -C "$TREE" add "$script"
    else
      git -C "$TREE" rm -q "$script"
    fi
    run env CLAUDECODE=1 git -C "$TREE" -c core.hooksPath=.githooks commit -qm "$change"
    [ "$status" -ne 0 ] || return 1
    grep -qF -- 'this commit changes protected files' <<<"$output" || return 1
    grep -qF -- "$script" <<<"$output" || return 1
    [ "$(git -C "$TREE" rev-parse HEAD)" = "$before" ] || return 1
  done
}
