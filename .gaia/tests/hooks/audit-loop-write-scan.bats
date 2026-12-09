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
