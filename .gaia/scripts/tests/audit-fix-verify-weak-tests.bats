#!/usr/bin/env bats
# bats file_tags=installed-dependencies
# audit-fix-verify.sh: what a weak test's fix may do to test files. The check
# lists tests with the extractor, which needs the installed `typescript`.

. "$BATS_TEST_DIRNAME/helpers/audit-fix-verify-fixture.sh"

setup() {
  . "$BATS_TEST_DIRNAME/../../tests/hooks/helpers/require-node-typescript.sh"
  require_node_typescript "$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  setup_verifier_fixture
}

# seed_weak_test [<file> <title>]: a test-value entry for that test, by default one
# of the seeded test file, in a fixture that holds the extractor the check runs.
seed_weak_test() {
  mkdir -p "$REPO/.gaia/scripts/test-signals"
  cp "$BATS_TEST_DIRNAME"/../test-signals/*.mjs "$REPO/.gaia/scripts/test-signals/"
  ln -sfn "$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)/node_modules" "$REPO/node_modules"
  printf 'node_modules\n' >>"$REPO/.gitignore"
  mkdir -p "$REPO/suite"
  printf '@test "a" {\n  true\n}\n@test "b" {\n  true\n}\n' >"$REPO/suite/a.bats"
  seed_test_file "$(default_entries | jq -c --arg path "${1:-$TEST_FILE}" --arg title "${2:-names the owner}" \
    '.[0].path = $path | .[0].reason = "test-value" | .[0].title = "Weak test: " + $title')"
}

# check_weak_test [<file>]: the fixer says it fixed the weak test.
check_weak_test() {
  edit b.txt
  default_result | jq --arg path "${1:-$TEST_FILE}" '.results[0].path = $path | .changed_paths = ["b.txt", $path]
    | .results[0].changed_paths = [$path]' >"$RESULT_FILE"
  do_check
}

# bats test_tags=protected
@test "lost tests: a weak test may be tightened, never deleted, merged away or stopped" {
  local line
  # row: tightened, with one more test and a query's own skip
  seed_weak_test
  edit_test "s/toBe\('ada'\)/toEqual({name: 'ada'})/"
  printf '%s\n' "it('pages', () => {" '  expect(list({skip: 10}).skip(2)).toEqual([]);' '});' >>"$REPO/$TEST_FILE"
  check_weak_test
  assert_passes || return 1
  # row: the file deleted
  reset_case
  seed_weak_test
  rm "$REPO/$TEST_FILE"
  check_weak_test
  assert_fail_kind weak-test-lost "$TEST_FILE: the file was deleted" || return 1
  # row: merged into its neighbor, each assertion kept
  reset_case
  seed_weak_test
  edit_test "/^\}\);\$/d;/names the owner/d"
  printf '});\n' >>"$REPO/$TEST_FILE"
  check_weak_test
  assert_fail_kind weak-test-lost "$TEST_FILE: the test 'names the owner' is gone" || return 1
  # row: a file the extractor cannot read
  reset_case
  seed_weak_test
  printf '%s\n' "it('open', () => {" >>"$REPO/$TEST_FILE"
  check_weak_test
  assert_fail_kind weak-test-lost "$TEST_FILE: its tests cannot be listed" || return 1
  # rows: markers, the ones only a weak test's file is searched for included
  for line in "it.skip('names the owner', () => {" "it('names the owner', {skip: true}, () => {" \
    "it('names the owner', {todo: 'later'}, () => {" "it('names the owner', (context) => { context.skip();" \
    "it('names the owner', ({skip}) => { skip('later');" "it('names the owner', () => { return;" \
    "it('names the owner', () => { if (!owner) return"; do
    reset_case
    seed_weak_test
    REPLACEMENT="$line" awk '/names the owner/ { print ENVIRON["REPLACEMENT"]; next } { print }' \
      "$REPO/$TEST_FILE" >"$BATS_TEST_TMPDIR/edited" && cp "$BATS_TEST_TMPDIR/edited" "$REPO/$TEST_FILE"
    check_weak_test
    assert_fail_kind weak-test-lost "$TEST_FILE: it" || return 1
  done
  # row: a story's tag changed to the one that stops its test
  reset_case
  seed_weak_test
  printf '%s\n' "export const tagged = {tags: ['play']};" >>"$REPO/$TEST_FILE"
  git -C "$REPO" commit -qam tagged
  take_baseline
  take_digests
  edit_test "s/'play'/'!test'/"
  check_weak_test
  assert_fail_kind weak-test-lost "$TEST_FILE: export const tagged" || return 1
  # rows: a bats test that returns early, alone on its line or after a check
  for line in 'return' 'false || return 0'; do
    reset_case
    seed_weak_test suite/a.bats b
    printf '@test "a" {\n  true\n}\n@test "b" {\n  %s\n  true\n}\n' "$line" >"$REPO/suite/a.bats"
    check_weak_test suite/a.bats
    assert_fail_kind weak-test-lost "suite/a.bats: " || return 1
  done
  # rows: a bats test skipped, and one deleted
  reset_case
  seed_weak_test suite/a.bats b
  printf '@test "a" {\n  true\n}\n@test "b" {\n  skip\n  true\n}\n' >"$REPO/suite/a.bats"
  check_weak_test suite/a.bats
  assert_fail_kind weak-test-lost "suite/a.bats: skip" || return 1
  reset_case
  seed_weak_test suite/a.bats b
  printf '@test "a" {\n  true\n}\n' >"$REPO/suite/a.bats"
  check_weak_test suite/a.bats
  assert_fail_kind weak-test-lost "suite/a.bats: the test 'b' is gone"
}

# rewrite_test <title> [<line>...]: gives the test of that title these lines as its body.
rewrite_test() {
  local title="$1"
  shift
  TITLE="$title" BODY="$(printf '%s\n' "$@")" awk '
    index($0, "it(\047" ENVIRON["TITLE"] "\047") { print; if (ENVIRON["BODY"] != "") print ENVIRON["BODY"]; skipping = 1; next }
    skipping && /^}\);/ { skipping = 0 }
    !skipping { print }' "$REPO/$TEST_FILE" >"$BATS_TEST_TMPDIR/edited" && cp "$BATS_TEST_TMPDIR/edited" "$REPO/$TEST_FILE"
}

# bats test_tags=protected
@test "lost tests: beside a weak test's fix, each test of its file keeps its name, and one no entry names its body" {
  # row: a neighbor emptied
  seed_weak_test
  rewrite_test 'lists the rows'
  edit_test "s/toBe\('ada'\)/toEqual({name: 'ada'})/"
  check_weak_test
  assert_fail_kind weak-test-lost "$TEST_FILE: the test 'lists the rows', which no entry names, was changed" || return 1
  # row: a neighbor weakened in a literal alone
  reset_case
  seed_weak_test
  edit_test "s/toHaveLength\(3\)/toHaveLength(0)/"
  check_weak_test
  assert_fail_kind weak-test-lost "$TEST_FILE: the test 'lists the rows', which no entry names, was changed" || return 1
  # row: the weak test swapped for another, so the file holds as many
  reset_case
  seed_weak_test
  edit_test "s/names the owner/renders/"
  check_weak_test
  assert_fail_kind weak-test-lost "$TEST_FILE: the test 'names the owner' is gone" || return 1
  # row: a neighbor swapped for another
  reset_case
  seed_weak_test
  edit_test "s/lists the rows/renders/"
  check_weak_test
  assert_fail_kind weak-test-lost "$TEST_FILE: the test 'lists the rows' is gone" || return 1
  # row: a test with no literal title lost, a named one added
  reset_case
  seed_weak_test
  printf '%s\n' "it(title, () => {" '  expect(rows).toEqual([]);' '});' >>"$REPO/$TEST_FILE"
  git -C "$REPO" commit -qam untitled
  take_baseline
  take_digests
  edit_test "s/it\(title,/it('empties',/"
  check_weak_test
  assert_fail_kind weak-test-lost "$TEST_FILE: a test with no literal title is gone" || return 1
  # rows: a table test whose title is tokens alone, removed or emptied
  local row
  for row in "| is gone" "test.each(cases)('\$name', () => {});|, which no entry names, was changed"; do
    reset_case
    seed_weak_test
    printf '%s\n' "test.each(cases)('\$name', ({input}) => { expect(parse(input)).toBe(true); });" >>"$REPO/$TEST_FILE"
    git -C "$REPO" commit -qam table
    take_baseline
    take_digests
    REPLACEMENT="${row%%|*}" awk '/^test\.each/ { print ENVIRON["REPLACEMENT"]; next } { print }' \
      "$REPO/$TEST_FILE" >"$BATS_TEST_TMPDIR/edited" && cp "$BATS_TEST_TMPDIR/edited" "$REPO/$TEST_FILE"
    check_weak_test
    assert_fail_kind weak-test-lost "$TEST_FILE: the test '\$name'${row##*|}" || return 1
  done
  # row: the weak test is not in the file, so nothing shows what its fix may change
  reset_case
  seed_weak_test "$TEST_FILE" 'names nobody'
  edit_test "s/toBe\('ada'\)/toEqual({name: 'ada'})/"
  check_weak_test
  assert_fail_kind weak-test-lost "$TEST_FILE: the weak test 'names nobody' is not in it" || return 1
  # row: another entry names the file, so its repair may change the neighbor
  reset_case
  seed_weak_test
  write_dispositions "$(jq -c --arg path "$TEST_FILE" '.entries | .[1].title = "the rows in " + $path + " are wrong"' "$DISPOSITIONS_FILE")"
  take_baseline
  take_digests
  edit_test "s/toHaveLength\(3\)/toHaveLength(4)/"
  check_weak_test
  assert_passes
}

# bats test_tags=protected
@test "lost tests: a weak test's finding licenses no change to another test it names" {
  local other=app/other.test.ts action
  for action in delete strip literal; do
    reset_case
    seed_weak_test
    printf '%s\n' "it('repeats it', () => {" "  expect(owner).toBe('ada');" '});' >"$REPO/$other"
    git -C "$REPO" add -A
    git -C "$REPO" commit -q --allow-empty -m other
    write_dispositions "$(default_entries | jq -c --arg path "$TEST_FILE" --arg text "repeats $other, fold the two" \
      '.[0] += {path: $path, reason: "test-value", title: "Weak test: names the owner", failure_mode: $text, suggested_fix: $text}')"
    take_baseline
    take_digests
    case "$action" in
      delete) rm "$REPO/$other" ;;
      strip) printf '%s\n' "it('repeats it', () => {" '});' >"$REPO/$other" ;;
      literal) printf '%s\n' "it('repeats it', () => {" "  expect(owner).toBe('');" '});' >"$REPO/$other" ;;
    esac
    edit b.txt
    edit_test "s/toBe\('ada'\)/toEqual({name: 'ada'})/"
    default_result | jq --arg path "$TEST_FILE" --arg other "$other" '.results[0].path = $path
      | .changed_paths = ["b.txt", $path, $other] | .results[0].changed_paths = [$path, $other]' >"$RESULT_FILE"
    do_check
    case "$action" in
      delete) assert_fail_kind test-deleted "$other" || return 1 ;;
      strip) assert_fail_kind assertion-removed "$other" || return 1 ;;
      literal) assert_fail_kind weak-test-lost "$other: the test 'repeats it', which no entry names, was changed" || return 1 ;;
    esac
  done
  # rows: another entry's repair changed the file too, or that entry names it
  local owner_of_change
  for owner_of_change in result entry; do
    reset_case
    seed_weak_test
    [ "$owner_of_change" = result ] ||
      write_dispositions "$(jq -c --arg other "$other" '.entries | .[1].title = "the rows in " + $other + " are wrong"' "$DISPOSITIONS_FILE")"
    take_baseline
    take_digests
    printf '%s\n' "it('repeats her', () => {" "  expect(owner).toBe('');" '});' >"$REPO/$other"
    edit b.txt
    edit_test "s/toBe\('ada'\)/toEqual({name: 'ada'})/"
    default_result | jq --arg path "$TEST_FILE" --arg other "$other" --arg owner "$owner_of_change" '.results[0].path = $path
      | .changed_paths = ["b.txt", $path, $other] | .results[0].changed_paths = [$path, $other]
      | if $owner == "result" then .results[1].changed_paths += [$other] else . end' >"$RESULT_FILE"
    do_check
    assert_passes || return 1
  done
}
