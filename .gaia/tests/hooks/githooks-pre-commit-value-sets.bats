#!/usr/bin/env bats
# .githooks/pre-commit refuses a commit that would hold a duplicated value set.
# Real commits through the real hook and the committed CLI bundle, in a scratch
# project with no frontend package, so no slow step follows the check.
#
# Value sets are written at run time, so this file holds none itself.
# Assertion style: .claude/rules/bats-assertions.md.

# bats file_tags=installed-dependencies

setup() {
  REPO_ROOT=$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)
  . "$BATS_TEST_DIRNAME/helpers/require-node-typescript.sh"
  require_node_typescript "$REPO_ROOT/.gaia/cli"
  PROJECT=$(cd "$BATS_TEST_TMPDIR" && pwd -P)/project
  mkdir -p "$PROJECT/.gaia/scripts" "$PROJECT/.gaia/cli" "$PROJECT/.claude/hooks/lib" \
    "$PROJECT/.githooks" "$PROJECT/node_modules"
  cp "$REPO_ROOT/.githooks/pre-commit" "$PROJECT/.githooks/"
  cp "$REPO_ROOT/.gaia/cli/gaia" "$PROJECT/.gaia/cli/"
  cp "$REPO_ROOT/.gaia/scripts/precommit-packages.sh" "$REPO_ROOT/.gaia/scripts/machine-local-ref-lib.sh" \
    "$PROJECT/.gaia/scripts/"
  cp "$REPO_ROOT/.claude/hooks/lib/gaia-packages.sh" "$REPO_ROOT/.claude/hooks/lib/safe-read.sh" \
    "$PROJECT/.claude/hooks/lib/"
  printf '[]\n' >"$PROJECT/.gaia/packages.json"
  printf 'node_modules\n' >"$PROJECT/.gitignore"
  ln -s "$REPO_ROOT/.gaia/cli/node_modules/typescript" "$PROJECT/node_modules/typescript"
  SHELL_COPY="modes=(light dark system)"
  TYPESCRIPT_SOURCE="export const MODES = ['light', 'dark', 'system'];"
  printf '%s\n' "$TYPESCRIPT_SOURCE" >"$PROJECT/modes.ts"
  printf '# notes\n' >"$PROJECT/notes.md"
  git -C "$PROJECT" init --quiet --initial-branch=main
  git -C "$PROJECT" config user.email test@example.com
  git -C "$PROJECT" config user.name Test
  git -C "$PROJECT" config commit.gpgsign false
  git -C "$PROJECT" add -A
  git -C "$PROJECT" commit --quiet -m base
  git -C "$PROJECT" config core.hooksPath .githooks
}

# expect_commit <yes|no> <label> <directory> <git commit argument...>
expect_commit() {
  local wanted="$1" label="$2" directory="$3" before after made=no
  shift 3
  before=$(git -C "$directory" rev-parse HEAD)
  run git -C "$directory" commit --quiet "$@"
  after=$(git -C "$directory" rev-parse HEAD)
  [ "$before" = "$after" ] || made=yes
  [ "$made" = "$wanted" ] || { echo "$label: commit made: $made, wanted $wanted. Output: $output"; return 1; }
}

expect_output() {
  grep -qF -- "$1" <<<"$output" || { echo "the output lacks: $1. Output: $output"; return 1; }
}

# bats test_tags=protected
@test "the hook judges what each commit would hold: a duplicate is refused with both places and the way out, an unstaged one is not" {
  printf 'echo 1\n' >"$PROJECT/clean.sh"
  git -C "$PROJECT" add clean.sh
  expect_commit yes 'clean commit' "$PROJECT" -m clean || return 1

  # Left in the working tree only, the duplicate holds up nothing.
  printf '%s\n' "$SHELL_COPY" >"$PROJECT/copy.sh"
  printf 'more\n' >>"$PROJECT/notes.md"
  git -C "$PROJECT" add notes.md
  expect_commit yes 'unstaged duplicate' "$PROJECT" -m docs || return 1

  git -C "$PROJECT" add copy.sh
  printf 'echo fixed\n' >"$PROJECT/copy.sh"
  expect_commit no 'staged duplicate, fixed only in the working tree' "$PROJECT" -m duplicate || return 1
  expect_output 'modes (copy.sh:1)' || return 1
  expect_output 'MODES (modes.ts:1)' || return 1
  expect_output '.gaia/value-sets.json' || return 1
  expect_output 'Duplicate Value Set Check.md' || return 1

  # `git commit <path>` builds an index of its own, which holds that path only.
  printf 'again\n' >>"$PROJECT/notes.md"
  expect_commit yes 'path commit beside a staged duplicate' "$PROJECT" -m path notes.md || return 1
  printf '%s\n' "$SHELL_COPY" >"$PROJECT/copy.sh"
  expect_commit no 'path commit of the duplicate' "$PROJECT" -m path copy.sh || return 1

  git -C "$PROJECT" worktree add --quiet -b linked "$PROJECT-linked"
  mkdir "$PROJECT-linked/node_modules"
  ln -s "$REPO_ROOT/.gaia/cli/node_modules/typescript" "$PROJECT-linked/node_modules/typescript"
  printf '%s\n' "$SHELL_COPY" >"$PROJECT-linked/copy.sh"
  git -C "$PROJECT-linked" add copy.sh
  expect_commit no 'linked worktree' "$PROJECT-linked" -m duplicate || return 1
  expect_output 'modes (copy.sh:1)'
}

@test "a merge that a commit concludes is refused when the two branches make a duplicate together" {
  git -C "$PROJECT" rm --quiet modes.ts
  git -C "$PROJECT" commit --quiet -m start
  git -C "$PROJECT" checkout --quiet -b other
  printf '%s\n' "$TYPESCRIPT_SOURCE" >"$PROJECT/modes.ts"
  printf 'two\n' >"$PROJECT/notes.md"
  git -C "$PROJECT" add -A
  expect_commit yes 'first side' "$PROJECT" -m other || return 1
  git -C "$PROJECT" checkout --quiet main
  printf '%s\n' "$SHELL_COPY" >"$PROJECT/copy.sh"
  printf 'three\n' >"$PROJECT/notes.md"
  git -C "$PROJECT" add -A
  expect_commit yes 'second side' "$PROJECT" -m main || return 1

  run git -C "$PROJECT" merge other
  [ "$status" -ne 0 ] || { echo "the merge did not stop on a conflict"; return 1; }
  printf 'four\n' >"$PROJECT/notes.md"
  git -C "$PROJECT" add notes.md
  expect_commit no 'merge commit' "$PROJECT" -m merge || return 1
  expect_output 'modes (copy.sh:1)'
}

@test "a check that cannot run refuses only a commit that changes a file it reads, and says what to run" {
  local tools="$BATS_TEST_TMPDIR/tools" tool
  rm "$PROJECT/node_modules/typescript"
  printf 'more\n' >>"$PROJECT/notes.md"
  git -C "$PROJECT" add notes.md
  expect_commit yes 'docs without typescript' "$PROJECT" -m docs || return 1

  printf 'echo 1\n' >"$PROJECT/clean.sh"
  git -C "$PROJECT" add clean.sh
  expect_commit no 'shell without typescript' "$PROJECT" -m shell || return 1
  expect_output "pnpm -C \"$PROJECT\" install" || return 1

  # A PATH with everything the hook calls but Node.
  mkdir -p "$tools"
  for tool in bash sh env git jq awk sed grep tr cat dirname basename mktemp rm cut sort uniq head tail wc uname; do
    ln -s "$(command -v "$tool")" "$tools/$tool"
  done
  PATH="$tools" expect_commit no 'shell without Node' "$PROJECT" -m shell || return 1
  expect_output 'node is not on PATH' || return 1
  git -C "$PROJECT" reset --quiet
  printf 'more\n' >>"$PROJECT/notes.md"
  git -C "$PROJECT" add notes.md
  PATH="$tools" expect_commit yes 'docs without Node' "$PROJECT" -m docs
}
