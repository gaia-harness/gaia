#!/usr/bin/env bats
#
# Suite for the commit check of `pr-review-record.sh fixed`
# (.gaia/scripts/pr-review-record-lib.sh): which commit proves a routed fix.
#
# Maintainer-only. `.gaia/tests` is release-excluded, so this never reaches an
# adopter.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/lib/pr-review-record-fixed.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  # shellcheck source=/dev/null
  . "$BATS_TEST_DIRNAME/../helpers/pr-review-record-fixture.sh"
  prr_setup
}

# bats test_tags=protected
@test "fixed takes only a commit after the reviewed head that changes the finding's file" {
  local unrelated earlier
  # The commit that created src/a.sh ends up behind the reviewed head.
  earlier="$HEAD_SHA"
  alf_set_line src/a.sh 1 "more"
  alf_commit "extend the feature"
  HEAD_SHA="$ALF_COMMIT"
  write_meta true
  review_folder feat/review
  ran_review "$(entry src/a.sh 3 Major false)" || return 1
  record dispose --id pr-1 --disposition fix
  [ "$status" -eq 0 ] || return 1
  record route-fix --root "$ALF_ROOT" --id pr-1
  [ "$status" -eq 0 ] || return 1
  cp "$RUN_FOLDER/pr-review.json" "$BATS_TEST_TMPDIR/before.json"
  record fixed --root "$ALF_ROOT" --id pr-1 --commit "$HEAD_SHA"
  [ "$status" -eq 1 ] || return 1
  [ "$output" = "pr-1: commit ${HEAD_SHA:0:12} is not a commit after the reviewed head" ] || return 1
  record fixed --root "$ALF_ROOT" --id pr-1 --commit "$earlier"
  [ "$status" -eq 1 ] || return 1
  [ "$output" = "pr-1: commit ${earlier:0:12} is not a commit after the reviewed head" ] || return 1
  alf_set_line README.md 1 "unrelated"
  alf_commit "touch another file"
  unrelated="$ALF_COMMIT"
  record fixed --root "$ALF_ROOT" --id pr-1 --commit "$unrelated"
  [ "$status" -eq 1 ] || return 1
  [ "$output" = "pr-1: commit ${unrelated:0:12} does not change src/a.sh" ] || return 1
  cmp -s "$BATS_TEST_TMPDIR/before.json" "$RUN_FOLDER/pr-review.json" || return 1
  alf_set_line src/a.sh 3 "repaired"
  alf_commit "repair the line"
  record fixed --root "$ALF_ROOT" --id pr-1 --commit "$ALF_COMMIT"
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
  [ "$(recorded '.review_fix_commits | join(",")')" = "$ALF_COMMIT" ] || return 1
}

@test "fixed takes the repair of a file whose name holds a non-ASCII letter" {
  review_folder feat/review
  alf_fill "src/café.sh" 3 feature
  alf_commit "add the file"
  HEAD_SHA="$ALF_COMMIT"
  write_meta true
  printf 'src/café.sh\n' >>"$BUNDLE/changed-files.txt"
  ran_review "$(entry "src/café.sh" 2 Major false)" || return 1
  record dispose --id pr-1 --disposition fix
  [ "$status" -eq 0 ] || return 1
  record route-fix --root "$ALF_ROOT" --id pr-1
  [ "$status" -eq 0 ] || return 1
  alf_set_line "src/café.sh" 2 "repaired"
  alf_commit "repair the line"
  record fixed --root "$ALF_ROOT" --id pr-1 --commit "$ALF_COMMIT"
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
}

@test "fixed takes a repair commit whose changed-file list runs past a pipe buffer" {
  local number
  review_folder feat/review
  ran_review "$(entry src/a.sh 3 Major false)" || return 1
  record dispose --id pr-1 --disposition fix
  [ "$status" -eq 0 ] || return 1
  record route-fix --root "$ALF_ROOT" --id pr-1
  [ "$status" -eq 0 ] || return 1
  alf_set_line src/a.sh 3 "repaired"
  mkdir -p "$ALF_ROOT/src/z-generated"
  for number in $(seq 1 3000); do
    printf '%s\n' "$number" >"$ALF_ROOT/src/z-generated/regenerated-fixture-file-number-$number.txt"
  done
  alf_commit "repair the line and regenerate the fixtures"
  record fixed --root "$ALF_ROOT" --id pr-1 --commit "$ALF_COMMIT"
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
}

@test "fixed judges a merge commit by its change from its first parent" {
  local merge
  review_folder feat/review
  ran_review "$(entry src/a.sh 3 Major false)" || return 1
  record dispose --id pr-1 --disposition fix
  [ "$status" -eq 0 ] || return 1
  record route-fix --root "$ALF_ROOT" --id pr-1
  [ "$status" -eq 0 ] || return 1
  # A merge that changes the file only against its second parent repairs nothing.
  alf_git checkout -q -b side || return 1
  alf_set_line README.md 1 "side"
  alf_commit "touch another file"
  alf_git checkout -q feat/review || return 1
  alf_set_line src/a.sh 3 "repaired"
  alf_commit "repair the line"
  alf_git merge -q --no-ff -m "merge the side branch" side || return 1
  merge="$(alf_git rev-parse HEAD)"
  record fixed --root "$ALF_ROOT" --id pr-1 --commit "$merge"
  [ "$status" -eq 1 ] || return 1
  [ "$output" = "pr-1: commit ${merge:0:12} does not change src/a.sh" ] || return 1
  alf_git checkout -q -b repair || return 1
  alf_set_line src/a.sh 3 "repaired again"
  alf_commit "repair the line again"
  alf_git checkout -q feat/review || return 1
  alf_git merge -q --no-ff -m "merge the repair" repair || return 1
  record fixed --root "$ALF_ROOT" --id pr-1 --commit "$(alf_git rev-parse HEAD)"
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
}

@test "fixed names the error when git cannot read the reviewed head" {
  local missing
  review_folder feat/review
  ran_review "$(entry src/a.sh 3 Major false)" || return 1
  record dispose --id pr-1 --disposition fix
  [ "$status" -eq 0 ] || return 1
  record route-fix --root "$ALF_ROOT" --id pr-1
  [ "$status" -eq 0 ] || return 1
  alf_set_line src/a.sh 3 "repaired"
  alf_commit "repair the line"
  missing="$(printf 'f%.0s' $(seq 1 40))"
  jq --arg head "$missing" '.reviewed_head = $head' "$RUN_FOLDER/pr-review.json" >"$BATS_TEST_TMPDIR/record.json"
  mv "$BATS_TEST_TMPDIR/record.json" "$RUN_FOLDER/pr-review.json"
  record fixed --root "$ALF_ROOT" --id pr-1 --commit "$ALF_COMMIT"
  [ "$status" -eq 1 ] || return 1
  # git's own error comes first; the refusal is the last line.
  [ "${output##*$'\n'}" = "pr-1: cannot check commit ${ALF_COMMIT:0:12} against the reviewed head ${missing:0:12}" ] || return 1
  [ "$(recorded '.findings[0].fix_state')" = routed ] || return 1
}

@test "fixed refuses with its own line when git cannot list the commit's files" {
  local tree
  review_folder feat/review
  ran_review "$(entry src/a.sh 3 Major false)" || return 1
  record dispose --id pr-1 --disposition fix
  [ "$status" -eq 0 ] || return 1
  record route-fix --root "$ALF_ROOT" --id pr-1
  [ "$status" -eq 0 ] || return 1
  alf_set_line src/a.sh 3 "repaired"
  alf_commit "repair the line"
  tree="$(alf_git rev-parse "$ALF_COMMIT^{tree}")"
  rm -f "$ALF_ROOT/.git/objects/${tree:0:2}/${tree:2}"
  record fixed --root "$ALF_ROOT" --id pr-1 --commit "$ALF_COMMIT"
  [ "$status" -eq 1 ] || return 1
  # git's own error comes first; the refusal is the last line.
  [ "${output##*$'\n'}" = "pr-1: cannot list the files commit ${ALF_COMMIT:0:12} changes" ] || return 1
  [ "$(recorded '.findings[0].fix_state')" = routed ] || return 1
}

@test "fixed refuses a commit on a fix routed to the PR body" {
  review_folder feat/review
  ran_review "$(entry "PR body" null Minor false)" || return 1
  record dispose --id pr-1 --disposition fix
  [ "$status" -eq 0 ] || return 1
  record route-fix --root "$ALF_ROOT" --id pr-1
  [ "$output" = body ] || return 1
  alf_set_line src/a.sh 3 "unrelated"
  alf_commit "an unrelated commit"
  record fixed --root "$ALF_ROOT" --id pr-1 --commit "$ALF_COMMIT"
  [ "$status" -eq 1 ] || return 1
  [ "$output" = "pr-1: a fix routed body takes no --commit" ] || return 1
  [ "$(recorded '.findings[0].fix_state')" = routed ] || return 1
}
