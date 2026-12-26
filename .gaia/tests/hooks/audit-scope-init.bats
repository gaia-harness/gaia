#!/usr/bin/env bats
# What audit_scope_init reads and refuses: the class file, and the two owners
# it takes `audited` globs from.
#
# Assertion style: .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  . "$BATS_TEST_DIRNAME/helpers/audit-scope-fixture.sh"
  audit_scope_fixture_setup
}

@test "a class that is not an array of non-empty strings, or holds a wildcard glob, fails the init" {
  local fixture="$BATS_TEST_TMPDIR/derived-bad" classes
  for classes in '"instruction": ".claude/**"' '"specialist": "x"' '"specialist": ["a?"]' '"maintainerSpecialist": [""]'; do
    write_fixture_classes "$fixture" "{\"schema\": 1, $classes}"
    run bash -c '. "$1"; audit_scope_init "$2"' _ "$SCOPE_LIBRARY" "$fixture"
    [ "$status" -eq 1 ] || { echo "$classes: status $status"; return 1; }
    grep -qF 'the path classes in' <<<"$output" || { echo "$classes: $output"; return 1; }
  done
}

@test "owner-read audited: a path added to the protected set or ENFORCEMENT_PATHS is audited inside outOfScope" {
  local fixture="$BATS_TEST_TMPDIR/owners"
  write_fixture_classes "$fixture" '{"schema": 1, "outOfScope": ["docs/**"]}'
  write_fixture_owners "$fixture" 'docs/protected/**' 'docs/enforced.md'
  run bash -c '. "$1"; audit_scope_init "$2" && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$fixture" <<'PATHS'
docs/x.md
docs/protected/a.md
docs/enforced.md
PATHS
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf '%s\t%s\n' docs/x.md - docs/protected/a.md audited docs/enforced.md audited)" ]
}

@test "owner-read audited: a present owner that does not parse fails the init, naming it" {
  local fixture="$BATS_TEST_TMPDIR/bad-owner" case_label
  for case_label in protected-root-not-array enforcement-unquoted enforcement-unclosed; do
    rm -rf "$fixture"
    write_fixture_classes "$fixture" '{"schema": 1, "outOfScope": ["docs/**"]}'
    write_fixture_owners "$fixture" 'docs/protected/**' 'docs/enforced.md'
    case "$case_label" in
      protected-root-not-array) printf '{"root": "docs/**"}\n' > "$fixture/.gaia/autonomy-protected-paths.json" ;;
      enforcement-unquoted) printf 'ENFORCEMENT_PATHS=(\n  docs/enforced.md\n)\n' > "$fixture/.gaia/scripts/audit-fix-verify-state-lib.sh" ;;
      enforcement-unclosed) printf "ENFORCEMENT_PATHS=(\n  'docs/enforced.md'\n" > "$fixture/.gaia/scripts/audit-fix-verify-state-lib.sh" ;;
    esac
    run bash -c '. "$1"; audit_scope_init "$2"' _ "$SCOPE_LIBRARY" "$fixture"
    [ "$status" -eq 1 ] || { echo "$case_label: status $status"; return 1; }
    grep -qF 'ENFORCEMENT_PATHS' <<<"$output" || { echo "$case_label: $output"; return 1; }
  done
}

# The classifier parses ENFORCEMENT_PATHS as text; the driver sources it. On the
# committed file both readings must give the same list.
# bats test_tags=whole-tree
@test "owner-read audited: the text parse of ENFORCEMENT_PATHS equals the sourced array" {
  local state_library="$REPO_ROOT/.gaia/scripts/audit-fix-verify-state-lib.sh" parsed sourced
  parsed="$(bash -c '. "$1"; _audit_scope_owner_records /nonexistent "$2"' _ "$SCOPE_LIBRARY" "$state_library" | awk -F'\t' '$1 == "audited" { print $2 }')"
  sourced="$(bash -c '. "$1" && printf "%s\n" "${ENFORCEMENT_PATHS[@]}"' _ "$state_library")"
  [ -n "$sourced" ]
  [ "$parsed" = "$sourced" ]
}

@test "audit_scope_init fails closed with a named reason on unreadable classes" {
  # There is no fallback definition: absent, empty, several documents,
  # unparseable, another schema, a
  # class of the wrong shape, an empty glob (which would match every path) or
  # a misspelled or empty class key (whose globs would silently drop) returns non-zero
  # and names the file, and never
  # leaves classes behind from an earlier call: wiki/x.md, out of scope in the
  # committed classes read first, is audited afterwards, the over-review
  # direction.
  local fixture="$BATS_TEST_TMPDIR/unreadable" case_label
  for case_label in absent empty-file two-documents unparseable schema-2 class-not-array empty-glob misspelled-case misspelled-letters empty-key; do
    rm -rf "$fixture"
    mkdir -p "$fixture/.gaia/audit"
    case "$case_label" in
      empty-file) write_fixture_classes "$fixture" '' ;;
      two-documents) write_fixture_classes "$fixture" '{"schema": 1} {"schema": 1}' ;;
      unparseable) write_fixture_classes "$fixture" '{"schema": 1,' ;;
      schema-2) write_fixture_classes "$fixture" '{"schema": 2}' ;;
      class-not-array) write_fixture_classes "$fixture" '{"schema": 1, "app": "src/**"}' ;;
      empty-glob) write_fixture_classes "$fixture" '{"schema": 1, "outOfScope": [""]}' ;;
      misspelled-case) write_fixture_classes "$fixture" '{"schema": 1, "Audited": ["src/**"]}' ;;
      misspelled-letters) write_fixture_classes "$fixture" '{"schema": 1, "specalist": ["src/**"]}' ;;
      empty-key) write_fixture_classes "$fixture" '{"schema": 1, "": ["src/**"]}' ;;
    esac
    run bash -c '
      . "$1"
      audit_scope_init "$3" >/dev/null
      audit_scope_init "$2" || { echo "rc=$?"; audit_label_for_path "wiki/x.md"; exit 0; }
      echo "rc=0"
    ' _ "$SCOPE_LIBRARY" "$fixture" "$REPO_ROOT"
    [ "$status" -eq 0 ] || { echo "$case_label: status $status"; return 1; }
    grep -qF 'rc=1' <<<"$output" || { echo "$case_label: $output"; return 1; }
    grep -qF '/.gaia/audit/path-classes.json' <<<"$output" || { echo "$case_label: names no file"; return 1; }
    grep -qxF audited <<<"$output" || { echo "$case_label: the earlier classes survived"; return 1; }
  done
  true
}

@test "audit_scope_init accepts a \$comment key and a _-prefixed key as notes" {
  local fixture="$BATS_TEST_TMPDIR/notes"
  write_fixture_classes "$fixture" '{"schema": 1, "$comment": "x", "_note": 1, "outOfScope": ["wiki/**"]}'
  # shellcheck source=/dev/null
  . "$SCOPE_LIBRARY"
  audit_scope_init "$fixture"
  [ -z "$(audit_label_for_path "wiki/x.md")" ]
}

@test "audit_scope_init names an empty class key in its refusal" {
  local fixture="$BATS_TEST_TMPDIR/empty-key"
  write_fixture_classes "$fixture" '{"schema": 1, "": ["src/**"]}'
  run bash -c '. "$1"; audit_scope_init "$2"' _ "$SCOPE_LIBRARY" "$fixture"
  [ "$status" -eq 1 ] || { echo "$output"; return 1; }
  grep -qF 'hold a key that is not a class ("")' <<<"$output" || { echo "$output"; return 1; }
  true
}

@test "audit_scope_init refuses a class glob holding ? or [, naming it" {
  local fixture="$BATS_TEST_TMPDIR/wildcard" glob
  for glob in 'docs/?.md' 'src/[ab].ts'; do
    write_fixture_classes "$fixture" "{\"schema\": 1, \"instruction\": [\"$glob\"]}"
    run bash -c '. "$1"; audit_scope_init "$2"' _ "$SCOPE_LIBRARY" "$fixture"
    [ "$status" -eq 1 ] || { echo "$glob: $output"; return 1; }
    grep -qF "($glob)" <<<"$output" || { echo "$glob: $output"; return 1; }
  done
}

@test "audit_scope_init reads the class keys whatever the caller's IFS" {
  local fixture="$BATS_TEST_TMPDIR/ifs"
  write_fixture_classes "$fixture" '{"schema": 1, "outOfScope": ["wiki/**"], "app": ["src/**"]}'
  run bash -c '. "$1"; IFS=$'"'"'\t'"'"'; audit_scope_init "$2" && audit_label_for_path "src/x.ts"' _ "$SCOPE_LIBRARY" "$fixture"
  [ "$status" -eq 0 ] || { echo "$output"; return 1; }
  [ "$output" = app ]
}

@test "audit_scope_init keeps jq's stderr out of the class records on success" {
  # A jq that succeeds but writes a record-shaped line to stderr: merged into
  # the records, it would audit wiki/x.md, which the classes put out of scope.
  local fixture="$BATS_TEST_TMPDIR/stderr" real_jq
  write_fixture_classes "$fixture" '{"schema": 1, "outOfScope": ["wiki/**"]}'
  real_jq="$(command -v jq)"
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  printf '#!/bin/sh\nprintf "audited\\twiki/**\\n" >&2\nexec "%s" "$@"\n' "$real_jq" > "$BATS_TEST_TMPDIR/bin/jq"
  chmod +x "$BATS_TEST_TMPDIR/bin/jq"
  run bash -c '. "$1"; PATH="$3:$PATH"; audit_scope_init "$2" 2>/dev/null && printf "label=[%s]\n" "$(audit_label_for_path wiki/x.md)"' _ "$SCOPE_LIBRARY" "$fixture" "$BATS_TEST_TMPDIR/bin"
  [ "$status" -eq 0 ] || { echo "$output"; return 1; }
  [ "$output" = 'label=[]' ]
}
