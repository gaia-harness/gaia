#!/usr/bin/env bats
#
# The hand-back half of .gaia/scripts/debt-backlog.sh: --record-handback writes
# a record, and --skip-handed-back sets its issue aside only while the record
# still holds.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   .gaia/scripts/bats5.sh .gaia/scripts/tests/debt-backlog-handback.bats

bats_require_minimum_version 1.5.0

setup() {
  SCRIPT="${DEBT_BACKLOG_SCRIPT:-$(cd "$BATS_TEST_DIRNAME/.." && pwd)/debt-backlog.sh}"
  BACKLOG="$BATS_TEST_TMPDIR/backlog.json"
  export SCRIPT
  # shellcheck source=/dev/null
  . "$BATS_TEST_DIRNAME/helpers/debt-backlog.sh"
}

# handback_repository: a main checkout on `main` tracking src/a.sh, and a `gh`
# stub that answers each issue's updated time from $ISSUE_UPDATED_AT.
handback_repository() {
  REPOSITORY="$BATS_TEST_TMPDIR/repository"
  git init -q -b main "$REPOSITORY"
  mkdir -p "$REPOSITORY/src" "$BATS_TEST_TMPDIR/bin"
  printf 'first\n' >"$REPOSITORY/src/a.sh"
  commit_all
  printf '#!/bin/sh\nprintf "%%s\\n" "$ISSUE_UPDATED_AT"\n' >"$BATS_TEST_TMPDIR/bin/gh"
  chmod +x "$BATS_TEST_TMPDIR/bin/gh"
  PATH="$BATS_TEST_TMPDIR/bin:$PATH"
  export ISSUE_UPDATED_AT=2026-01-02T00:00:00Z
  RECORD="$REPOSITORY/.gaia/local/debt/handed-back/1.json"
}

commit_all() {
  git -C "$REPOSITORY" add src
  git -C "$REPOSITORY" -c user.name=t -c user.email=t@example.com commit -q -m change
}

# two_issues <updated-at of issue 1>: issue 1 cites src/a.sh, issue 2 is next.
two_issues() {
  write_backlog "$(issue 1 c/a src/a.sh | jq -c --arg at "$1" '. + {updatedAt: $at}')" \
    "$(issue 2 c/b src/b.sh | jq -c '. + {updatedAt: "2026-01-01T00:00:00Z"}')"
}

hand_back() {
  bash "$SCRIPT" --record-handback "$1" --backlog "$BACKLOG" --root "$REPOSITORY"
}

skipping() {
  run --separate-stderr bash "$SCRIPT" --backlog "$BACKLOG" --skip-handed-back --root "$REPOSITORY"
  [ "$status" -eq 0 ]
}

@test "a handed-back issue is passed over, named once, and the next one is offered" {
  handback_repository
  two_issues 2026-01-01T00:00:00Z
  hand_back 1
  # The hand-back bumped the issue's updated time: the next list carries it.
  two_issues "$ISSUE_UPDATED_AT"
  skipping
  [ "$(field '.candidates')" = '[2]' ]
  [ "$(field '.excluded.handed_back')" = '[1]' ]
  [ "${#stderr_lines[@]}" -eq 1 ]
  [[ "$stderr" == *'#1'*'handed'*'back unfixed'* ]]
}

@test "without --skip-handed-back the record is ignored" {
  handback_repository
  two_issues "$ISSUE_UPDATED_AT"
  hand_back 1
  run --separate-stderr bash "$SCRIPT" --backlog "$BACKLOG" --root "$REPOSITORY"
  [ "$(field '.candidates')" = '[1,2]' ]
  [ "$(field '.excluded | has("handed_back")')" = false ]
}

@test "a change to the issue voids the record" {
  handback_repository
  two_issues "$ISSUE_UPDATED_AT"
  hand_back 1
  two_issues 2026-01-03T00:00:00Z
  skipping
  [ "$(field '.candidates')" = '[1,2]' ]
}

@test "a change to the cited file on the default branch voids the record" {
  handback_repository
  two_issues "$ISSUE_UPDATED_AT"
  hand_back 1
  printf 'second\n' >"$REPOSITORY/src/a.sh"
  commit_all
  skipping
  [ "$(field '.candidates')" = '[1,2]' ]
}

@test "a missing, malformed or unreadable record hides nothing" {
  handback_repository
  two_issues "$ISSUE_UPDATED_AT"
  skipping
  [ "$(field '.candidates')" = '[1,2]' ]
  mkdir -p "${RECORD%/*}"
  local content
  for content in '' 'not json' '[]' '{}' '{"updated_at":"2026-01-02T00:00:00Z"}' \
    '{"updated_at":"2026-01-02T00:00:00Z","path":"src/a.sh","file_state":null}'; do
    printf '%s' "$content" >"$RECORD"
    skipping
    [ "$(field '.candidates')" = '[1,2]' ]
  done
  rm "$RECORD"
  mkdir "$RECORD"
  skipping
  [ "$(field '.candidates')" = '[1,2]' ]
}

@test "a record missing its keys hides no issue that cites no file" {
  handback_repository
  write_backlog "$(issue 1 - - | jq -c --arg at "$ISSUE_UPDATED_AT" '. + {updatedAt: $at}')"
  mkdir -p "${RECORD%/*}"
  printf '{"updated_at":"%s"}' "$ISSUE_UPDATED_AT" >"$RECORD"
  skipping
  [ "$(field '.candidates')" = '[1]' ]
}

@test "a hand-back over an uncommitted edit inside a cited directory hides nothing" {
  handback_repository
  printf 'edited\n' >"$REPOSITORY/src/a.sh"
  write_backlog "$(issue 1 c/a src | jq -c --arg at "$ISSUE_UPDATED_AT" '. + {updatedAt: $at}')"
  hand_back 1
  skipping
  [ "$(field '.candidates')" = '[1]' ]
}

@test "a hand-back that cannot read the issue writes no record" {
  handback_repository
  two_issues "$ISSUE_UPDATED_AT"
  printf '#!/bin/sh\nexit 1\n' >"$BATS_TEST_TMPDIR/bin/gh"
  run --separate-stderr bash "$SCRIPT" --record-handback 1 --backlog "$BACKLOG" --root "$REPOSITORY"
  [ "$status" -eq 2 ]
  [ ! -e "$RECORD" ]
}

@test "a bad record drops only itself, never a good one beside it" {
  handback_repository
  two_issues "$ISSUE_UPDATED_AT"
  hand_back 1
  printf 'not json' >"${RECORD%/*}/2.json"
  skipping
  [ "$(field '.candidates')" = '[2]' ]
  [ "$(field '.excluded.handed_back')" = '[1]' ]
}

@test "a checkout behind the default branch hides the issue only until it catches up" {
  handback_repository
  # origin/main is one change to the cited file ahead of the checkout.
  git -C "$REPOSITORY" switch -q -c ahead
  printf 'second\n' >"$REPOSITORY/src/a.sh"
  commit_all
  git -C "$REPOSITORY" update-ref refs/remotes/origin/main HEAD
  git -C "$REPOSITORY" switch -q main
  two_issues "$ISSUE_UPDATED_AT"
  hand_back 1
  skipping
  [ "$(field '.candidates')" = '[2]' ]
  git -C "$REPOSITORY" merge -q --ff-only refs/remotes/origin/main
  skipping
  [ "$(field '.candidates')" = '[1,2]' ]
}

@test "a citation by file name alone voids the record when a file of that name changes" {
  handback_repository
  write_backlog "$(issue 1 - - "" code 'see a.sh:1' | jq -c --arg at "$ISSUE_UPDATED_AT" '. + {updatedAt: $at}')"
  hand_back 1
  skipping
  [ "$(field '.candidates')" = '[]' ]
  printf 'second\n' >"$REPOSITORY/src/a.sh"
  commit_all
  skipping
  [ "$(field '.candidates')" = '[1]' ]
}

@test "a hand-back from a worktree behind the main checkout hides nothing" {
  handback_repository
  git -C "$REPOSITORY" branch older
  printf 'second\n' >"$REPOSITORY/src/a.sh"
  commit_all
  git -C "$REPOSITORY" worktree add -q "$BATS_TEST_TMPDIR/older" older
  two_issues "$ISSUE_UPDATED_AT"
  bash "$SCRIPT" --record-handback 1 --backlog "$BACKLOG" --root "$BATS_TEST_TMPDIR/older"
  skipping
  [ "$(field '.candidates')" = '[1,2]' ]
}

@test "a hand-back over an uncommitted edit to the cited file hides nothing" {
  handback_repository
  printf 'edited\n' >"$REPOSITORY/src/a.sh"
  two_issues "$ISSUE_UPDATED_AT"
  hand_back 1
  skipping
  [ "$(field '.candidates')" = '[1,2]' ]
}

@test "a hand-back over an uncommitted rename of the cited file hides nothing" {
  handback_repository
  git -C "$REPOSITORY" mv src/a.sh src/b.sh
  two_issues "$ISSUE_UPDATED_AT"
  hand_back 1
  skipping
  [ "$(field '.candidates')" = '[1,2]' ]
}

# `diff.relative` narrows `git diff` to the directory it runs in.
@test "a hand-back from a subdirectory sees an edit outside it under diff.relative" {
  handback_repository
  git -C "$REPOSITORY" config diff.relative true
  mkdir "$REPOSITORY/other"
  printf 'edited\n' >"$REPOSITORY/src/a.sh"
  two_issues "$ISSUE_UPDATED_AT"
  bash "$SCRIPT" --record-handback 1 --backlog "$BACKLOG" --root "$REPOSITORY/other"
  skipping
  [ "$(field '.candidates')" = '[1,2]' ]
}

@test "an uncommitted edit to a same-named file elsewhere leaves the record standing" {
  handback_repository
  mkdir -p "$REPOSITORY/src/nested/src"
  printf 'first\n' >"$REPOSITORY/src/nested/src/a.sh"
  commit_all
  printf 'edited\n' >"$REPOSITORY/src/nested/src/a.sh"
  two_issues "$ISSUE_UPDATED_AT"
  hand_back 1
  skipping
  [ "$(field '.candidates')" = '[2]' ]
}

# cites <body> <tracked file>: hands back a keyless issue whose body is <body>,
# then expects it hidden until <tracked file> changes.
cites() {
  handback_repository
  mkdir -p "$REPOSITORY/${2%/*}"
  printf 'cited\n' >"$REPOSITORY/$2"
  git -C "$REPOSITORY" add -- "$2"
  commit_all
  write_backlog "$(issue 1 - - "" code "$1" | jq -c --arg at "$ISSUE_UPDATED_AT" '. + {updatedAt: $at}')"
  hand_back 1
  skipping
  [ "$(field '.candidates')" = '[]' ]
  printf 'second\n' >"$REPOSITORY/$2"
  git -C "$REPOSITORY" add -- "$2"
  commit_all
  skipping
  [ "$(field '.candidates')" = '[1]' ]
}

@test "a citation of a path holding spaces voids the record when the file changes" {
  cites 'see `wiki/concepts/GAIA Next.md:20`' 'wiki/concepts/GAIA Next.md'
}

@test "a citation wrapped in a Markdown link voids the record when the file changes" {
  cites 'see [src/a.sh:12](x)' src/a.sh
}

@test "a bold citation voids the record when the file changes" {
  cites 'see **src/a.sh:12**' src/a.sh
}

@test "a citation under the legacy package root voids the record when the file changes" {
  cites 'see frontend/app/x.ts:3' apps/web/app/x.ts
}

@test "a citation of a file name with spaces and parentheses voids the record when the file changes" {
  cites 'see `wiki/concepts/Local Sync (Concept).md:12`' 'wiki/concepts/Local Sync (Concept).md'
}

# track <file>...: commits each file into the fixture repository.
track() {
  local file
  for file in "$@"; do
    mkdir -p "$REPOSITORY/${file%/*}"
    printf 'cited\n' >"$REPOSITORY/$file"
    git -C "$REPOSITORY" add -- "$file"
  done
  git -C "$REPOSITORY" -c user.name=t -c user.email=t@example.com commit -q -m track
}

# hand_back_body <body>: hands back a keyless issue 1 whose body is <body>.
hand_back_body() {
  write_backlog "$(issue 1 - - "" code "$1" | jq -c --arg at "$ISSUE_UPDATED_AT" '. + {updatedAt: $at}')"
  hand_back 1
}

@test "the record follows the page cited first, not a longer name cited later" {
  handback_repository
  track 'wiki/Git Flow.md' 'wiki/PR Merge Flow.md'
  hand_back_body 'see wiki/Git Flow.md:20 and wiki/PR Merge Flow.md:5'
  printf 'second\n' >"$REPOSITORY/wiki/Git Flow.md"
  git -C "$REPOSITORY" add wiki
  git -C "$REPOSITORY" -c user.name=t -c user.email=t@example.com commit -q -m change
  skipping
  [ "$(field '.candidates')" = '[1]' ]
}

@test "a legacy-root citation follows the real file, not one that only ends in it" {
  handback_repository
  track 'fixtures/frontend/x.json' 'apps/web/x.json'
  hand_back_body 'see frontend/x.json:3'
  printf 'second\n' >"$REPOSITORY/apps/web/x.json"
  git -C "$REPOSITORY" add apps
  git -C "$REPOSITORY" -c user.name=t -c user.email=t@example.com commit -q -m change
  skipping
  [ "$(field '.candidates')" = '[1]' ]
}

@test "a bold citation of a staged file the checkout does not hold hides nothing" {
  handback_repository
  git -C "$REPOSITORY" switch -q -c ahead
  track src/new.sh
  git -C "$REPOSITORY" update-ref refs/remotes/origin/main HEAD
  git -C "$REPOSITORY" switch -q main
  mkdir -p "$REPOSITORY/src"
  printf 'staged\n' >"$REPOSITORY/src/new.sh"
  git -C "$REPOSITORY" add src/new.sh
  hand_back_body 'see **src/new.sh:12**'
  skipping
  [ "$(field '.candidates')" = '[1]' ]
}

@test "a cited path that names no file, past or present, hides nothing" {
  handback_repository
  write_backlog "$(issue 1 - - "" code 'see src/never.sh:1' | jq -c --arg at "$ISSUE_UPDATED_AT" '. + {updatedAt: $at}')"
  hand_back 1
  skipping
  [ "$(field '.candidates')" = '[1]' ]
}

@test "an issue whose key path was never tracked stays hidden" {
  handback_repository
  write_backlog "$(issue 1 c/a src/never.sh | jq -c --arg at "$ISSUE_UPDATED_AT" '. + {updatedAt: $at}')"
  hand_back 1
  skipping
  [ "$(field '.candidates')" = '[]' ]
}

@test "an uncommitted edit hides nothing when history deleted the cited legacy spelling" {
  handback_repository
  track frontend/app/x.ts
  mkdir -p "$REPOSITORY/apps/web/app"
  git -C "$REPOSITORY" mv frontend/app/x.ts apps/web/app/x.ts
  git -C "$REPOSITORY" -c user.name=t -c user.email=t@example.com commit -q -m move
  printf 'edited\n' >"$REPOSITORY/apps/web/app/x.ts"
  hand_back_body 'see frontend/app/x.ts:3'
  skipping
  [ "$(field '.candidates')" = '[1]' ]
}

@test "an issue whose cited file was deleted before the hand-back stays hidden" {
  handback_repository
  git -C "$REPOSITORY" rm -q src/a.sh
  git -C "$REPOSITORY" -c user.name=t -c user.email=t@example.com commit -q -m remove
  two_issues "$ISSUE_UPDATED_AT"
  hand_back 1
  skipping
  [ "$(field '.candidates')" = '[2]' ]
}

@test "a citation written with a leading ./ voids the record when the file changes" {
  handback_repository
  write_backlog "$(issue 1 - - "" code 'see ./src/a.sh:1' | jq -c --arg at "$ISSUE_UPDATED_AT" '. + {updatedAt: $at}')"
  hand_back 1
  skipping
  [ "$(field '.candidates')" = '[]' ]
  printf 'second\n' >"$REPOSITORY/src/a.sh"
  commit_all
  skipping
  [ "$(field '.candidates')" = '[1]' ]
}
