#!/usr/bin/env bats

# Tests for the write readings the audit-loop, settings and manifest write
# guards and the autonomy gate's Bash arm share: a scan, split or read that
# cannot run must read as a write or refuse the call, never read as clean.
#
# A sed that fails after printing part of its output, and one that prints
# nothing, stand in for a scrub that could not run (no sed on PATH).

setup() {
  LIBRARIES=$(cd "$BATS_TEST_DIRNAME/../../../.claude/hooks/lib" && pwd)
  HOOKS="${LIBRARIES%/lib}"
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

# payload_for <command>: the Bash hook payload carrying it.
payload_for() {
  jq -n --arg command "$1" --arg cwd "$HOOKS" '{tool_name: "Bash", cwd: $cwd, tool_input: {command: $command}}'
}

@test "a segment split that fails refuses the call and says why" {
  local hooks_copy="$BATS_TEST_TMPDIR/hooks" shell
  cp -R "$HOOKS" "$hooks_copy"
  printf '\ngaia_safe_read_segments() { return 1; }\n' >>"$hooks_copy/lib/safe-read.sh"
  payload_for 'echo audit-loop-grant.sh' >"$BATS_TEST_TMPDIR/payload"
  for shell in /bin/bash "$(command -v bash)"; do
    echo "case: $shell"
    run "$shell" "$hooks_copy/block-audit-loop-write.sh" <"$BATS_TEST_TMPDIR/payload"
    [ "$status" -eq 2 ] || return 1
    [[ "$output" == 'BLOCKED: block-audit-loop-write.sh cannot split this command'* ]] || return 1
  done
}

@test "a safe-read.sh with no segment split refuses the call and names the library" {
  local hooks_copy="$BATS_TEST_TMPDIR/hooks"
  cp -R "$HOOKS" "$hooks_copy"
  printf '\nunset -f gaia_safe_read_segments\n' >>"$hooks_copy/lib/safe-read.sh"
  payload_for 'echo audit-loop-grant.sh' >"$BATS_TEST_TMPDIR/payload"
  run bash "$hooks_copy/block-audit-loop-write.sh" <"$BATS_TEST_TMPDIR/payload"
  [ "$status" -eq 2 ] || return 1
  [[ "$output" == *'cannot load lib/safe-read.sh'* ]] || return 1
}

# bash 3.2 in a UTF-8 locale is the slow case, so the guard runs under /bin/bash
# with that locale set. The limits are several times what the guard takes on a
# busy machine, and below what a pattern substitution split takes at either size.
@test "a long command naming a guarded script is read in seconds under /bin/bash" {
  [ -x /bin/bash ] && /bin/bash -c '[ "${BASH_VERSINFO[0]}" -eq 3 ]' || skip "no bash 3.2 at /bin/bash"
  local line='note; then | and (more) `words` $(here); usage.sh é' text='' word='' started
  while [ "${#word}" -lt 10000 ]; do word="$word{\"a\":\"b\"},"; done
  while [ "${#text}" -lt 8000 ]; do text="$text$line"$'\n'; done
  payload_for "git commit -m '$text' $word" >"$BATS_TEST_TMPDIR/allowed"
  payload_for "git commit -m '$text'; bash audit-loop-grant.sh" >"$BATS_TEST_TMPDIR/denied"

  started=$SECONDS
  run env LC_ALL=en_US.UTF-8 /bin/bash "$HOOKS/block-audit-loop-write.sh" <"$BATS_TEST_TMPDIR/allowed"
  [ "$status" -eq 0 ] || return 1
  [[ "$output" != *permissionDecision* ]] || return 1
  echo "seconds: $((SECONDS - started))"
  [ "$((SECONDS - started))" -lt 12 ] || return 1
  run env LC_ALL=en_US.UTF-8 /bin/bash "$HOOKS/block-audit-loop-write.sh" <"$BATS_TEST_TMPDIR/denied"
  [[ "$output" == *'"permissionDecision": "deny"'* ]] || return 1

  # About 5 KB of separator-heavy prose naming one guarded script.
  text=''
  while [ "${#text}" -lt 5300 ]; do text="${text}note; then | and (more) "'`words` $(here) é'$'\n'; done
  payload_for "git commit -m '$text usage.sh'" >"$BATS_TEST_TMPDIR/short"
  started=$SECONDS
  run env LC_ALL=en_US.UTF-8 /bin/bash "$HOOKS/block-audit-loop-write.sh" <"$BATS_TEST_TMPDIR/short"
  [ "$status" -eq 0 ] || return 1
  [[ "$output" != *permissionDecision* ]] || return 1
  echo "5 KB seconds: $((SECONDS - started))"
  [ "$((SECONDS - started))" -lt 5 ] || return 1
}
