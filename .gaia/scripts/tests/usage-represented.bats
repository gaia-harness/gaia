#!/usr/bin/env bats
#
# `usage.sh represented`: the archive gate's question, whether a run's close
# row is on the ledger. It reads close rows alone and prints nothing on stdout.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   .gaia/scripts/bats5.sh .gaia/scripts/tests/usage-represented.bats

bats_require_minimum_version 1.5.0

setup() {
  SCRIPTS="$(cd "$BATS_TEST_DIRNAME/.." && pwd)"
  TEMPORARY_DIRECTORY="$(cd "$BATS_TEST_TMPDIR" && pwd -P)"
  # The telemetry directory sits outside any repository, and the cwd is a
  # different directory, so the flags are what point the command at it.
  TEL="$TEMPORARY_DIRECTORY/elsewhere/telemetry"
  WORKING_DIRECTORY="$TEMPORARY_DIRECTORY/cwd"
  mkdir -p "$TEL" "$WORKING_DIRECTORY"
  unset CLAUDE_CODE_SESSION_ID
  USAGE_SCRIPT="$SCRIPTS/usage.sh"
}

represented() { (cd "$WORKING_DIRECTORY" && bash "$USAGE_SCRIPT" represented "$@" --main-root "$TEMPORARY_DIRECTORY/elsewhere" --telemetry-dir "$TEL"); }

close() {
  printf '{"schema_version":1,"kind":"binding","type":"close","session_id":"s1","ts":"2026-10-01T11:00:00Z","ref":"%s","workflow":"%s","source":"record-command"}\n' "$1" "$2" >>"$TEL/usage.jsonl"
}

# whole-tree-reads: .gaia/scripts/
@test "represented: exit 0 or 1 by close ref and workflow match, with nothing on stdout" {
  echo "case: exit 0 when a close with that ref and workflow is on the ledger, 1 when none is, and nothing on stdout"
  close command:gaia-wiki-20261001T110000Z-c3d4 gaia-wiki
  run --separate-stderr represented command:gaia-wiki --workflow gaia-wiki
  [ "$status" -eq 0 ]
  [ -z "$output" ]
  run represented command:gaia-wiki-20261001T120000Z-ffff --workflow gaia-wiki
  [ "$status" -eq 1 ]
  [ -z "$output" ]
  echo "case: only the other workflow's close is not a match"
  rm -f "$TEL/usage.jsonl"
  close command:gaia-wiki-20261001T110000Z-c3d4 gaia-cleanse
  run represented command:gaia-wiki --workflow gaia-wiki
  [ "$status" -eq 1 ]
  run represented command:gaia-wiki --workflow gaia-cleanse
  [ "$status" -eq 0 ]
  echo "case: a command ref matches the run ref written under its prefix, and a longer slug does not"
  rm -f "$TEL/usage.jsonl"
  close command:gaia-fitness-20261001T110000Z-a1b2 gaia-fitness
  run represented command:gaia-fitness --workflow gaia-fitness
  [ "$status" -eq 0 ]
  run represented command:gaia-fit --workflow gaia-fitness
  [ "$status" -eq 1 ]
  run represented command:gaia-fitness-20261001T110000Z-a1b2 --workflow gaia-fitness
  [ "$status" -eq 0 ]
  echo "case: a start row alone, or a torn line, never counts as a close"
  rm -f "$TEL/usage.jsonl"
  printf '{"schema_version":1,"kind":"binding","type":"start","session_id":"s1","ts":"2026-10-01T10:00:00Z","workflow":"gaia-wiki","source":"transcript"}\n' >>"$TEL/usage.jsonl"
  printf '{"schema_version":1,"kind":"binding","type":"close","session_id":"s1","ts":"2026-10-0' >>"$TEL/usage.jsonl"
  run represented command:gaia-wiki --workflow gaia-wiki
  [ "$status" -eq 1 ]
}

@test "usage errors and an unreadable ledger exit 2 with one stderr line and nothing on stdout" {
  local case_arguments
  close command:gaia-wiki-20261001T110000Z-c3d4 gaia-wiki
  for case_arguments in "command:gaia-wiki" "command:bad! --workflow gaia-wiki" "spec:SPEC-901 --workflow gaia-wiki" "--workflow gaia-wiki" "command:gaia-wiki --workflow Bad_Name" \
    "command:gaia-wiki --workflow gaia-wiki --pr 4" "command:gaia-wiki --workflow gaia-wiki --json" "command:gaia-wiki --workflow gaia-wiki --bogus"; do
    # shellcheck disable=SC2086  # the case string is word-split into arguments on purpose
    run --separate-stderr represented $case_arguments
    [ "$status" -eq 2 ] || { printf 'case: %s status %s\n' "$case_arguments" "$status" >&2; return 1; }
    [ "${#stderr_lines[@]}" -eq 1 ] || { printf 'case: %s stderr: %s\n' "$case_arguments" "$stderr" >&2; return 1; }
    [ -z "$output" ]
  done
  rm "$TEL/usage.jsonl"
  run --separate-stderr represented command:gaia-wiki --workflow gaia-wiki
  [ "$status" -eq 2 ]
  [ "${#stderr_lines[@]}" -eq 1 ]
  [[ "$stderr" == *"missing"* ]]
  # A directory in the ledger's place exists and cannot be read as a file.
  mkdir "$TEL/usage.jsonl"
  run --separate-stderr represented command:gaia-wiki --workflow gaia-wiki
  [ "$status" -eq 2 ]
  [ "${#stderr_lines[@]}" -eq 1 ]
  [[ "$stderr" == *"cannot be read"* ]]
}

# ---------- the expensive paths stay unentered ----------

# traced_scripts <dir>: a copy of the scripts whose memo, keys and branch-map
# entry points write a sentinel and exit 99 when called.
traced_scripts() {
  local scratch="$1" file
  mkdir -p "$scratch"
  # gaia-lint-ignore whole-tree-mark-guard: the tests that reach this helper
  # carry the per-test whole-tree mark, because they copy the scripts directory.
  for file in "$SCRIPTS"/usage*.sh "$SCRIPTS"/token-*.sh "$SCRIPTS"/token-rates.json "$SCRIPTS"/branch-name-lib.sh \
    "$SCRIPTS"/main-root-lib.sh "$SCRIPTS"/context-checkpoint-lib.sh; do
    [ -f "$file" ] && cp "$file" "$scratch/"
  done
  cp "$SCRIPTS/with-ledger-lock.sh" "$scratch/"
  cp "$SCRIPTS/exclusive-lock-lib.sh" "$scratch/"
  # shellcheck disable=SC2016  # the appended definitions expand at call time
  {
    printf '\ngaia_usage_memo_readout() { : >"$GAIA_TEST_SENTINEL"; exit 99; }\n'
    printf 'gaia_usage_memo_view() { : >"$GAIA_TEST_SENTINEL"; exit 99; }\n'
    printf 'gaia_usage_memo_warm() { : >"$GAIA_TEST_SENTINEL"; exit 99; }\n'
    printf 'gaia_usage_memo_load() { : >"$GAIA_TEST_SENTINEL"; exit 99; }\n'
  } >>"$scratch/usage-memo-lib.sh"
  # shellcheck disable=SC2016
  {
    printf '\ngaia_usage_keys_json() { : >"$GAIA_TEST_SENTINEL"; exit 99; }\n'
    printf 'gaia_usage_derive_map() { : >"$GAIA_TEST_SENTINEL"; exit 99; }\n'
  } >>"$scratch/usage-resolve-lib.sh"
  # shellcheck disable=SC2016
  printf '\ngaia_usage_branch_map() { : >"$GAIA_TEST_SENTINEL"; exit 99; }\n' >>"$scratch/usage-lib.sh"
}

# bats test_tags=whole-tree
@test "represented answers without entering the memo, keys or branch-map paths" {
  local scratch="$TEMPORARY_DIRECTORY/traced"
  traced_scripts "$scratch"
  export GAIA_TEST_SENTINEL="$TEMPORARY_DIRECTORY/sentinel"
  USAGE_SCRIPT="$scratch/usage.sh"
  close command:gaia-wiki-20261001T110000Z-c3d4 gaia-wiki
  run represented command:gaia-wiki --workflow gaia-wiki
  [ "$status" -eq 0 ]
  run represented command:gaia-wiki-20261001T120000Z-ffff --workflow gaia-wiki
  [ "$status" -eq 1 ]
  [ ! -e "$GAIA_TEST_SENTINEL" ]
}

