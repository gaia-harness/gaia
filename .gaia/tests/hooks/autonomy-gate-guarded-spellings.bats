#!/usr/bin/env bats
# The autonomy gate reads its guarded spellings from one library. Each test runs
# a copy of the gate in a scratch tree; the tests that drop a spelling from its
# library fail for a reader that kept its own copy of the list.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  SPELLINGS_LIBRARY='.claude/hooks/lib/autonomy-guarded-spellings.sh'
}

# spellings_tree: a git tree holding a copy of the gate, its
# libraries and its protected set, with the switch live. TREE and HOOK name it.
spellings_tree() {
  TREE="$BATS_TEST_TMPDIR/tree"
  mkdir -p "$TREE/.claude/hooks" "$TREE/.gaia/local/protected"
  cp "$REPO_ROOT/.claude/hooks/autonomy-gate.sh" "$TREE/.claude/hooks/"
  cp -R "$REPO_ROOT/.claude/hooks/lib" "$TREE/.claude/hooks/lib"
  cp -R "$REPO_ROOT/.gaia/scripts" "$TREE/.gaia/scripts"
  cp "$REPO_ROOT/.gaia/autonomy-protected-paths.json" "$TREE/.gaia/"
  git -C "$TREE" init -q -b main
  jq -n '{enabled: true, expires_at: (now + 3600 | todate), may_merge: false}' >"$TREE/.gaia/local/protected/autonomy.json"
  HOOK="$TREE/.claude/hooks/autonomy-gate.sh"
}

# drop_spelling <spelling>: remove one spelling from the tree's library, and
# prove it went, so a no-op edit cannot pass for a removal.
drop_spelling() {
  local library="$TREE/$SPELLINGS_LIBRARY"
  sed -i.bak "s#'$1' ##" "$library"
  rm -f "$library.bak"
  ! bash -c '. "$1"; printf "%s\n" "${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]}"' _ "$library" | grep -qxF -- "$1"
}

# call <tool> <tool_input-json> [PATH]: run the tree's gate on one call from its root.
call() {
  local payload
  payload=$(jq -nc --arg tool "$1" --argjson input "$2" --arg cwd "$TREE" \
    '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: $tool, tool_input: $input}')
  run env PATH="${3:-$PATH}" bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOK"
}

# system_call <command>: a Bash call through the tree's gate under `/bin/bash`,
# whose job-control notice for the killed watchdog goes to stderr, so stderr is
# dropped to leave the verdict alone.
system_call() {
  local payload
  payload=$(jq -nc --arg command "$1" --arg cwd "$TREE" \
    '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: $command}}')
  run env PATH="/bin:$PATH" bash -c 'printf "%s" "$1" | bash "$2" 2>/dev/null' _ "$payload" "$HOOK"
}

denied() {
  [ "$status" -eq 0 ] || return 1
  [ "$(jq -r '.hookSpecificOutput.permissionDecision' <<<"$output")" = deny ]
}
silent() { [ "$status" -eq 0 ] && [ -z "$output" ]; }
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

# glob_tree: spellings_tree with protected files a glob can reach from its
# root, and an unprotected one beside them. The package descriptor lets the gate
# read the protected set, which it otherwise refuses every write for.
glob_tree() {
  spellings_tree
  mkdir -p "$TREE/.claude/agents" "$TREE/out" "$TREE/apps/web"
  cp "$REPO_ROOT/apps/web/gaia.package.json" "$TREE/apps/web/"
  touch "$TREE/CLAUDE.md" "$TREE/.claude/agents/a.md" "$TREE/out/x.log"
  fail_loud_scans
}

# fail_loud_scans: make the tree's gate exit 3 when its scan child fails or
# outruns the deadline, which it otherwise answers with the same deny as a
# command it refused to read.
fail_loud_scans() {
  local source marker='if [ "$scan_status" -ne 0 ]; then'
  local replacement='if [ "$scan_status" -ne 0 ]; then exit 3; fi; if false; then'
  source=$(<"$HOOK")
  [[ "$source" == *"$marker"* ]] || return 1
  printf '%s\n' "${source/"$marker"/$replacement}" >"$HOOK"
}

# bats test_tags=protected
@test "under autonomy, a glob or brace word that can reach a protected path is denied, from the raw pre-filter on" {
  local command
  glob_tree
  # `m*(.)` (a zsh qualifier) and `m@(d)?` (an extglob) reach the same `(` rule.
  for command in 'rm -f CLAUDE.m?' 'rm -f CLAUDE.[m]d' 'rm -f ?claude/agents/a.md' 'rm -f .c*/agents/a.md' \
    'rm -f .claude/agen*/a.md' 'rm -f .claude/nomatch*/a.md' 'rm -f {CLAUDE,README}.md' 'rm -f *' \
    'rm -f **/a.md' 'rm -f CLAUDE.m*(.)' 'echo x > CLAUDE.m?' 'cp out/x.log CLAUDE.m?' \
    'cp out/x.log CLAUDE.m@(d)?' 'rm -f .claude{/agents,}/a.md' 'rm * "$(true)"' \
    'rm -f {.,x}/CLAUDE.m?' 'rm -f .*/CLAUDE.m?' 'rm -f CLAUDE.(md|x)' 'rm -f CLAUDE.!(x)' \
    'rm -f (.claude/agents)/a.md' 'rm "CLAUDE.m"? "$(true)"' 'rm -r .claude/a*' 'mv .claude/ag?nts out/' \
    'rm -f .claude/(agents|x)/a.md "$(true)"' 'rm -f CLAUDE.("md"|x)' 'rm -f (.claude/agents|x)/a.md' \
    'rm -f $D/.claude/a*' 'rm -f ${D}/.claude/a*' 'rm -f "$(echo out)"/.claude/a*' 'rm -f $(echo out)/.claude/a*' \
    'rm -f `pwd`/.claude/a*' 'rm -f ~/.claude/a*' 'rm -f ~+/.claude/a*' 'echo x | tee ~+/CLAUDE.md*' \
    'rm -f $D/{CLAUDE.md,x}'; do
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
# the stem still widens to a pattern that matches CLAUDE.md, so it parks.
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
@test "under autonomy, a write through a ** word bash cannot expand is refused, parked when it names a guarded spelling and unverified otherwise" {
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
    for command in 'rm -f out/**/*.log' 'rm -f **/*.log' 'rm -f out/**' 'rm -f **' 'rm -f out/***/x.log' \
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
# reaches that branch. The refused case shows the hiding took.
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
  for command in 'rm -f out/*.log' 'rm -f out/{x,y}.log' 'ls *.md' 'rm -f nothing*here'; do
    echo "case: $command"
    call Bash "$(jq -nc --arg command "$command" '{command: $command}')"
    silent
  done
}
