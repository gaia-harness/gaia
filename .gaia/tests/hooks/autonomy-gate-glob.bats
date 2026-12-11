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
  for command in 'rm -f out/*.log' 'rm -f out/{x,y}.log' 'ls *.md' 'rm -f nothing*here' 'rm -rf ou*'; do
    echo "case: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    silent
  done
}
