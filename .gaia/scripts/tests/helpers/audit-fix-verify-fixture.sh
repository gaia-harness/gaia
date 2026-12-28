# shellcheck shell=bash disable=SC2119,SC2120,SC2154
# Fixture helpers shared by the audit-fix-verify suites: a scratch git
# repository, the input files of the check, and the assertions on its result.
# Source it, and call setup_verifier_fixture from setup().
# AUDIT_FIX_VERIFY_SCRIPT points a suite at a mutant copy for the mutation proofs.

SCRIPT="${AUDIT_FIX_VERIFY_SCRIPT:-$BATS_TEST_DIRNAME/../audit-fix-verify.sh}"

sha() { shasum -a 256 <"$1" | cut -d' ' -f1; }

make_repo() {
  local directory="$1"
  mkdir -p "$directory"
  git -C "$directory" init -q -b main
  git -C "$directory" config user.email t@example.com
  git -C "$directory" config user.name t
  git -C "$directory" config commit.gpgsign false
  printf '.gaia/local/\n' >"$directory/.gitignore"
  local file_name
  for file_name in a.txt b.txt c.txt stray.txt "with space.txt" CHANGELOG.md; do
    printf 'base %s\n' "$file_name" >"$directory/$file_name"
  done
  git -C "$directory" add -A
  git -C "$directory" commit -q -m base
}

setup_verifier_fixture() {
  REPO="$BATS_TEST_TMPDIR/repo"
  make_repo "$REPO"
  RUN_FOLDER="$REPO/.gaia/local/runs/b"
  mkdir -p "$RUN_FOLDER"
  DISPOSITIONS_FILE="$RUN_FOLDER/dispositions-1.json"
  BASELINE_FILE="$RUN_FOLDER/baseline-1.json"
  RESULT_FILE="$RUN_FOLDER/fixer-1-audit.json"
  VERIFIER_OUTPUT_FILE="$RUN_FOLDER/verifier-1-1.json"
  ATTEMPT=1
}

# write_dispositions <entries-json> [allowed-json]
write_dispositions() {
  jq -n --argjson entries "$1" --argjson allowed_paths "${2:-[]}" \
    '{schema: 1, round: 1, tree: "abc", root: "x", enforcement_paths_allowed: $allowed_paths, entries: $entries}' >"$DISPOSITIONS_FILE"
}

# Two fix entries (a.txt, b.txt) and one accepted residual.
default_entries() {
  printf '%s' '[
    {"member":"m","finding_class":"c1","path":"a.txt","line":3,"disposition":"fix"},
    {"member":"m","finding_class":"c2","path":"b.txt","line":5,"disposition":"fix"},
    {"member":"m","finding_class":"c3","path":"c.txt","line":null,"disposition":"accept-residual"}]'
}

default_result() {
  printf '%s' '{"schema":1,"round":1,"attempt":1,"results":[
    {"member":"m","finding_class":"c1","path":"a.txt","line":3,"disposition":"fixed","reason":"r","changed_paths":["a.txt"]},
    {"member":"m","finding_class":"c2","path":"b.txt","line":5,"disposition":"fixed","reason":"r","changed_paths":["b.txt"]}],
    "changed_paths":["a.txt","b.txt"],"reverted_paths":[]}'
}

take_baseline() {
  bash "$SCRIPT" baseline --root "$REPO" --round 1 --out "$BASELINE_FILE"
}

take_digests() {
  DISPOSITIONS_SHA="$(sha "$DISPOSITIONS_FILE")"
  BASELINE_SHA="$(sha "$BASELINE_FILE")"
}

# working_tree_id: a write-tree id of the fixture's working content.
working_tree_id() {
  local index_file="$BATS_TEST_TMPDIR/wt-index"
  GIT_INDEX_FILE="$index_file" git -C "$REPO" read-tree HEAD
  GIT_INDEX_FILE="$index_file" git -C "$REPO" add -A
  GIT_INDEX_FILE="$index_file" git -C "$REPO" write-tree
}

# Standard setup: dispositions, baseline, digests.
prepare() {
  write_dispositions "$(default_entries)" "${1:-[]}"
  take_baseline
  take_digests
}

# do_check [<option>...]: the check on the fixture, with any further options.
do_check() {
  run bash "$SCRIPT" check --root "$REPO" --round 1 --attempt "$ATTEMPT" \
    --dispositions "$DISPOSITIONS_FILE" --dispositions-sha "$DISPOSITIONS_SHA" \
    --baseline "$BASELINE_FILE" --baseline-sha "$BASELINE_SHA" \
    --result "$RESULT_FILE" --out "$VERIFIER_OUTPUT_FILE" "$@"
}

edit() { printf 'fixer edit\n' >>"$REPO/$1"; }

# reset_case: return the fixture to its committed state between the rows of a
# merged case table, so each row starts clean.
reset_case() {
  git -C "$REPO" reset -q --hard HEAD
  git -C "$REPO" clean -fdq
  rm -rf "$RUN_FOLDER"
  mkdir -p "$RUN_FOLDER"
  ATTEMPT=1
  VERIFIER_OUTPUT_FILE="$RUN_FOLDER/verifier-1-1.json"
}

# prepare_with_dirty_record <path>: a baseline that records <path> as dirty
# with its edited content. The real baseline subcommand refuses a dirty tree,
# so this forges the record to keep the check's revert and further-edit
# comparison proven against a baseline that carries a dirty entry.
prepare_with_dirty_record() {
  write_dispositions "$(default_entries)"
  take_baseline
  edit "$1"
  local blob
  blob="$(git -C "$REPO" hash-object -- "$1")"
  jq --arg dirty_path "$1" --arg blob "$blob" '.dirty[$dirty_path] = $blob' "$BASELINE_FILE" >"$BASELINE_FILE.new"
  mv "$BASELINE_FILE.new" "$BASELINE_FILE"
  take_digests
}

assert_fail_kind() {
  local kind="$1" needle="${2:-}"
  [ "$status" -eq 1 ] || {
    echo "status=$status output=$output"
    return 1
  }
  [ "$(jq -r '.pass' "$VERIFIER_OUTPUT_FILE")" = false ] || return 1
  jq -e --arg kind "$kind" '[.errors[].kind] | index($kind) != null' "$VERIFIER_OUTPUT_FILE" >/dev/null || {
    echo "no $kind error: $(cat "$VERIFIER_OUTPUT_FILE")"
    return 1
  }
  case "$output" in
    *"$kind"*) ;;
    *)
      echo "stderr lacks $kind: $output"
      return 1
      ;;
  esac
  if [ -n "$needle" ]; then
    case "$output" in
      *"$needle"*) ;;
      *)
        echo "stderr lacks '$needle': $output"
        return 1
        ;;
    esac
  fi
  return 0
}

TEST_FILE=app/thing.test.ts

# seed_test_file [<entries-json>]: commit a test file into the fixture's base,
# then prepare.
seed_test_file() {
  mkdir -p "$REPO/app"
  cat >"$REPO/$TEST_FILE" <<'TS'
it('lists the rows', () => {
  expect(rows).toHaveLength(3);
  expect(rows[0].name).toBe('first');
});
it('names the owner', () => {
  expect(owner).toBe('ada');
});
TS
  git -C "$REPO" add -A
  git -C "$REPO" commit -q --allow-empty -m test-file
  write_dispositions "${1:-$(default_entries)}"
  take_baseline
  take_digests
}

# edit_test <sed-expression>: a fixer edit of the seeded test file.
edit_test() {
  sed -E "$1" "$REPO/$TEST_FILE" >"$BATS_TEST_TMPDIR/edited" && cp "$BATS_TEST_TMPDIR/edited" "$REPO/$TEST_FILE"
}

# check_with_test_file: the default fixer result, also declaring the test file.
check_with_test_file() {
  edit a.txt
  edit b.txt
  default_result | jq --arg path "$TEST_FILE" '.changed_paths += [$path]' >"$RESULT_FILE"
  do_check
}

assert_passes() {
  [ "$status" -eq 0 ] || {
    echo "status=$status output=$output"
    return 1
  }
}
