#!/usr/bin/env bats

# Tests for the write readings the audit-loop, settings and manifest write
# guards and the autonomy gate's Bash arm share: a scan, split or read that
# cannot run must read as a write or refuse the call, never read as clean.
#
# A sed that fails after printing part of its output, and one that prints
# nothing, stand in for a scrub that could not run (no sed on PATH, a
# here-string temp file bash 3.2 could not write). Most cases run under
# /bin/bash (3.2 on macOS) and the bash on PATH.

setup() {
  LIBRARIES=$(cd "$BATS_TEST_DIRNAME/../../../.claude/hooks/lib" && pwd)
  HOOKS="${LIBRARIES%/lib}"
  STUBS=('sed() { echo ls; return 1; }' 'sed() { cat >/dev/null; }')
}

# here_string_fails_under_limit <shell>: the zero file-size cases' setup bites.
here_string_fails_under_limit() {
  run env BASH_COMPAT=50 "$1" -c '( trap "" XFSZ; ulimit -f 0; cat <<<armed ) 2>/dev/null | cat'
  [ -z "$output" ]
}

@test "has_write_spelling reads a scrub that cannot run as a write, and a scrub that removes every redirect as no write" {
  local shell stub text
  for shell in /bin/bash "$(command -v bash)"; do
    for stub in "${STUBS[@]}"; do
      echo "case: $shell, $stub"
      run "$shell" -c '. "$1/audit-loop-write-scan.sh"; eval "$2"; has_write_spelling "ls src"' _ "$LIBRARIES" "$stub"
      [ "$status" -eq 0 ] || return 1
    done
    # With sed intact: no write, and input that is only dropped redirects or
    # blank lines scrubs to nothing and still reads as no write.
    for text in 'ls src' '>/dev/null' '2>&1' $'\n\n' ''; do
      echo "case: $shell, no write: $text"
      run "$shell" -c '. "$1/audit-loop-write-scan.sh"; has_write_spelling "$2"' _ "$LIBRARIES" "$text"
      [ "$status" -eq 1 ] || return 1
    done
    # A byte that is not valid UTF-8 makes macOS sed exit 1 under a UTF-8
    # locale unless the scrub runs with byte semantics.
    echo "case: $shell, no write: a Latin-1 byte under a UTF-8 locale"
    run env LC_ALL=en_US.UTF-8 "$shell" -c '. "$1/audit-loop-write-scan.sh"; has_write_spelling "$2"' _ "$LIBRARIES" $'ls caf\xe9'
    [ "$status" -eq 1 ] || return 1
    for text in 'ls src > out' 'rm -f out' $'ls\nrm out' 'ls 2>/dev/null >out'; do
      echo "case: $shell, write: $text"
      run "$shell" -c '. "$1/audit-loop-write-scan.sh"; has_write_spelling "$2"' _ "$LIBRARIES" "$text"
      [ "$status" -eq 0 ] || return 1
    done
  done
}

@test "writes_named reads an unsound scan whose scrub cannot run as a write" {
  local shell stub
  for shell in /bin/bash "$(command -v bash)"; do
    for stub in "${STUBS[@]}"; do
      echo "case: $shell, $stub"
      run "$shell" -c '. "$1/audit-loop-write-scan.sh"; eval "$3"
        SCAN_SOUND=0; writes_named "$2" "audit"' _ "$LIBRARIES" $'cat <<EOF\nls audit\nEOF' "$stub"
      [ "$status" -eq 0 ] || return 1
    done
  done
}

# bats test_tags=protected
@test "a write scan that cannot run denies a protected path in both of the autonomy gate's whole-text Bash readings" {
  local shell stub gate
  for shell in /bin/bash "$(command -v bash)"; do
    for stub in "${STUBS[@]}"; do
      for gate in _gaia_autonomy_statement_gate _gaia_autonomy_assigned_values_gate; do
        echo "case: $shell, $stub, $gate"
        run "$shell" -c 'for library in audit-loop-write-scan bash-write-target autonomy-statements autonomy-assignments; do
            . "$1/$library.sh"; done
          names_claude() { [ "$1" = CLAUDE.md ]; }; deny() { echo denied; }
          "$3" "$2" names_claude deny; echo stubbed; eval "$4"; "$3" "$2" names_claude deny' _ "$LIBRARIES" \
          $'P=CLAUDE.md; cat <<EOF\nCLAUDE.md $P\nEOF' "$gate" "$stub"
        # With sed intact the same text reads as writing nothing.
        [[ "${output%%stubbed*}" != *denied* ]] || return 1
        [[ "${output#*stubbed}" == *denied* ]] || return 1
      done
    done
  done
}

# The trigger the readings must survive: bash 3.2 writes every here-string to
# a temp file, and with a zero file-size limit (SIGXFSZ ignored) each one fails
# with "cannot create temp file for here document", so a read loop over one
# reads nothing. The readings split in the shell (safe-read.sh) and need no
# file, so under the limit each gives the same answer as without it, a write
# and no write alike. Output leaves the limited subshell through a pipe, which
# the limit does not cover. Bash 5.1 and later feed a short here-string through
# a pipe unless BASH_COMPAT is 50 or lower, so the limited runs set it and each
# case first proves a here-string fails there.
# bats test_tags=protected
@test "under a zero file-size limit the target readings and the autonomy Bash arm read as they do without it" {
  local check expected shell index=0
  local -a checks=(
    'shell_scan "echo hi >other"; writes_named "echo hi >other" other && echo write'
    'shell_scan "echo hi >other"; writes_named "echo hi >other" audit && echo write'
    'never() { return 1; }; runs_guarded_script "bash x.sh" never && echo write'
    'always() { return 0; }; gaia_bash_command_writes_target "cp a b" always && echo write'
    'never() { return 1; }; gaia_bash_command_writes_target "ls src" never && echo write'
    'gaia_autonomy_bash_gate "P=CLAUDE.md; echo hi > \$P" names_claude deny unverified; echo allowed'
    'gaia_autonomy_bash_gate "P=x.md; echo hi > \$P" names_claude deny unverified; echo allowed'
  )
  local -a expectations=('write' '' '' 'write' '' 'denied' 'allowed')
  for shell in /bin/bash "$(command -v bash)"; do
    index=0
    here_string_fails_under_limit "$shell"
    for check in "${checks[@]}"; do
      expected="${expectations[$index]}"
      echo "case: $shell: $check"
      run env BASH_COMPAT=50 "$shell" -c 'for library in audit-loop-write-scan bash-write-target autonomy-statements autonomy-assignments; do
          . "$1/$library.sh"; done
        names_claude() { [ "$1" = CLAUDE.md ]; }; deny() { echo denied; exit 0; }; unverified() { echo unverified; exit 0; }
        ( trap "" XFSZ; ulimit -f 0; eval "$2" ) 2>/dev/null | cat' _ "$LIBRARIES" "$check"
      [ "$output" = "$expected" ] || return 1
      run "$shell" -c 'for library in audit-loop-write-scan bash-write-target autonomy-statements autonomy-assignments; do
          . "$1/$library.sh"; done
        names_claude() { [ "$1" = CLAUDE.md ]; }; deny() { echo denied; exit 0; }; unverified() { echo unverified; exit 0; }
        eval "$2" 2>/dev/null' _ "$LIBRARIES" "$check"
      [ "$output" = "$expected" ] || return 1
      index=$((index + 1))
    done
  done
  [ "$index" -eq "${#expectations[@]}" ]
}

# A tr function that fails after printing, and one that prints nothing: the
# segment splits run in the shell (safe-read.sh), so neither can change what
# a reading finds.
TR_STUBS=('tr() { echo ls; return 1; }' 'tr() { cat >/dev/null; }')

# bats test_tags=protected
@test "a broken tr leaves the guarded-script and CLAUDE_CONFIG_DIR readings as they read intact" {
  local shell stub expected
  expected=$'guarded kind=recorder\nnot guarded\nsets\nnot set'
  for shell in /bin/bash "$(command -v bash)"; do
    for stub in '' "${TR_STUBS[@]}"; do
      echo "case: $shell, ${stub:-tr intact}"
      run "$shell" -c '. "$1/audit-loop-write-scan.sh"; . "$1/hook-only-scripts-guard.sh"; . "$1/rate-limits-guard.sh"; eval "$2"
        name="audit-loop-""grant.sh"
        if runs_guarded_script "echo x; bash $name"; then echo "guarded kind=$SCRIPT_KIND"; else echo "not guarded"; fi
        if runs_guarded_script "echo $name"; then echo "guarded kind=$SCRIPT_KIND"; else echo "not guarded"; fi
        if gaia_rate_limits_guard_sets_config_dir "ls; export CLAUDE_CONFIG_DIR=/x; bash rate-limits.sh"; then echo sets; else echo "not set"; fi
        if gaia_rate_limits_guard_sets_config_dir "grep CLAUDE_CONFIG_DIR= .gaia/scripts/rate-limits.sh"; then echo sets; else echo "not set"; fi' _ "$LIBRARIES" "$stub"
      [ "$output" = "$expected" ] || return 1
    done
  done
}

# bats test_tags=protected
@test "with a failing tr on PATH the audit-loop guard still denies a guarded script and allows a mention of one" {
  local stub_directory="$BATS_TEST_TMPDIR/stubs" repository="$BATS_TEST_TMPDIR/repository" payload name="audit-loop-""grant.sh"
  mkdir -p "$stub_directory" "$repository"
  printf '#!/bin/sh\nexit 1\n' >"$stub_directory/tr"
  chmod +x "$stub_directory/tr"
  git -C "$repository" init -q
  payload=$(jq -nc --arg cwd "$repository" --arg command "echo x; bash $name" '{tool_name: "Bash", cwd: $cwd, tool_input: {command: $command}}')
  run env PATH="$stub_directory:$PATH" bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOKS/block-audit-loop-write.sh"
  [ "$status" -eq 0 ]
  [[ "$output" == *'"permissionDecision": "deny"'* ]] || return 1
  payload=$(jq -nc --arg cwd "$repository" --arg command "echo $name" '{tool_name: "Bash", cwd: $cwd, tool_input: {command: $command}}')
  run env PATH="$stub_directory:$PATH" bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOKS/block-audit-loop-write.sh"
  [ "$status" -eq 0 ]
  [[ "$output" != *'"permissionDecision"'* ]]
}

# bats test_tags=protected
@test "a write check refuses a payload it cannot read, and the tier read counts a jq failure as a write" {
  run bash -c '. "$1/hook-payload.sh"; gaia_hook_payload_read_or_refuse "$2" test-hook; echo read' _ "$LIBRARIES" 'not json'
  [ "$status" -eq 2 ]
  [[ "$output" == 'BLOCKED: test-hook cannot read'* ]] || return 1
  run bash -c '. "$1/hook-payload.sh"; gaia_hook_payload_read_or_refuse ""; echo read' _ "$LIBRARIES"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
  run bash "$HOOKS/block-settings-write.sh" <<<'not json'
  [ "$status" -eq 2 ]
  [[ "$output" == *'BLOCKED: block-settings-write.sh cannot read'* ]] || return 1
  run bash -c '. "$1/audit-loop-write-scan.sh"; . "$1/rate-limits-guard.sh"
    gaia_rate_limits_guard_edits_tier .claude.json .claude.json "not json" && echo write
    gaia_rate_limits_guard_edits_tier .claude.json .claude.json "{\"tool_input\":{\"content\":\"x\"}}" && echo write
    echo done' _ "$LIBRARIES"
  [ "$output" = $'write\ndone' ]
}

# In gaia_autonomy_bash_gate, gaia_bash_command_writes_target's fail-closed
# deny lands before the unread refusal and masks it, so the autonomy readings
# are driven on their own and the gate runs with that check stubbed out. Each
# reads in the shell, so the limit (see the zero file-size test above) changes
# nothing.
# bats test_tags=protected
@test "under a zero file-size limit the payload reader, the tier read and each autonomy reading read as they do without it" {
  local check expected limit
  local -a checks=(
    'gaia_hook_payload_read "{\"tool_name\":\"Bash\"}"; echo "tool=$GAIA_HOOK_TOOL_NAME"'
    'gaia_rate_limits_guard_edits_tier .claude.json .claude.json "{\"tool_input\":{\"content\":\"organizationRateLimitTier\"}}" && echo tier'
    'gaia_rate_limits_guard_edits_tier .claude.json .claude.json "{\"tool_input\":{\"content\":\"x\"}}" && echo tier; echo checked'
    '_GAIA_AUTONOMY_UNREAD=0; _gaia_autonomy_statement_gate "echo hi > out" never deny; echo "unread=$_GAIA_AUTONOMY_UNREAD"'
    '_GAIA_AUTONOMY_UNREAD=0; _gaia_autonomy_plain_assignments "P=x"; echo "rc=$? unread=$_GAIA_AUTONOMY_UNREAD"'
    '_gaia_autonomy_assigned_values_gate "P=x; echo hi > \$P" never deny; echo "rc=$?"'
    'gaia_bash_command_writes_target() { return 1; }; gaia_autonomy_bash_gate "echo hi > out" never deny unverified; echo end'
  )
  local -a limited=('tool=Bash' 'tier' 'checked' 'unread=0' 'rc=0 unread=0' 'rc=0' 'end')
  local -a unlimited=("${limited[@]}")
  local index=0
  here_string_fails_under_limit /bin/bash
  for check in "${checks[@]}"; do
    for limit in limited unlimited; do
      if [ "$limit" = limited ]; then expected="${limited[$index]}"; else expected="${unlimited[$index]}"; fi
      echo "case: $limit: $check"
      run env BASH_COMPAT=50 /bin/bash -c 'for library in hook-payload audit-loop-write-scan rate-limits-guard bash-write-target autonomy-statements autonomy-assignments; do
          . "$1/$library.sh"; done
        never() { return 1; }; deny() { echo denied; }; unverified() { echo unverified; }
        if [ "$3" = limited ]; then ( trap "" XFSZ; ulimit -f 0; eval "$2" ) 2>/dev/null | cat; else eval "$2" 2>/dev/null; fi' _ "$LIBRARIES" "$check" "$limit"
      [ "$output" = "$expected" ] || return 1
    done
    index=$((index + 1))
  done
  [ "$index" -eq "${#limited[@]}" ]
}

# The splits cannot fail today, but each autonomy reading still marks the text
# unread when the primitive reports a read it could not make, and the arm then
# refuses: a later change to safe-read.sh that adds a failure stays fail-closed.
# bats test_tags=protected
@test "each autonomy reading marks the text unread when the read primitive reports unread, and the arm refuses it" {
  local check index=0 shell
  local -a checks=(
    '_GAIA_AUTONOMY_UNREAD=0; _gaia_autonomy_statement_gate "echo hi > out" never deny; echo "unread=$_GAIA_AUTONOMY_UNREAD"'
    '_GAIA_AUTONOMY_UNREAD=0; _gaia_autonomy_plain_assignments "P=x"; echo "rc=$? unread=$_GAIA_AUTONOMY_UNREAD"'
    '_gaia_autonomy_assigned_values_gate "P=x; echo hi > \$P" never deny; echo "rc=$?"'
    'gaia_bash_command_writes_target() { return 1; }; gaia_autonomy_bash_gate "echo hi > out" never deny unverified; echo end'
    'name="audit-loop-""grant.sh"; runs_guarded_script "echo $name" && echo "kind=$SCRIPT_KIND"'
  )
  local -a expectations=('unread=1' 'rc=1 unread=1' 'rc=1' $'unverified\nend' 'kind=unread')
  for shell in /bin/bash "$(command -v bash)"; do
    index=0
    for check in "${checks[@]}"; do
      echo "case: $shell: $check"
      run "$shell" -c 'for library in audit-loop-write-scan hook-only-scripts-guard bash-write-target autonomy-statements autonomy-assignments; do
          . "$1/$library.sh"; done
        never() { return 1; }; deny() { echo denied; }; unverified() { echo unverified; }
        # Only the redirect-target read and the word splits report unread: a
        # failed line split in shell_scan itself makes the reading unsound,
        # which reads the text whole and never reaches the target loop.
        eval "original_$(declare -f gaia_safe_read_lines)"
        gaia_safe_read_lines() { [ "$1" != "$SCAN_TARGETS" ] || return 1; original_gaia_safe_read_lines "$1"; }
        gaia_safe_read_words() { return 1; }
        gaia_safe_read_fields() { return 1; }
        eval "$2" 2>/dev/null' _ "$LIBRARIES" "$check"
      [ "$output" = "${expectations[$index]}" ] || return 1
      index=$((index + 1))
    done
  done
  [ "$index" -eq "${#expectations[@]}" ]
}
