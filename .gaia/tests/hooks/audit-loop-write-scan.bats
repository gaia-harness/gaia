#!/usr/bin/env bats

# Tests for has_write_spelling in .claude/hooks/lib/audit-loop-write-scan.sh,
# the fallback write reading the audit-loop write guard and the autonomy gate's
# Bash arm share: a scrub that cannot run must read as a write, never as clean.
#
# A sed that fails after printing part of its output, and one that prints
# nothing, stand in for a scrub that could not run (no sed on PATH, a
# here-string temp file bash 3.2 could not write). Each case runs under
# /bin/bash (3.2 on macOS) and the bash on PATH.

setup() {
  LIBRARIES=$(cd "$BATS_TEST_DIRNAME/../../../.claude/hooks/lib" && pwd)
  STUBS=('sed() { echo ls; return 1; }' 'sed() { cat >/dev/null; }')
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

# The real trigger: bash 3.2 writes every here-string to a temp file, and with
# a zero file-size limit (SIGXFSZ ignored) each one fails with "cannot create
# temp file for here document". Bash 5.1+ passes a small here-string through a
# pipe, so the trigger is reproducible only on an older bash. Output leaves
# the limited subshell through a pipe, which the limit does not cover.
# bats test_tags=protected
@test "on /bin/bash 3.2, here-strings that cannot be written make the target readings report a write and the autonomy Bash arm refuse" {
  /bin/bash -c '(( BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] < 501 ))' || skip "/bin/bash 5.1+ passes small here-strings through a pipe"
  local check
  for check in \
    'shell_scan "echo hi >other"; writes_named "echo hi >other" audit && echo write' \
    'never() { return 1; }; runs_guarded_script "bash x.sh" never && echo write' \
    'never() { return 1; }; gaia_bash_command_writes_target "ls src" never && echo write' \
    'gaia_autonomy_bash_gate "P=CLAUDE.md; echo hi > \$P" names_claude deny unverified; echo allowed'; do
    echo "case: $check"
    run /bin/bash -c 'for library in audit-loop-write-scan bash-write-target autonomy-statements autonomy-assignments; do
        . "$1/$library.sh"; done
      names_claude() { [ "$1" = CLAUDE.md ]; }; deny() { echo denied; exit 0; }; unverified() { echo unverified; exit 0; }
      ( trap "" XFSZ; ulimit -f 0; eval "$2" ) 2>/dev/null | cat' _ "$LIBRARIES" "$check"
    [[ "$output" == *write* || "$output" == *denied* || "$output" == *unverified* ]] || return 1
    [[ "$output" != *allowed* ]] || return 1
  done
  # Without the limit the same target readings find no write, so the refusals
  # above come from the unwritable here-strings.
  run /bin/bash -c 'for library in audit-loop-write-scan bash-write-target; do . "$1/$library.sh"; done
    shell_scan "echo hi >other"; writes_named "echo hi >other" audit && echo write
    never() { return 1; }
    runs_guarded_script "bash x.sh" never && echo write
    gaia_bash_command_writes_target "ls src" never && echo write
    echo done' _ "$LIBRARIES"
  [ "$output" = 'done' ]
}
