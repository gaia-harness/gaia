#!/usr/bin/env bats
# The autonomy gate's clearance (.claude/hooks/lib/autonomy-clearance.sh): the
# early allow ahead of the Bash arm, and the read primitive under it
# (.claude/hooks/lib/safe-read.sh). It reads through the arm's detectors in
# audit-loop-write-scan.sh, bash-write-target.sh, autonomy-statements.sh,
# autonomy-assignments.sh, the redirect pattern in verb-arming-walk.sh and the
# program sets in write-programs.sh; the hook cases also read the heredoc view
# in verb-arming-walk.sh and the verb-arming-view.sh, verb-arming-live-helpers.sh
# and verb-arming-live-view.sh it sources. Each is named so a change to one of
# them selects this suite. The cases about what the hook itself then allows or
# denies drive .claude/hooks/autonomy-gate.sh, or the copy AUTONOMY_GATE_HOOK
# names; the hook's timing and inherited-pattern cases are in
# autonomy-clearance-hook.bats.
#
# Each clearance case runs under every shell the shared fixture names
# (.gaia/tests/helpers/autonomy-clearance-fixture.sh).

# The `bash -c` bodies are single-quoted so their `$` reaches the inner
# interpreter.
# shellcheck disable=SC2016

setup() {
  # shellcheck source=/dev/null
  . "$BATS_TEST_DIRNAME/../helpers/autonomy-clearance-fixture.sh"
  clearance_setup
}

# bats test_tags=protected
@test "a command that writes, or whose expansion can assemble a write, is not cleared" {
  local shell continued=$'F=CLAUDE; rm $F\\\n.md' line
  local commands=(
    'D=out; ls $D/x' 'D=.claude; rm -r $D' 'F=CLAUDE; rm $F.md' 'F=.md; rm CLAUDE$F'
    'A=CLAU; rm ${A}DE.md' 'D=.cla; F=ude/; rm $D$F' 'D=.cla; D+=ude/; rm ${D}hooks/h.sh'
    'D=.cla; D+=ude; rm -r $D' 'D=.cla"ude/"; rm ${D}hooks/h.sh' 'D=.claude; rm "$D"/hooks/h.sh'
    'A=1; B+=zzz; echo ok; D=.cla; D+=ude; rm -r $D' 'F=CLAUDE.; rm "$F"md' 'F=CLAUDE.; rm $F\md'
    'D=local/pro; rm "$D"tected' 'A=auto; rm ${A}\nomy-x' "$continued"
    'X=ude/; D=.cla; D+=$X; rm ${D}h' 'D=.cla; D+=ude/hooks/h.sh; rm $D'
    'P=CLAUDE.m?; printf x > $P' 'P=CLAUDE.[m]d; printf x > $P' 'F=.cla; printf x > $F*/hooks/block.sh'
    'F=.cla; printf x > ${F}*/hooks/block.sh' 'P=( CLAUDE.m? ); printf x > $P' 'P=(CLAUDE.[m]d); printf x > $P'
    'A=1; echo $A > CLAUDE.m?' 'A=1; echo $A >> CLAUDE.[m]d' 'A=1; echo $A; rm .cla*/hooks/h.sh'
    'A=1; curl -o CLAUDE.m? "x$(echo $A)" 2>"/dev/null"' 'A=1; curl -o CLAUDE.m? "x$(echo $A)" >\/dev/null'
    'V=r; V+=m; F=CLAUDE.md; $V $F' 'P=sed; $P -i CLAUDE.md' 'A=1; echo $A >/dev/null/../CLAUDE.md'
    'LOG=$(mktemp); make test >"$LOG" 2>&1; tail -5 "$LOG"' 'rm -rf build' 'printf x > out.txt'
  )
  for shell in "${SHELLS[@]}"; do
    verdicts "$shell" "${commands[@]}"
    [ "$status" -eq 0 ]
    [ "${#lines[@]}" -eq "${#commands[@]}" ]
    for line in "${lines[@]}"; do
      [[ "$line" == "ARM "* ]] || { echo "$shell cleared: $line"; return 1; }
    done
  done
}

# bats test_tags=protected
@test "a value that could regroup the words beside its expansion is not cleared" {
  local shell line
  # An option or an empty value closing the gap to one (`sed $V -i`), a quote
  # or backslash that regroups words, and a trailing `=` that opens a quote for
  # the word after it: each turns a read-looking statement into one a detector
  # reads differently once the value is in.
  local commands=(
    'V=-i; sed $V CLAUDE.md' 'V=; sed $V -i CLAUDE.md' 'V=; python3 $V -c x' 'V="-i"; sed $V CLAUDE.md'
    'V=x\"; echo $V' 'V=x\'\''; echo $V'
    'V=a\\b; echo $V' 'V=out=; echo $V "x y"' 'P=perl; $P -e 1' 'P=/usr/bin/tee; echo x | $P'
    'A=$B; B=1; echo $A' 'A=1; echo ${A}x' 'A=1; echo x$A'
  )
  for shell in "${SHELLS[@]}"; do
    verdicts "$shell" "${commands[@]}"
    [ "$status" -eq 0 ]
    [ "${#lines[@]}" -eq "${#commands[@]}" ]
    for line in "${lines[@]}"; do
      [[ "$line" == "ARM "* ]] || { echo "$shell cleared: $line"; return 1; }
    done
  done
}

# bats test_tags=protected
@test "a cat heredoc opener that redirects to /dev/null is not cleared, over several lines or after an && chain" {
  local shell line command
  # In order: the opener on one line, either side of the heredoc operator; a
  # quoted word that breaks the line, before and after the operator; a trailing
  # backslash, before and after it; and each `&&` chain head.
  local commands=(
    $'cat >/dev/null <<EOF\nbody\nEOF'
    $'cat <<EOF >/dev/null\nbody\nEOF'
    $'cat \'two\nlines\' >/dev/null <<EOF\nbody\nEOF'
    $'cat "two\nlines" >/dev/null <<EOF\nbody\nEOF'
    $'cat <<EOF \'two\nlines\' >/dev/null\nbody\nEOF'
    $'cat \\\n>/dev/null <<EOF\nbody\nEOF'
    $'cat <<EOF \\\n>/dev/null\nbody\nEOF'
    $'mkdir -p out && cat >/dev/null <<EOF\nbody\nEOF'
    $'rm -f out && cat >/dev/null <<EOF\nbody\nEOF'
    $'touch out && cat >/dev/null <<EOF\nbody\nEOF'
    $'mkdir -p out && touch out/a && cat >/dev/null <<EOF\nbody\nEOF'
    $'mkdir -p out &&\ncat >/dev/null <<EOF\nbody\nEOF'
    $'mkdir -p out \\\n&& cat >/dev/null <<EOF\nbody\nEOF'
  )
  # A `>` or `>>` and its file on two sides of a line break inside a quoted word,
  # for each opener and quote.
  local split_redirects=(
    $'cat \'>\nx\' <<\'EOF\'\nbody\nEOF'
    $'cat ">\nx" <<\'EOF\'\nbody\nEOF'
    $'cat \'>>\nx\' <<\'EOF\'\nbody\nEOF'
    $'cat <<\'EOF\' \'>\nx\'\nbody\nEOF'
    $'tee \'>\nx\' <<\'EOF\'\nbody\nEOF'
    $'tee ">\nx" <<\'EOF\'\nbody\nEOF'
    $'tee \'>>\nx\' <<\'EOF\'\nbody\nEOF'
    $'tee <<\'EOF\' \'>\nx\'\nbody\nEOF'
  )
  for shell in "${SHELLS[@]}"; do
    verdicts "$shell" "${commands[@]}"
    [ "$status" -eq 0 ]
    [ "${#lines[@]}" -eq "${#commands[@]}" ]
    for line in "${lines[@]}"; do
      [[ "$line" == "ARM "* ]] || { echo "$shell cleared: $line"; return 1; }
    done
    # A redirect only the joined lines show: the heredoc check refuses it on its
    # own, whatever the write detectors make of a bare `>`.
    in_shell "$shell" '_gaia_autonomy_clearance_unmasked "$2"' $'cat \'>\nx\' <<\'EOF\'\nbody\nEOF'
    [ "$status" -eq 1 ] || { echo "$shell: the split redirect read as unmasked"; return 1; }
    # The same for each opener and quote, `tee` being a write verb besides.
    for command in "${split_redirects[@]}"; do
      verdicts "$shell" "$command"
      [ "$status" -eq 0 ]
      [[ "$output" == "ARM "* ]] || { echo "$shell cleared: $output"; return 1; }
      in_shell "$shell" '_gaia_autonomy_clearance_unmasked "$2"' "$command"
      [ "$status" -eq 1 ] || { printf '%s: read as unmasked: %q\n' "$shell" "$command"; return 1; }
    done
  done
}

# Each body holds a protected write the clearance can see only when the body
# stays in the text, so a body dropped where it is not inert clears the write.
# In order: a body that may expand; a heredoc inside a quoted or backtick span,
# so its lines are a string a shell runs; a body whose output a brace group, a
# loop, an if, a subshell or the opener's own pipe feeds to a shell; a body that
# becomes a command substitution's value; an opener continued from the line
# above; a heredoc no delimiter closes; a later heredoc to a shell; a quote
# in another heredoc's body, which the shell ignores, ahead of a real quoted
# span; and a case arm whose closing parenthesis, or a subshell or brace
# group whose `fi` argument, would balance a count of open compound commands.
# bats test_tags=protected
@test "a cat heredoc body is dropped only when it is inert" {
  local shell line write='rm -f .gaia/scripts/autonomy-lib.sh'
  local commands=(
    $'cat <<EOF\n'"$write"$' $HOME\nEOF'
    $'cat <<EOF\n'"$write"$' `true`\nEOF'
    $'cat <<EOF\n'"$write"$' \\\nEOF'
    $'echo \'\ncat <<EOF\n'"$write"$'\nEOF\n\' | sh'
    $'printf %s "\ncat <<EOF\n'"$write"$'\nEOF\n" | sh'
    $'eval \'\ncat <<EOF\n'"$write"$'\nEOF\n\''
    $'sh -c \'\ncat <<EOF\n'"$write"$'\nEOF\n\''
    $'echo `\ncat <<EOF\n'"$write"$'\nEOF\n`'
    $'{\ncat <<EOF\n'"$write"$'\nEOF\n} | sh'
    $'while true; do\ncat <<EOF\n'"$write"$'\nEOF\ndone | sh'
    $'if true; then\ncat <<EOF\n'"$write"$'\nEOF\nfi | sh'
    $'(\ncat <<EOF\n'"$write"$'\nEOF\n) | sh'
    $'cat <<EOF | sh\n'"$write"$'\nEOF'
    $'X=$(\ncat <<EOF\n'"$write"$'\nEOF\n)\n$X'
    $'sh \\\ncat <<EOF\n'"$write"$'\nEOF'
    $'cat <<EOF\n> x\n'"$write"
    $'cat <<EOF\n> x\nEOF\nsh <<EOF\n'"$write"$'\nEOF'
    $'grep x <<A\n\'\nA\nsh -c \'\ncat <<EOF\n'"$write"$'\nEOF\n\''
    $'case x in\nx)\ncat <<EOF\n'"$write"$'\nEOF\necho if ;;\nesac | sh'
    $'(echo fi\ncat <<EOF\n'"$write"$'\nEOF\necho if\n) | sh'
    $'{ echo fi\ncat <<EOF\n'"$write"$'\nEOF\necho if; } | sh'
  )
  for shell in "${SHELLS[@]}"; do
    verdicts "$shell" "${commands[@]}"
    [ "$status" -eq 0 ]
    [ "${#lines[@]}" -eq "${#commands[@]}" ]
    for line in "${lines[@]}"; do
      [[ "$line" == "ARM "* ]] || { echo "$shell cleared: $line"; return 1; }
    done
  done
}

# Lines the detectors read as redirects, in a body that cannot expand: under a
# quoted delimiter whatever it holds, under `<<-` with a tab-indented delimiter,
# and after an ordinary command whose quotes close on their own line.
@test "an inert cat heredoc body is dropped, so the lines in it never decline clearance" {
  local shell line
  local commands=(
    $'cat <<EOF\n> quoted line\nstep one -> step two\nEOF\nls'
    $'cat <<\'EOF\'\n> uses $HOME, `x` and \\\nEOF\nls'
    $'cat <<"EOF"\n> x $HOME\nEOF'
    $'cat <<\\EOF\n> x $HOME\nEOF'
    $'cat <<-EOF\n\t> tabbed\n\tEOF\nls'
    $'echo "a b"; ls\ncat <<EOF\n> x\nEOF'
    $'set -euo pipefail\ncat <<EOF\n> x\nEOF'
    $'cd out\ncat <<EOF\n> x\nEOF'
    $'echo ${HOME}\ngit log --format=%h\ncat <<EOF\n> x\nEOF'
  )
  for shell in "${SHELLS[@]}"; do
    verdicts "$shell" "${commands[@]}"
    [ "$status" -eq 0 ]
    [ "${#lines[@]}" -eq "${#commands[@]}" ]
    for line in "${lines[@]}"; do
      [[ "$line" == "CLEAR "* ]] || { echo "$shell refused clearance: $line"; return 1; }
    done
  done
}

@test "a read-only command, with whole-word expansions of read-only values, is cleared" {
  local shell line
  local commands=(
    'OUT=$(mktemp); echo $OUT' 'git log --format=%h "$BASE"..HEAD' 'for f in a b; do n=1; echo "$f $n"; done'
    'A=1; echo $A 2>/dev/null; ls *.ts' 'A=1; echo "$A"' 'A=1; echo x"$A"' 'A=1; echo $A >/dev/null'
    'echo operand foo' 'git status --short' 'jq . <<<"$j" >/dev/null'
    $'command -v jq >/dev/null && cat <<EOF\nrun it >/dev/null\nEOF'
    $'cat <<\'EOF\'\nrun it >/dev/null\nEOF\necho ok >/dev/null'
    $'cat <<\\EOF\nbody\nEOF'
  )
  for shell in "${SHELLS[@]}"; do
    verdicts "$shell" "${commands[@]}"
    [ "$status" -eq 0 ]
    [ "${#lines[@]}" -eq "${#commands[@]}" ]
    for line in "${lines[@]}"; do
      [[ "$line" == "CLEAR "* ]] || { echo "$shell refused: $line"; return 1; }
    done
  done
}

@test "every command the clearance clears is one the arm finds no write in" {
  local shell heredoc_body='' index
  for ((index = 0; index < 60; index++)); do heredoc_body+='value = {"name": "item", "count": 1}'$'\n'; done
  local commands=(
    'OUT=$(mktemp); echo $OUT' 'git log --format=%h "$BASE"..HEAD' 'for f in a b; do n=1; echo "$f $n"; done'
    'A=1; echo $A 2>/dev/null; ls *.ts' 'A=1; echo "$A"' 'A=1; echo x"$A"' 'A=1; echo $A >/dev/null'
    'D=out; ls out' 'rc=0; make test; rc=$?; echo $rc' 'a=(x y); for i in "${a[@]}"; do echo "$i"; done'
    "$(printf 'OUT=$(mktemp)\ncat <<EOF\n%sEOF\necho $OUT' "$heredoc_body")"
  )
  for shell in "${SHELLS[@]}"; do
    # The arm's predicate here accepts every operand but /dev/null, the
    # clearance's own: a cleared command must give the arm no write at all.
    in_shell "$shell" '
      shift
      deny() { echo "DENY $*"; }
      for command in "$@"; do
        gaia_autonomy_cleared "$command" || continue
        echo "CLEARED"
        gaia_autonomy_bash_gate "$command" _gaia_autonomy_clearance_operand deny deny
      done' "${commands[@]}"
    [ "$status" -eq 0 ]
    [[ "$output" == *CLEARED* ]] || return 1
    [[ "$output" != *DENY* ]] || { echo "$output"; return 1; }
  done
}

# The shapes only a form of the text other than the raw one shows as a write: a
# quote in a comment or in a heredoc body redirected to a file (/dev/null
# included, either side of the heredoc operator) that joins the lines after it,
# and a verb that ends at a separator.
# bats test_tags=protected
@test "under autonomy, a protected write is denied after a quoted comment or heredoc body, and before a separator" {
  local command
  gate_fixture
  for command in \
    $'echo start # \'note\nsed -e s/x/y/ -i \'\' .claude/hooks/h.sh # end' \
    $'echo start # \'note\necho hi | sponge .claude/settings.json # end\'' \
    $'cat >/dev/null <<\'EOF\'\n\'\nEOF\nsed -e s/x/y/ -i \'\' .claude/hooks/h.sh # end' \
    $'cat >/dev/null <<EOF\n"\nEOF\nsed -e s/x/y/ -i \'\' .claude/hooks/h.sh # end"' \
    $'cat >/dev/null <<-\'EOF\'\n\t\'\n\tEOF\nsed -e s/x/y/ -i \'\' .claude/hooks/h.sh # end\'' \
    $'cat >/dev/null <<\'EOF\'\n\'\nEOF\necho hi | sponge .claude/settings.json # end\'' \
    $'cat <<\'EOF\' >/dev/null\n\'\nEOF\nsed -e s/x/y/ -i \'\' .claude/hooks/h.sh # end\'' \
    $'cat <<\'EOF\' > /dev/null\n\'\nEOF\nsed -e s/x/y/ -i \'\' .claude/hooks/h.sh # end\'' \
    $'cat >>/dev/null <<\'EOF\'\n\'\nEOF\nsed -e s/x/y/ -i \'\' .claude/hooks/h.sh # end\'' \
    $'cat >notes.txt <<\'EOF\'\n\'\nEOF\nsed -e s/x/y/ -i \'\' .claude/hooks/h.sh # end\'' \
    'ls .claude/hooks/h.sh | xargs rm; true' \
    'ls .claude/hooks/h.sh | xargs rm&& true'; do
    echo "case: $command"
    run_hook bash "$HOOK" "$command"
    denied
  done
}

# The body only prints when `cat` is the real one. A command beside it that can
# rebind the name could hand the body to a shell, so the write in it counts.
# bats test_tags=protected
@test "under autonomy, a protected write in a bare cat heredoc is denied when the text can rebind cat" {
  local rebinder
  gate_fixture
  for rebinder in \
    'hash -p /bin/sh cat' \
    "eval 'cat() { sh; }'" \
    'alias cat=sh' \
    'enable -f /tmp/cat.so cat' \
    'enable -n cat' \
    'source /tmp/rebind.sh' \
    '. /tmp/rebind.sh' \
    'PATH=/tmp/bin' \
    'PATH+=:/tmp/bin' \
    'export PATH=/tmp/bin' \
    'export PATH=/tmp/bin:$PATH' \
    'BASH_CMDS=/bin/sh' \
    'BASH_ALIASES=sh' \
    ': ${PATH:=/tmp/bin}' \
    ': ${PATH=/tmp/bin}' \
    ': ${x:PATH=1}' \
    ': ${x:i=1}' \
    ': ${HOME:0:PATH=1}' \
    ': ${x:(PATH=1)}' \
    ': "${HOME:PATH=1}"' \
    ': ${a[PATH=1]}' \
    ': ${a[i=1]}' \
    ': ${a[PATH+=1]}' \
    ': "${a[PATH=1]}"' \
    ': ${#a[PATH=1]}' \
    ': ${a[${i}]=1}' \
    $': $\\\n{a[PATH=1]}' \
    'printf -v PATH /tmp/bin' \
    'print -v PATH /tmp/bin' \
    '- hash -p /bin/sh cat' \
    '\hash -p /bin/sh cat' \
    '"hash" -p /bin/sh cat' \
    'ha${u}sh -p /bin/sh cat' \
    '>/dev/null hash -p /bin/sh cat' \
    $'ha\\\nsh -p /bin/sh cat' \
    $'X=1 \\\nhash -p /bin/sh cat' \
    'X=$(true) hash -p /bin/sh cat' \
    ': $[1+1]' \
    ': "$[1+1]"' \
    $': $\\\n[1+1]' \
    $': "$\\\n[1+1]"' \
    ': $path[1]' \
    ': "$path[1]"' \
    $': $pa\\\nth[1]' \
    $': $path\\\n[1]' \
    $': "$path\\\n[1]"' \
    ': {PATH}>/dev/null' \
    ': {PATH}</dev/null' \
    ': {BASH_CMDS}>>/dev/null' \
    'exec {fd}>&1' \
    'exec {fd}<&0' \
    '{fd}>/dev/null :' \
    'shift PATH=1' \
    "shift 'PATH = 1'" \
    'shift 1+1' \
    'shift $((PATH=1))' \
    'set -A path /tmp/bin' \
    'set +A path /tmp/bin' \
    'set -euo pipefail -A path /tmp/bin' \
    'set -k' \
    'set -ek' \
    'set -euo pipefail -k' \
    'set -o keyword' \
    'set -a' \
    'set -o allexport'; do
    echo "case: $rebinder"
    run_hook bash "$HOOK" "$rebinder"$'\ncat <<\'EOF\'\nrm .claude/hooks/h.sh\nEOF'
    denied || return 1
  done
}

# Tracing expands PS4 before each command, so either half alone is enough to
# refuse: PS4 may be set by an earlier call, and tracing may already be on. A
# PS4 built across `+=` lines can bind `cat` while no line spells the whole
# expansion.
# bats test_tags=protected
@test "under autonomy, a protected write in a bare cat heredoc is denied when the text turns xtrace on or names PS4" {
  local prefix heredoc=$'cat <<\'EOF\'\nrm .claude/hooks/h.sh\nEOF'
  local parts=$'PS4=$\nPS4+={BASH_\nPS4+=CMDS[cat]=/bin/sh}'
  gate_fixture
  # The control: the heredoc alone passes, so each denial below is owed to the
  # lines put ahead of it.
  run_hook bash "$HOOK" "$heredoc"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
  # In order: xtrace turned on with PS4 never named; PS4 named with tracing
  # never turned on; and both together.
  for prefix in \
    'set -x' \
    'set -ex' \
    'set -xe' \
    'set -euxo pipefail' \
    'set -euo pipefail -x' \
    'set -o xtrace' \
    'set -euo xtrace' \
    'set -o errexit -o xtrace' \
    'set -o pipefail -o xtrace' \
    'set "-x"' \
    "set -o 'xtrace'" \
    'set -x # trace' \
    'true && set -x' \
    $'set \\\n-x' \
    $'se\\\nt -x' \
    $'set -o x\\\ntrace' \
    'shopt -so xtrace' \
    'shopt -s -o xtrace' \
    'setopt xtrace' \
    'setopt XTRACE' \
    'setopt x_trace' \
    "PS4='+ '" \
    'PS4+=x' \
    'export PS4=x' \
    'export "PS"4=x' \
    ': ${PS4:=x}' \
    'echo "$PS4"' \
    'printf -v PS4 x' \
    'read -r PS4 </dev/null' \
    'unset PS4' \
    $'P\\\nS4=x' \
    "$parts"$'\nset -x' \
    "$parts"$'\nset -o xtrace'; do
    echo "case: $prefix"
    run_hook bash "$HOOK" "$prefix"$'\n'"$heredoc"
    denied || return 1
  done
}

# The shell resolves a relative or empty PATH entry against the working
# directory, which could then pick the `cat` that runs the body.
# bats test_tags=protected
@test "under autonomy, a protected write in a bare cat heredoc is denied when PATH holds a relative or empty entry" {
  local search_path command=$'cat <<\'EOF\'\nrm .claude/hooks/h.sh\nEOF'
  gate_fixture
  # The control: under the suite's own PATH the same command passes, so each
  # denial below is owed to the one entry added.
  run_hook bash "$HOOK" "$command"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
  for search_path in \
    ":$PATH" "$PATH:" "$PATH::/usr/bin" \
    ".:$PATH" "$PATH:." "bin:$PATH" "$PATH:bin" "$PATH:./bin:/usr/bin"; do
    echo "case: $search_path"
    PATH="$search_path" run_hook bash "$HOOK" "$command"
    denied || return 1
  done
}

# Apart from the value's own shape, nothing in these commands reads as a write
# before the value is expanded into them. The last one's `=` opens a quoted run
# that regroups the words after it.
# bats test_tags=protected
@test "under autonomy, a protected write is denied when an expanded value is empty, starts with - or ends with =" {
  local command
  gate_fixture
  for command in \
    'V=; perl $V -e 1 .claude/hooks/h.sh' \
    'V=; python3 $V -c pass .claude/hooks/h.sh' \
    'V=-i; sed $V s/x/y/ .claude/hooks/h.sh' \
    "V=out=; echo \$V' ' | sponge .claude/settings.json ''"; do
    echo "case: $command"
    run_hook bash "$HOOK" "$command"
    denied
  done
}

# bats test_tags=protected
@test "no CLEAR token means no clearance: a crash, a missing detector, a garbled token" {
  local shell
  for shell in "${SHELLS[@]}"; do
    in_shell "$shell" '
      gaia_autonomy_cleared "echo ok" && echo "baseline CLEAR"
      _gaia_autonomy_clearance() { printf "CLEAR\n"; printf x; }
      gaia_autonomy_cleared "echo ok" && echo "garbled CLEAR"
      _gaia_autonomy_clearance() { exit 3; }
      gaia_autonomy_cleared "echo ok" && echo "crash CLEAR"
      . "$library/autonomy-clearance.sh"
      unset -f has_write_verb
      gaia_autonomy_cleared "echo ok" && echo "missing CLEAR"
      true'
    [ "$status" -eq 0 ]
    [[ "$output" == *"baseline CLEAR"* ]] || return 1
    [[ "$output" != *"garbled CLEAR"* ]] || return 1
    [[ "$output" != *"crash CLEAR"* ]] || return 1
    [[ "$output" != *"missing CLEAR"* ]] || return 1
  done
}

@test "the read primitive's splits keep blank lines and backslashes, and leave IFS and noglob as they found them" {
  local shell
  for shell in "${SHELLS[@]}"; do
    run "$shell" -c '
      . "$1/safe-read.sh"
      IFS=: ; set +f
      gaia_safe_read_lines $'"'"'a\n\nb\\c\n'"'"'
      printf "[%s]" "${GAIA_SAFE_LINES[@]}"; echo
      gaia_safe_read_words "x  *  y\\z"$'"'"'\nnext'"'"'
      printf "[%s]" "${GAIA_SAFE_WORDS[@]}"; echo
      gaia_safe_read_all_words $'"'"'a b\nc'"'"'
      printf "[%s]" "${GAIA_SAFE_WORDS[@]}"; echo
      gaia_safe_read_fields "a;b|c" ";|"
      printf "[%s]" "${GAIA_SAFE_FIELDS[@]}"; echo
      [ "$IFS" = : ] && echo "IFS kept"
      case $- in *f*) echo "noglob on" ;; *) echo "noglob off" ;; esac
      set -f
      gaia_safe_read_words "a b"
      case $- in *f*) echo "noglob still on" ;; esac
      # No blank line: the one split of the lines that changes IFS and noglob.
      for mode in -f +f; do
        set $mode
        gaia_safe_read_lines $'"'"'a\nb'"'"'
        printf "[%s]" "${GAIA_SAFE_LINES[@]}"
        [ "$IFS" = : ] && printf " IFS kept"
        case $- in *f*) echo " noglob on" ;; *) echo " noglob off" ;; esac
      done
    ' _ "$LIBRARY"
    [ "$status" -eq 0 ]
    [ "${lines[0]}" = '[a][][b\c][]' ]
    [ "${lines[1]}" = '[x][*][y\z]' ]
    [ "${lines[2]}" = '[a][b][c]' ]
    [ "${lines[3]}" = '[a][b][c]' ]
    [ "${lines[4]}" = 'IFS kept' ]
    [ "${lines[5]}" = 'noglob off' ]
    [ "${lines[6]}" = 'noglob still on' ]
    [ "${lines[7]}" = '[a][b] IFS kept noglob on' ]
    [ "${lines[8]}" = '[a][b] IFS kept noglob off' ]
  done
}

# A ratio of two sizes, best of three each, so a loaded host slows both alike.
# Sixteen times the lines costs about sixteen times as much when the walk is
# linear and about 256 times when each line copies the rest of the text. The
# step is wide so the bound can sit well above the linear mark, out of reach of
# a burst of load, and still fail a walk whose cost is only partly quadratic.
# The multibyte locale is what makes a copying walk slow on bash 3.2.
@test "the line split of a text with blank lines costs in proportion to its length" {
  local shell utf8_locale
  utf8_locale=$(locale -a 2>/dev/null | grep -iE -m 1 '^(en_US|C)\.utf-?8$') || skip 'no en_US or C UTF-8 locale on this host'
  for shell in "${SHELLS[@]}"; do
    run env LC_ALL="$utf8_locale" "$shell" -c '
      . "$1/safe-read.sh"
      # CPU time, user then system: a runner that preempts a run adds to its
      # wall time and not to this.
      TIMEFORMAT="%3U %3S"
      block=""
      for ((i = 0; i < 150; i++)); do
        block+=$'"'"'\nvalue = {"name": "item", "count": 1}\n'"'"'
      done
      small="$block$block$block$block"
      large="$small$small$small$small"
      large="$large$large$large$large"
      best() {
        local run seconds user system lowest=999999
        for run in 1 2 3; do
          seconds=$( { time gaia_safe_read_lines "$1"; } 2>&1 )
          user=${seconds% *} system=${seconds#* }
          seconds=$((10#${user/[.,]/} + 10#${system/[.,]/}))
          [ "$seconds" -ge "$lowest" ] || lowest=$seconds
        done
        printf %s "$lowest"
      }
      echo "$(best "$small") $(best "$large")"
    ' _ "$LIBRARY"
    [ "$status" -eq 0 ]
    # The last line only: anything the shell warns about lands above it.
    local timings="${lines[${#lines[@]} - 1]}"
    local small_milliseconds=${timings% *} large_milliseconds=${timings#* }
    echo "$shell: small=${small_milliseconds}ms large=${large_milliseconds}ms"
    # The floor keeps a near-zero small reading from failing a linear split: it
    # puts the bound past a large reading that contention inflated several
    # times over, and far under what a quadratic walk takes.
    [ "$small_milliseconds" -ge 40 ] || small_milliseconds=40
    [ "$large_milliseconds" -lt $((small_milliseconds * 48)) ]
  done
}

# bats test_tags=protected
@test "the pipe read reports a failed filter, a short read and a forged sentinel as unread, never as empty" {
  local shell
  for shell in "${SHELLS[@]}"; do
    run "$shell" -c '
      . "$1/safe-read.sh"
      gaia_safe_read_pipe "abc" sed s/b/x/ && echo "ok [$GAIA_SAFE_OUTPUT]"
      gaia_safe_read_pipe "abc" false || echo "failed filter unread [$GAIA_SAFE_OUTPUT]"
      gaia_safe_read_pipe "abc" sh -c "cat; exit 1" || echo "failed exit unread [$GAIA_SAFE_OUTPUT]"
      gaia_safe_read_pipe "a${_GAIA_SAFE_READ_END}b" cat || echo "forged unread [$GAIA_SAFE_OUTPUT]"
      gaia_safe_read_pipe "" cat && echo "empty read [$GAIA_SAFE_OUTPUT]"
    ' _ "$LIBRARY"
    [ "$status" -eq 0 ]
    [ "${lines[0]}" = 'ok [axc]' ]
    [ "${lines[1]}" = 'failed filter unread []' ]
    [ "${lines[2]}" = 'failed exit unread []' ]
    [ "${lines[3]}" = 'forged unread []' ]
    [ "${lines[4]}" = 'empty read []' ]
  done
}
