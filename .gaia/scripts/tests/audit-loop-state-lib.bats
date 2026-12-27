#!/usr/bin/env bats
#
# Suite for .gaia/scripts/audit-loop-state-lib.sh: branch keying, the run
# folder path, the lock, the audit-accept line grammar and the interactive
# session check.
#
# AUDIT_LOOP_SCRIPTS_DIRECTORY points the suite at a scratch copy of the scripts,
# which is how a mutant is run against it without touching the working file.
#
# Run: .gaia/scripts/bats5.sh .gaia/scripts/tests/audit-loop-state-lib.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

setup_file() {
  # shellcheck source=/dev/null
  . "$BATS_TEST_DIRNAME/../../tests/helpers/audit-loop-fixture.sh"
  alf_build_template
}

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  SCRIPTS="${AUDIT_LOOP_SCRIPTS_DIRECTORY:-$REPO_ROOT/.gaia/scripts}"
  # shellcheck source=/dev/null
  . "$SCRIPTS/audit-loop-state-lib.sh"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/helpers/audit-loop-fixture.sh"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/helpers/path.sh"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/helpers/non-exclusive-mkdir.sh"
  alf_init
}

# stub_git <branch-output>: a `git` on PATH whose `branch --show-current`
# prints <branch-output>.
stub_git() {
  local stub_directory="$BATS_TEST_TMPDIR/stub-git"
  mkdir -p "$stub_directory"
  printf '#!/bin/sh\nprintf "%%s\\n" "%s"\n' "$1" >"$stub_directory/git"
  chmod +x "$stub_directory/git"
  printf '%s\n' "$stub_directory"
}

@test "key: a branch and its worktree spelling normalize to one key" {
  alf_branch debt/42-fix
  run gaia_loop_key "$ALF_ROOT"
  [ "$status" -eq 0 ]
  [ "$output" = "debt/42-fix" ]
  alf_git checkout -q -b worktree-debt+42-fix
  run gaia_loop_key "$ALF_ROOT"
  [ "$status" -eq 0 ]
  [ "$output" = "debt/42-fix" ]
}

@test "key: an undeterminable branch is refused by exit status" {
  printf 'case: %s\n' 'detached HEAD rc 4' >&2
  alf_git checkout -q --detach
  run gaia_loop_key "$ALF_ROOT"
  [ "$status" -eq 4 ]
  [ -z "$output" ]
  printf 'case: %s\n' 'unkeyable name rc 5' >&2
  local stub_directory bad
  stub_directory="$(stub_git x)"
  for bad in 'feat/a..b' 'feat//x' '/lead' 'trail/' 'sp ace' "$(printf 'x%.0s' $(seq 1 129))"; do
    stub_directory="$(stub_git "$bad")"
    PATH="$stub_directory:$PATH" run gaia_loop_key "$ALF_ROOT"
    [ "$status" -eq 5 ] || { echo "accepted: $bad"; return 1; }
  done
  printf 'case: %s\n' 'no vcs on PATH rc 6' >&2
  # A fresh shell: this one has git hashed, and bash 3.2 keeps the hash
  # across a command-scoped PATH.
  PATH="$(path_shim_without git)" run bash -c '. "$1"; gaia_loop_key "$2"' _ "$SCRIPTS/audit-loop-state-lib.sh" "$ALF_ROOT"
  [ "$status" -eq 6 ]
}

@test "run directory: colliding slugs a/b-c and a-b/c get distinct run folders" {
  local first_path second_path
  first_path="$(gaia_loop_run_directory /m a/b-c)"
  second_path="$(gaia_loop_run_directory /m a-b/c)"
  [ "$first_path" = "/m/.gaia/local/runs/a/b-c" ]
  [ "$second_path" = "/m/.gaia/local/runs/a-b/c" ]
}

# locked_append <file> <value>: under the lock, read the file, wait, and write
# it back with the value appended, so an unlocked overlap loses a value.
locked_append() {
  gaia_loop_lock "$1" $(($(date +%s) + 20)) || return 1
  local content=""
  [ ! -f "$1" ] || content="$(cat "$1")"
  sleep 0.3
  printf '%s%s\n' "${content:+$content
}" "$2" >"$1"
  gaia_loop_unlock "$1"
}

@test "lock: two concurrent writers both land, with and without a non-exclusive mkdir first on PATH" {
  local file
  for mode in default non-exclusive; do
    printf 'case: %s\n' "$mode PATH" >&2
    file="$BATS_TEST_TMPDIR/$mode/x.txt"
    (
      [ "$mode" = default ] || PATH="$(non_exclusive_mkdir_path)"
      locked_append "$file" first &
      locked_append "$file" second &
      wait
    )
    [ "$(wc -l <"$file" | tr -d ' ')" -eq 2 ]
    grep -qx first "$file"
    grep -qx second "$file"
    [ ! -d "$file.lock" ]
  done
}

@test "lock: a stale lock is broken; a fresh held lock past the deadline is rc 1" {
  local file="$BATS_TEST_TMPDIR/s/x.json"
  mkdir -p "$file.lock"
  touch -t "$(alf_time 0)" "$file.lock"
  run gaia_loop_lock "$file" $(($(date +%s) + 5))
  [ "$status" -eq 0 ]
  [ -d "$file.lock" ]
  run gaia_loop_lock "$file" $(($(date +%s) + 1))
  [ "$status" -eq 1 ]
  gaia_loop_unlock "$file"
  [ ! -d "$file.lock" ]
}

@test "parse line: the grammar table, with PATH empty" {
  local text want got raw row_count=0
  while IFS='|' read -r text want; do
    row_count=$((row_count + 1))
    raw="$(printf '%bX' "$text")"
    raw="${raw%X}"
    got="$(PATH='' gaia_loop_parse_line "$raw")"
    [ "$got" = "$want" ] || { echo "'$text' gave '$got', want '$want'"; return 1; }
  done <<'EOF'
audit-accept 41 2: by design|accept-park 41 2 by design
  audit-accept 41 2:  spaced reason\n|accept-park 41 2 spaced reason
audit-accept 41 12: x|accept-park 41 12 x
audit-accept 41 1,3,5: x|accept-park 41 1,3,5 x
audit-accept 41 8-11: x|accept-park 41 8,9,10,11 x
audit-accept 41 9,1-3,7: x y|accept-park 41 9,1,2,3,7 x y
audit-accept 41 8-1: x|malformed
audit-accept 41 1,1: x|malformed
audit-accept 41 1-3,2: x|malformed
audit-accept 41 1-100: x|malformed
audit-accept 41 0-2: x|malformed
audit-accept 41 1-: x|malformed
audit-accept 41 1,,2: x|malformed
audit-accept 41 1-2-3: x|malformed
audit-accept|malformed
audit-accept 41|malformed
audit-accept 41 2:|malformed
audit-accept 0 2: x|malformed
audit-accept 41 0: x|malformed
audit-accept 41 100: x|malformed
please audit-accept 41 2: x|malformed
audit-accept 41 2: one\ntwo|malformed
audit-grant 2|none
hello|none
|none
EOF
  [ "$row_count" -eq 25 ]
}

@test "interactive check: cli session detection" {
  printf 'case: %s\n' 'cli env and all-cli transcript' >&2
  local transcript_file="$BATS_TEST_TMPDIR/t.jsonl"
  printf '{"entrypoint":"cli"}\n{"type":"x"}\n{"entrypoint":"cli"}\n' >"$transcript_file"
  CLAUDE_CODE_ENTRYPOINT=cli gaia_loop_session_is_interactive "$transcript_file"
  if CLAUDE_CODE_ENTRYPOINT=sdk-cli gaia_loop_session_is_interactive "$transcript_file"; then return 1; fi
  printf '{"entrypoint":"cli"}\n{"entrypoint":"sdk-cli"}\n' >"$BATS_TEST_TMPDIR/t2.jsonl"
  if CLAUDE_CODE_ENTRYPOINT=cli gaia_loop_session_is_interactive "$BATS_TEST_TMPDIR/t2.jsonl"; then return 1; fi
  if CLAUDE_CODE_ENTRYPOINT=cli gaia_loop_session_is_interactive "$BATS_TEST_TMPDIR/missing.jsonl"; then return 1; fi
  if CLAUDE_CODE_ENTRYPOINT=cli gaia_loop_session_is_interactive ""; then return 1; fi
  printf 'case: %s\n' 'rc 2 only with no entrypoint record yet' >&2
  local exit_status
  : >"$BATS_TEST_TMPDIR/empty.jsonl"
  printf '{"type":"session-owner"}\n' >"$BATS_TEST_TMPDIR/no-entrypoint.jsonl"
  printf '{"entrypoint":"cli"}\n{"entrypoint":"sdk-cli"}\n' >"$BATS_TEST_TMPDIR/mixed.jsonl"
  # A non-string entrypoint matches nothing, even one that holds an allowed name.
  printf '{"entrypoint":"cli"}\n{"entrypoint":["cli"]}\n' >"$BATS_TEST_TMPDIR/array.jsonl"
  for transcript_name in missing.jsonl empty.jsonl no-entrypoint.jsonl; do
    exit_status=0
    CLAUDE_CODE_ENTRYPOINT=cli gaia_loop_session_is_interactive "$BATS_TEST_TMPDIR/$transcript_name" || exit_status=$?
    [ "$exit_status" -eq 2 ]
    exit_status=0
    CLAUDE_CODE_ENTRYPOINT=sdk-cli gaia_loop_session_is_interactive "$BATS_TEST_TMPDIR/$transcript_name" || exit_status=$?
    [ "$exit_status" -eq 1 ]
  done
  for transcript_path in "" "$BATS_TEST_TMPDIR" "$BATS_TEST_TMPDIR/mixed.jsonl" "$BATS_TEST_TMPDIR/array.jsonl"; do
    echo "case: ${transcript_path:-(empty)}"
    exit_status=0
    CLAUDE_CODE_ENTRYPOINT=cli gaia_loop_session_is_interactive "$transcript_path" || exit_status=$?
    [ "$exit_status" -eq 1 ]
  done
  printf 'case: %s\n' 'a named entrypoint set admits the IDE and desktop app' >&2
  printf '{"entrypoint":"claude-vscode"}\n' >"$BATS_TEST_TMPDIR/vscode.jsonl"
  CLAUDE_CODE_ENTRYPOINT=claude-vscode gaia_loop_session_is_interactive "$BATS_TEST_TMPDIR/vscode.jsonl" "cli claude-vscode claude-desktop"
  if CLAUDE_CODE_ENTRYPOINT=claude-vscode gaia_loop_session_is_interactive "$BATS_TEST_TMPDIR/vscode.jsonl"; then return 1; fi
}

@test "sourcing the lib with PATH empty still succeeds" {
  run env PATH= /bin/bash -c ". '$SCRIPTS/audit-loop-state-lib.sh'; echo ok"
  [ "$status" -eq 0 ]
  [ "$output" = ok ]
}
