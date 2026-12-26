#!/usr/bin/env bats
#
# How .gaia/scripts/debt-backlog.sh matches a hand-back record's cited path: the
# spellings a body or a key can cite a file by, and the files history deleted or
# no tree holds yet.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   .gaia/scripts/bats5.sh .gaia/scripts/tests/debt-backlog-handback-citations.bats

bats_require_minimum_version 1.5.0

setup() {
  SCRIPT="${DEBT_BACKLOG_SCRIPT:-$(cd "$BATS_TEST_DIRNAME/.." && pwd)/debt-backlog.sh}"
  BACKLOG="$BATS_TEST_TMPDIR/backlog.json"
  export SCRIPT BACKLOG
  # shellcheck source=/dev/null
  . "$BATS_TEST_DIRNAME/helpers/debt-backlog.sh"
  # shellcheck source=/dev/null
  . "$BATS_TEST_DIRNAME/helpers/debt-backlog-handback.sh"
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

@test "a body citation that names no file, past or present, hides nothing" {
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

@test "an unmatched key path that is not a plain path hides nothing" {
  handback_repository
  local path
  # shellcheck disable=SC2016 # the backticks are literal
  for path in 'src/a.sh:12' 'src/a.sh#L12' '<repo>/src/a.sh' 'src/*.sh' 'src/?.sh' \
    'src/{a}.sh' 'src/[a].sh' 'src\a.sh' '`src/a.sh`' 'src/../src/a.sh' 'src/./a.sh' 'src//a.sh' \
    'src/a.sh:L12' 'src/a.sh#12' 'src/a.sh (line 12)'; do
    write_backlog "$(issue 1 c/a "$path" | jq -c --arg at "$ISSUE_UPDATED_AT" '. + {updatedAt: $at}')"
    hand_back 1
    skipping
    [ "$(field '.candidates')" = '[1]' ] || { echo "hidden: $path"; return 1; }
  done
}

@test "an absolute key path outside every checkout is recorded without reading deletions from history" {
  handback_repository
  local real_git
  real_git="$(command -v git)"
  # Fails only the history walk for deleted names.
  printf '#!/bin/sh\ncase "$*" in *--diff-filter=D*) exit 1 ;; esac\nexec "%s" "$@"\n' "$real_git" \
    >"$BATS_TEST_TMPDIR/bin/git"
  chmod +x "$BATS_TEST_TMPDIR/bin/git"
  write_backlog "$(issue 1 c/a /nowhere/src/a.sh | jq -c --arg at "$ISSUE_UPDATED_AT" '. + {updatedAt: $at}')"
  hand_back 1
  skipping
  [ "$(field '.candidates')" = '[1]' ]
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

@test "a key path written with a trailing slash voids the record when a file under it changes" {
  handback_repository
  write_backlog "$(issue 1 c/a src/ | jq -c --arg at "$ISSUE_UPDATED_AT" '. + {updatedAt: $at}')"
  hand_back 1
  skipping
  [ "$(field '.candidates')" = '[]' ]
  printf 'second\n' >"$REPOSITORY/src/a.sh"
  commit_all
  skipping
  [ "$(field '.candidates')" = '[1]' ]
}

@test "a key path written as an absolute path stays hidden until the file changes" {
  handback_repository
  write_backlog "$(issue 1 c/a "$REPOSITORY/src/a.sh" | jq -c --arg at "$ISSUE_UPDATED_AT" '. + {updatedAt: $at}')"
  hand_back 1
  skipping
  [ "$(field '.candidates')" = '[]' ]
  printf 'second\n' >"$REPOSITORY/src/a.sh"
  commit_all
  skipping
  [ "$(field '.candidates')" = '[1]' ]
}

@test "a key path into a linked or removed worktree voids the record when the file changes" {
  handback_repository
  git -C "$REPOSITORY" worktree add -q -b linked "$REPOSITORY/trees/linked"
  local path
  # The linked path is physical, as git lists it, and outside the folder a
  # removed worktree is recognized by, so only the deepest root can read it.
  for path in "$(cd "$REPOSITORY/trees/linked" && pwd -P)/src/a.sh" \
    "$REPOSITORY/.claude/worktrees/removed/src/a.sh"; do
    write_backlog "$(issue 1 c/a "$path" | jq -c --arg at "$ISSUE_UPDATED_AT" '. + {updatedAt: $at}')"
    hand_back 1
    skipping
    [ "$(field '.candidates')" = '[]' ] || { echo "offered: $path"; return 1; }
    printf '%s\n' "$path" >"$REPOSITORY/src/a.sh"
    commit_all
    skipping
    [ "$(field '.candidates')" = '[1]' ] || { echo "hidden: $path"; return 1; }
  done
}

@test "a hand-back over an uncommitted edit hides nothing when a directory is cited by a partial path" {
  handback_repository
  mkdir -p "$REPOSITORY/src/scripts/tests"
  printf 'first\n' >"$REPOSITORY/src/scripts/tests/t.sh"
  commit_all
  printf 'edited\n' >"$REPOSITORY/src/scripts/tests/t.sh"
  write_backlog "$(issue 1 c/a scripts/tests | jq -c --arg at "$ISSUE_UPDATED_AT" '. + {updatedAt: $at}')"
  hand_back 1
  skipping
  [ "$(field '.candidates')" = '[1]' ]
}

@test "an issue whose body cites a file deleted before the hand-back stays hidden" {
  handback_repository
  git -C "$REPOSITORY" rm -q src/a.sh
  git -C "$REPOSITORY" -c user.name=t -c user.email=t@example.com commit -q -m remove
  write_backlog "$(issue 1 - - "" code 'see src/a.sh:1' | jq -c --arg at "$ISSUE_UPDATED_AT" '. + {updatedAt: $at}')"
  hand_back 1
  skipping
  [ "$(field '.candidates')" = '[]' ]
}

@test "a staged file wins over the legacy spelling that history deleted" {
  handback_repository
  mkdir -p "$REPOSITORY/frontend/app"
  printf 'old\n' >"$REPOSITORY/frontend/app/x.ts"
  git -C "$REPOSITORY" add frontend
  commit_all
  git -C "$REPOSITORY" rm -q frontend/app/x.ts
  git -C "$REPOSITORY" -c user.name=t -c user.email=t@example.com commit -q -m remove
  mkdir -p "$REPOSITORY/apps/web/app"
  printf 'new\n' >"$REPOSITORY/apps/web/app/x.ts"
  git -C "$REPOSITORY" add apps
  write_backlog "$(issue 1 - - "" code 'see frontend/app/x.ts:3' | jq -c --arg at "$ISSUE_UPDATED_AT" '. + {updatedAt: $at}')"
  hand_back 1
  skipping
  [ "$(field '.candidates')" = '[1]' ]
}

@test "an issue whose key path was deleted before the hand-back stays hidden" {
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
