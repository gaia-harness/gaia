#!/usr/bin/env bats
# How the autonomy gate reads a glob, brace or group word: what it expands, what
# it cannot, and which verdict each gets. The case that such a word reaching a
# protected path is denied from the raw pre-filter on is in
# autonomy-gate-guarded-spellings.bats.

setup() {
  # shellcheck disable=SC2034 # read by the tree helper sourced below
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  . "$BATS_TEST_DIRNAME/../helpers/autonomy-gate-tree.sh"
}

@test "under autonomy, a quoted \$, backtick or ~ the shell never expands leaves a glob-looking word its verdict" {
  local command
  glob_tree
  for command in "awk '\$1 ~ /x*/' out/*.log > out/y.txt" "sed -i 's/\\\$v/[x]/' out/*.log" \
    "grep -E '~/x*|\`y\`' out/*.log > out/y.txt" "rm -f '~'/x*"; do
    echo "case: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    silent
  done
}

# bats test_tags=protected
@test "under autonomy, the pattern a \${...} operator matches with is not a glob, while a protected target or a globbed replacement beside it is refused" {
  local command
  glob_tree
  # The loop's bare `*` keeps the gate from reading every word as quoted.
  for command in 'for f in out/*.txt; do mv "$f" "${f%.*}.md"; done' \
    'for src in out/*.log; do cp "$src" "out/${src##*/}"; done' \
    'for x in out/*.log; do cp "$x" "out/${x/a*/b}"; done' \
    'for x in out/*.log; do cp "$x" "out/${x//[0-9]/_}"; done' \
    'for f in out/*.txt; do mv "$f" "out/${f#*/}"; done' \
    'for f in out/*.txt; do mv "$f" "${f%%.*}.md"; done' \
    'for f in out/*.txt; do mv "$f" "${f%[0-9]}.md"; done' \
    'for x in out/*.log; do cp "$x" "out/${x/#a?/b}"; done' \
    'for x in out/*.log; do cp "$x" "out/${x/%.*/.md}"; done' \
    'for x in out/*.log; do cp "$x" "out/${x/a*}"; done'; do
    echo "case: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    silent
  done
  for command in 'for f in out/*.txt; do mv "$f" CLAUDE.md; done' 'rm -f ${x%.*} CLAUDE.m?' \
    'rm -f ${x/y/.claude/a*}' 'rm -f ${x//y/.claude/a*}' 'rm -f ${x%.*}/.claude/a*'; do
    echo "case: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    denied
    [[ "$(jq -r '.hookSpecificOutput.permissionDecisionReason' <<<"$output")" == *"governs the harness"* ]] || return 1
  done
  for command in 'rm -f ${x/y/.c*}' 'rm -f ${x%.*}/*.log'; do
    echo "case: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    denied
    [[ "$(jq -r '.hookSpecificOutput.permissionDecisionReason' <<<"$output")" == *"could not verify this command"* ]] || return 1
  done
}

# `/bin:$PATH` runs the gate under macOS's own bash 3.2, which every adopter on
# macOS has; elsewhere it is the host's bash.
@test "under autonomy, the expansion reading gives the same verdicts under the system bash" {
  local command
  glob_tree
  for command in 'rm -f $D/*.log' "rm -f \$'.c'*/agents/a.md" 'rm -f "$(pwd)"/.c*' 'rm -f ~/*.log' 'echo x > $D/x.?'; do
    echo "case: $command"
    system_call "$command"
    denied
    [[ "$(jq -r '.hookSpecificOutput.permissionDecisionReason' <<<"$output")" == *"could not verify this command"* ]] || return 1
  done
  for command in "awk '\$1 ~ /x*/' out/*.log > out/y.txt" "rm -f '~'/x*" \
    'for f in out/*.txt; do mv "$f" "${f%.*}.md"; done'; do
    echo "case: $command"
    system_call "$command"
    silent
  done
}

@test "under autonomy, a call written f(x) that names no protected path keeps its verdict, read-only or writing elsewhere" {
  local command
  glob_tree
  for command in $'python3 - <<EOF\nprint(len("x"))\nopen("out/x.log").read()\nEOF' \
    $'python3 - <<EOF\nwith open("out/y.txt", "w") as f: f.write(str(3*2))\nprint(f)\nEOF' \
    'echo "f(x)" > out/x.txt' \
    $'python3 - <<EOF > out/r.txt\nprint(len("x"))\nopen("out/x.log")\nif (a|b): pass\nEOF' \
    'cat out/x.log > out/y; echo print(x)' 'echo "$(date)" | grep -E "(foo|bar)" > out/x.txt' \
    "sed -i 's/ *\$//' out/x.log" 'rm -f ${TMPDIR}/x.log; echo $?' 'rm -f out/(x|y).log'; do
    echo "case: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    silent
  done
  echo "case: a group beside a write the statement splitter declines, under /bin/bash"
  system_call 'rm -f out/(x|y).log'
  silent
}

# A quoted stem leaves the first set unread. With only the group's inside quoted,
# the word still widens to a pattern that matches CLAUDE.md, so it parks.
QUOTED_GROUP_UNREAD_COMMANDS=('rm -f "CLAUDE".(md|)' "rm -f 'CLAUDE'.(md|)" 'cp out/x.log "CLAUDE".m@(d)')
QUOTED_GROUP_PROTECTED_COMMANDS=('rm -f CLAUDE.(m"d"|)')

# quoted_group_refused <command> <expected reason> <call|system>: the command is
# denied with that reason.
quoted_group_refused() {
  local expected="$2"
  echo "case: $1"
  if [ "$3" = system ]; then
    system_call "$1"
  else
    call Bash "$(jq -nc --arg command "$1" '{command: $command}')"
  fi
  denied && [[ "$(jq -r '.hookSpecificOutput.permissionDecisionReason' <<<"$output")" == *"$expected"* ]]
}

# bats test_tags=protected
@test "under autonomy, a group joined to a quoted span beside a write is refused under bash 4 or later" {
  local command
  [ "$(bash -c 'printf %s "${BASH_VERSINFO[0]}"')" -ge 4 ] || skip 'the PATH bash is older than 4'
  glob_tree
  for command in "${QUOTED_GROUP_UNREAD_COMMANDS[@]}"; do
    quoted_group_refused "$command" 'could not verify this command' call
  done
  for command in "${QUOTED_GROUP_PROTECTED_COMMANDS[@]}"; do
    quoted_group_refused "$command" 'governs the harness' call
  done
}

# bats test_tags=protected
@test "under autonomy, a group joined to a quoted span beside a write is refused under bash 3.2" {
  local command
  [ "$(/bin/bash -c 'printf %s "${BASH_VERSINFO[0]}.${BASH_VERSINFO[1]}"')" = 3.2 ] || skip '/bin/bash is not 3.2 on this host'
  glob_tree
  for command in "${QUOTED_GROUP_UNREAD_COMMANDS[@]}"; do
    quoted_group_refused "$command" 'could not verify this command' system
  done
  for command in "${QUOTED_GROUP_PROTECTED_COMMANDS[@]}"; do
    quoted_group_refused "$command" 'governs the harness' system
  done
}

@test "under autonomy, braces the shell does not expand and glob characters it reads quoted stay literal, while a protected target beside them is refused" {
  local command
  glob_tree
  for command in "find out -name '*.log' -exec rm {} +" "echo '{}' | tee out/x.json" 'xargs -I{} cp {} out/' \
    "echo '*' | tee out/x.json" 'echo "export * from" > out/x.ts "$(true)"'; do
    echo "case: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    silent
  done
  for command in "find out -name '*.log' -exec rm {} + CLAUDE.md" "echo '{}' | tee CLAUDE.md" 'xargs -I{} cp {} .claude/agents/a.md' \
    "echo '*' | tee CLAUDE.md"; do
    echo "case: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    denied
    [[ "$(jq -r '.hookSpecificOutput.permissionDecisionReason' <<<"$output")" == *"governs the harness"* ]] || return 1
  done
}

# BASH_ENV hides globstar from the gate, as bash 3.2 lacks it, so every host
# reaches that branch. The unverified cases show the hiding took.
# bats test_tags=protected
@test "under autonomy, a write through a ** word bash cannot expand is refused, parked when it names a guarded spelling or another of its patterns reaches a protected path, and unverified otherwise" {
  local command tool
  glob_tree
  printf '%s\n' 'shopt() { case "$*" in *globstar*) return 1 ;; esac; builtin shopt "$@"; }' \
    >"$BATS_TEST_TMPDIR/no-globstar.sh"
  export BASH_ENV="$BATS_TEST_TMPDIR/no-globstar.sh"
  for tool in Bash Monitor; do
    for command in 'rm -f .claude/**/a.md' 'rm -f .claude/**' 'rm -f **/CLAUDE.md' \
      'rm -f .gaia/scripts/**/x.sh' 'echo x > .claude/**/a.md' 'cp out/x.log .claude/**/a.md'; do
      echo "case: $tool, parked: $command"
      call "$tool" "$(jq -nc --arg command "$command" '{command: $command}')"
      denied
      [[ "$(jq -r '.hookSpecificOutput.permissionDecisionReason' <<<"$output")" == *"governs the harness"*"autonomy-park.sh --reason question"* ]] || return 1
    done
    for command in 'rm -f out/**/*.log' 'rm -f **/*.log' 'rm -f **/a.md' 'rm -f out/**' 'rm -f **' 'rm -f out/***/x.log' \
      'echo x > out/**/x.log' 'echo x | tee out/**/x.log' 'cp out/x.log out/**/y.log' \
      'mv out/**/x.log out/y.log' 'rm -f {out,tmp}/**/x.log'; do
      echo "case: $tool, unverified: $command"
      call "$tool" "$(jq -nc --arg command "$command" '{command: $command}')"
      denied
      [[ "$(jq -r '.hookSpecificOutput.permissionDecisionReason' <<<"$output")" == *"could not verify this command"* ]] || return 1
      grep -q 'autonomy-park' <<<"$output" && return 1
    done
  done
  true
}

# BASH_ENV hides globstar from the gate, as bash 3.2 lacks it, so every host
# reaches that branch. The unverified case shows the hiding took.
@test "under autonomy, a ** that is not a whole path segment passes where bash has no globstar" {
  local command
  glob_tree
  printf '%s\n' 'shopt() { case "$*" in *globstar*) return 1 ;; esac; builtin shopt "$@"; }' \
    >"$BATS_TEST_TMPDIR/no-globstar.sh"
  export BASH_ENV="$BATS_TEST_TMPDIR/no-globstar.sh"
  call Bash '{"command":"rm -f out/**/*.log"}'
  denied
  [[ "$(jq -r '.hookSpecificOutput.permissionDecisionReason' <<<"$output")" == *"could not verify this command"* ]] || return 1
  call Bash '{"command":"rm -f .claude/**/a.md"}'
  denied
  [[ "$(jq -r '.hookSpecificOutput.permissionDecisionReason' <<<"$output")" == *"governs the harness"* ]] || return 1
  for command in $'python3 - <<EOF > out/r.txt\nx = 2**8\nEOF' $'python3 - <<EOF > out/r.txt\ndef f(**kwargs): pass\nEOF'; do
    echo "case: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    silent
  done
}

@test "under autonomy, a glob word whose every match is outside the protected set passes" {
  local command
  glob_tree
  for command in 'rm -f out/*.log' 'rm -f out/{x,y}.log' 'ls *.md' 'rm -f nothing*here' 'rm -rf ou*' \
    'cp out/x.log ap?s/web' 'mv out/x.log .c*/'; do
    echo "case: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    silent
  done
}

# refused_as_protected: the last call was denied because a protected path is
# reached, not because the command could not be verified.
refused_as_protected() {
  denied && [[ "$(jq -r '.hookSpecificOutput.permissionDecisionReason' <<<"$output")" == *"governs the harness"* ]]
}

# linked_checkouts: glob_tree with a linked worktree under .claude/worktrees
# (INNER) and one beside the main checkout (OUTER), each holding protected
# folders and an unprotected `out`.
linked_checkouts() {
  local checkout
  glob_tree
  INNER="$TREE/.claude/worktrees/wt"
  OUTER="$BATS_TEST_TMPDIR/outer-lane"
  git -C "$TREE" -c user.email=gaia-test@example.com -c user.name='GAIA Test' -c commit.gpgsign=false \
    commit -q --allow-empty -m base
  git -C "$TREE" worktree add -q --detach "$INNER"
  git -C "$TREE" worktree add -q --detach "$OUTER"
  for checkout in "$INNER" "$OUTER"; do
    mkdir -p "$checkout/.claude/agents" "$checkout/.claude/rules" "$checkout/.claude/hooks" \
      "$checkout/.gaia/scripts" "$checkout/apps/web" "$checkout/out"
    cp "$REPO_ROOT/apps/web/gaia.package.json" "$checkout/apps/web/"
    ln -s "$TREE/.gaia/local" "$checkout/.gaia/local"
  done
}

# call_from <directory> <command>: a Bash call through the tree's gate from a
# session in that directory.
call_from() {
  local payload
  echo "case: from $1: $2"
  payload=$(jq -nc --arg command "$2" --arg cwd "$1" \
    '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: $command}}')
  run bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOK"
}

# bats test_tags=protected
@test "under autonomy, a glob or brace word that matches a checkout root, the main checkout's worktrees folder or a protected folder in a linked worktree is refused" {
  local command
  linked_checkouts
  for command in \
    'rm -rf ../tre*' 'rm -rf ../{tree,nothing}' \
    'rm -rf .claude/worktrees/w?' 'rm -rf .claude/worktrees/{wt,nothing}' \
    'rm -rf ../outer-l*' 'rm -rf ../{outer-lane,nothing}' 'mv ../outer-l?ne out/' \
    'rm -rf .claude/work*' 'rm -rf .claude/{worktrees,nothing}' 'mv .claude/worktre?s out/' \
    'rm -rf .claude/worktrees/wt/.c*' 'rm -rf .claude/worktrees/wt/.claude/ag*' \
    'rm -rf .claude/worktrees/wt/.claude/{rules,nothing}' 'rm -rf .claude/worktrees/wt/.gaia/scr*' \
    'rm -rf .claude/worktrees/wt/ap?s/w?b' \
    'rm -rf ../outer-lane/.c*' 'rm -rf ../outer-lane/.claude/rul?s' \
    'rm -rf ../outer-lane/.claude/{hooks,nothing}' 'rm -rf ../outer-lane/.gaia/{scripts,nothing}' \
    'rm -rf ../outer-lane/ap*'; do
    call_from "$TREE" "$command"
    refused_as_protected || return 1
  done
  # The same three kinds of folder, from a session inside a linked worktree.
  for command in 'rm -rf ../../../../tre*' 'rm -rf ../../work*' 'rm -rf ../../../../outer-l*' \
    'rm -rf ../../../../outer-lane/.c*'; do
    call_from "$INNER" "$command"
    refused_as_protected || return 1
  done
  # An unprotected folder in a linked worktree passes, so the refusals above
  # come from what each word matches.
  for command in 'rm -rf .claude/worktrees/wt/ou*' 'rm -rf ../outer-lane/ou*'; do
    call_from "$TREE" "$command"
    silent || return 1
  done
  call_from "$INNER" 'rm -rf ou*'
  silent
}

# Each word matches nothing protected from the tree's root, so only the earlier
# directory change makes it unverifiable: the same words pass without one.
# bats test_tags=protected
@test "under autonomy, a write through a relative glob or brace word in a command holding cd, pushd, popd or env -C anywhere, in any quoting, is refused" {
  local command
  glob_tree
  for command in 'cd out && rm -f *.log' 'pushd out && rm -f *.log' \
    'cd out && rm -f x.?' 'cd out && rm -f [xy].log' \
    'cd out && rm -f {x,y}.log' 'pushd out && rm -f {x,y}.log' \
    'cd .claude && rm -f ag*/a.md' 'pushd .claude && rm -f {agents,nothing}/a.md' \
    'cd out; echo y > *.log' 'cd out && echo y | tee *.log' \
    'pushd out && cp x.log *.bak' 'cd out && mv *.log y.txt' \
    $'cd out\nrm -f *.log' '(cd out && rm -f *.log)' \
    'builtin cd out && rm -f *.log' 'command pushd out && rm -f *.log' \
    'if true; then cd out; fi; rm -f *.log' \
    'if cd out; then rm -f *.log; fi' 'while cd out; do rm -f *.log; break; done' \
    '! cd out || rm -f *.log' 'time cd out && rm -f *.log' \
    '\cd out && rm -f *.log' "'cd' out && rm -f *.log" 'X=1 cd out && rm -f *.log' \
    'case x in x) cd out;; esac; rm -f *.log' 'popd && rm -f *.log' \
    'env -C out rm -f *.log' 'for i in 1 2; do rm -f *.log; cd out; done' \
    '"cd" out && rm -f *.log' "c''d out && rm -f *.log" 'c""d out && rm -f *.log' 'c\d out && rm -f *.log' \
    "\$'cd' out && rm -f *.log" '$"cd" out && rm -f *.log' \
    "'pushd' out && rm -f *.log" '"pushd" out && rm -f *.log' 'pu\shd out && rm -f *.log' \
    "'popd' && rm -f *.log" '"popd" && rm -f *.log' 'po""pd && rm -f *.log' '\popd && rm -f *.log' \
    "'env' -C out rm -f *.log" '"env" -C out rm -f *.log' 'e\nv -C out rm -f *.log' \
    "env '-C' out rm -f *.log" 'env -"C" out rm -f *.log' 'env \-C out rm -f *.log' \
    'env -Cout rm -f *.log' 'env -i -C out rm -f *.log' 'env -iC out rm -f *.log' \
    'rm -f *.log; cd out' 'rm -f *.log && pushd out' 'rm -f *.log; popd' 'rm -f *.log; env -C out true' \
    'echo "then cd" > out/y.txt && rm -f *.log' "echo 'popd' > out/y.txt; rm -f {x,y}.log" \
    'bash -c "cd out" && rm -f *.log' "\$'\\x63d' out && rm -f *.log"; do
    echo "case: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    denied || return 1
    [[ "$(jq -r '.hookSpecificOutput.permissionDecisionReason' <<<"$output")" == *"could not verify this command"* ]] || return 1
    grep -q 'autonomy-park' <<<"$output" && return 1
  done
  for command in 'rm -f *.log' 'rm -f x.?' 'rm -f [xy].log' 'rm -f {x,y}.log' 'echo y > *.log'; do
    echo "case, no directory change: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    silent || return 1
  done
}

# Each refused command differs from a passing one only in what it writes inside
# the folder the glob names.
# bats test_tags=protected
@test "under autonomy, a lone cp or mv into a glob-named folder is refused when anything it writes there is a protected path, a protected folder or a checkout root, and passes otherwise" {
  local command
  glob_tree
  # The destination folders are absent here, so only the path being written
  # shows that the command would create a protected folder or file.
  mkdir -p "$TREE/out/rules" "$TREE/out/.claude" "$TREE/out/h" "$TREE/out/plain"
  for command in 'cp -R out/rules .c*/' 'cp -R out/.claude ap?s/web' 'mv out/rules .c*'; do
    echo "case, creates a protected folder: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    refused_as_protected || return 1
  done
  rm -rf "$TREE/out/h"
  ln -s ../.claude/hooks "$TREE/out/h"
  ln -s ../../CLAUDE.md "$TREE/apps/web/linked.md"
  for command in 'cp out/x.log ou?/h' 'cp out/linked.md ap?s/web' 'cp out/Settings.json .cl?ude'; do
    echo "case, writes through a symlink or another case: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    refused_as_protected || return 1
  done
  mkdir -p "$TREE/.claude/hooks" "$TREE/apps/web/.claude" "$TREE/apps/web/plain" \
    "$TREE/out/agents" "$TREE/out/hooks" "$TREE/out/scripts" "$TREE/out/web" \
    "$TREE/out/pack"
  touch "$TREE/out/CLAUDE.md" "$TREE/out/settings.json" "$TREE/out/loop.md" "$TREE/out/pack/CLAUDE.md"
  for command in 'cp out/x.log ap?s/web' 'mv out/x.log .c*/' 'cp -R out/plain ap?s/web'; do
    echo "case, writes nothing guarded: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    silent || return 1
  done
  for command in \
    'cp out/CLAUDE.md ap?s/web' 'mv out/CLAUDE.md ap?s/web/' 'cp -f out/CLAUDE.md ap?s/web' \
    'cp out/x.log out/CLAUDE.md ap?s/web' 'mv out/CLAUDE.md out/x.log ap?s/web' \
    'cp out/settings.json .c*' 'mv out/loop.md .c*/' \
    'cp -R out/.claude ap?s/web' 'cp -r out/hooks .c*/' 'mv out/agents .c*' 'mv out/scripts .gai?' \
    'mv out/web ap?s' 'cp -R out/plain out/.claude ap?s/web' \
    'cp -R out/pack/ ap?s/web' 'cp -R out/pack/. ap?s/web' 'cp out/CLAUD* ap?s/web'; do
    echo "case, writes a guarded path: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    refused_as_protected || return 1
  done
  # A linked checkout outside every protected folder, alone in the folder the
  # glob names, and one under .claude/worktrees.
  git -C "$TREE" -c user.email=gaia-test@example.com -c user.name='GAIA Test' -c commit.gpgsign=false \
    commit -q --allow-empty -m base
  git -C "$TREE" worktree add -q --detach "$BATS_TEST_TMPDIR/lanes/far-lane"
  git -C "$TREE" worktree add -q --detach "$TREE/.claude/worktrees/wt"
  ln -s ../../lanes/far-lane "$TREE/out/to-lane"
  mkdir -p "$TREE/out/src/far-lane" "$TREE/out/src/to-lane" "$TREE/out/far-lane" "$TREE/out/wt"
  for command in 'cp out/x.log ../lan?s' 'cp -R out/plain ../lan?s'; do
    echo "case, writes beside a checkout root: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    silent || return 1
  done
  for command in 'cp -R out/src/far-lane ../lan?s' 'mv out/far-lane ../lan?s' \
    'mv out/wt .claude/worktre?s' 'cp -R out/src/to-lane ou?' \
    'mv out/Far-Lane ../lan?s' 'cp -R out/Rules .c*/'; do
    echo "case, writes a checkout root, or a protected folder in another case: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    refused_as_protected || return 1
  done
}
