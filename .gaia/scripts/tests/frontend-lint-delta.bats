#!/usr/bin/env bats
# Tests for the delta selector (.gaia/scripts/frontend-lint-delta.sh) and its
# call in tests.yml.
#
# Each case builds a scratch git repository, commits a base, changes files on
# top, and reads the script's --plan output, its refusal or the arguments it
# hands a stub pnpm, so no case runs ESLint.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   bash .gaia/scripts/bats5.sh .gaia/scripts/tests/frontend-lint-delta.bats
#
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  SCRIPT="$REPO_ROOT/.gaia/scripts/frontend-lint-delta.sh"
  WORKFLOW="$REPO_ROOT/.github/workflows/tests.yml"
  FIXTURE="$BATS_TEST_TMPDIR/fixture"
  mkdir -p "$FIXTURE/apps/web/app" "$FIXTURE/wiki"
  git -C "$FIXTURE" init -q
  git -C "$FIXTURE" config user.email bats@example.com
  git -C "$FIXTURE" config user.name bats
  git -C "$FIXTURE" config commit.gpgsign false
  printf 'export const kept = 1;\n' > "$FIXTURE/apps/web/app/kept.ts"
  printf 'export const moved = 1;\n' > "$FIXTURE/apps/web/app/old-name.ts"
  printf 'export const gone = 1;\n' > "$FIXTURE/apps/web/app/gone.ts"
  printf '{}\n' > "$FIXTURE/package.json"
  git -C "$FIXTURE" add -A
  git -C "$FIXTURE" commit -q -m base
  BASE="$(git -C "$FIXTURE" rev-parse HEAD)"
}

# commit_change: commit whatever the case changed in the fixture.
commit_change() {
  git -C "$FIXTURE" add -A
  git -C "$FIXTURE" commit -q -m change
}

# reset_fixture: back to the base commit with no leftover files, so one fixture
# serves every case of a table.
reset_fixture() {
  git -C "$FIXTURE" reset -q --hard "$BASE"
  git -C "$FIXTURE" clean -fdq
  mkdir -p "$FIXTURE/apps/web/app" "$FIXTURE/wiki"
}

# copy_script_into_fixture: a working-tree run reads only the checkout holding
# the script, so a copy goes inside the fixture with the library it sources,
# ignored so neither is a changed path. Points SCRIPT at the copy.
copy_script_into_fixture() {
  mkdir -p "$FIXTURE/.gaia/scripts" "$FIXTURE/.claude/hooks/lib"
  cp "$SCRIPT" "$FIXTURE/.gaia/scripts/"
  cp "$REPO_ROOT/.claude/hooks/lib/audit-base-provenance.sh" "$FIXTURE/.claude/hooks/lib/"
  printf '.gaia/\n.claude/\n' >> "$FIXTURE/.git/info/exclude"
  SCRIPT="$FIXTURE/.gaia/scripts/frontend-lint-delta.sh"
}

@test "plan selection by path: frontend source, each extension, deletes and moves, non-ASCII, nothing lintable" {
  echo "case: a changed lintable frontend file is linted and a non-lintable file is not"
  printf 'export const kept = 2;\n' > "$FIXTURE/apps/web/app/kept.ts"
  printf 'body {}\n' > "$FIXTURE/apps/web/app/style.css"
  printf 'note\n' > "$FIXTURE/wiki/page.md"
  commit_change
  run "$SCRIPT" --root "$FIXTURE" --base "$BASE" --plan
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf 'delta\napp/kept.ts')" ]

  echo "case: each lintable extension is selected"
  reset_fixture
  for extension in js jsx ts tsx mjs cjs; do
    printf 'export const value = 1;\n' > "$FIXTURE/apps/web/app/file.$extension"
  done
  commit_change
  run "$SCRIPT" --root "$FIXTURE" --base "$BASE" --plan
  [ "$status" -eq 0 ]
  [ "${lines[0]}" = delta ]
  [ "${#lines[@]}" -eq 7 ]

  echo "case: a deleted file is dropped and a moved file lists only its new path"
  reset_fixture
  git -C "$FIXTURE" rm -q apps/web/app/gone.ts
  git -C "$FIXTURE" mv apps/web/app/old-name.ts apps/web/app/new-name.ts
  commit_change
  run "$SCRIPT" --root "$FIXTURE" --base "$BASE" --plan
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf 'delta\napp/new-name.ts')" ]

  echo "case: a path with a non-ASCII name is selected, not C-quoted out"
  reset_fixture
  printf 'export const value = 1;\n' > "$FIXTURE/apps/web/app/café.ts"
  commit_change
  run "$SCRIPT" --root "$FIXTURE" --base "$BASE" --plan
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf 'delta\napp/café.ts')" ]

  echo "case: a change with nothing lintable selects no lint"
  reset_fixture
  printf 'note\n' > "$FIXTURE/wiki/page.md"
  commit_change
  run "$SCRIPT" --root "$FIXTURE" --base "$BASE" --plan
  [ "$status" -eq 0 ]
  [ "$output" = none ]
}

@test "each lint input change selects the full lint" {
  for input in apps/web/eslint.config.mjs apps/web/prettier.config.js apps/web/tsconfig.json \
    eslint.config.mjs prettier.config.mjs tsconfig.base.json \
    apps/web/tsconfig.node.json apps/web/package.json package.json pnpm-lock.yaml pnpm-workspace.yaml \
    apps/web/node-test-globs.mjs .gaia/scripts/eslint-keyed-cache.mjs \
    apps/web/app/styles/tailwind.css apps/web/app/styles/theme.css apps/web/app/styles/café.css .editorconfig apps/web/.prettierignore apps/web/.gitignore; do
    git -C "$FIXTURE" reset -q --hard "$BASE"
    mkdir -p "$FIXTURE/$(dirname "$input")"
    printf 'changed %s\n' "$input" >> "$FIXTURE/$input"
    commit_change
    run "$SCRIPT" --root "$FIXTURE" --base "$BASE" --plan
    [ "$status" -eq 0 ] || { echo "status $status for $input" >&2; return 1; }
    [ "$output" = full ] || { echo "expected full for $input, got: $output" >&2; return 1; }
  done
}

@test "deleting a lint input selects the full lint" {
  printf 'root = true\n' > "$FIXTURE/.editorconfig"
  commit_change
  base="$(git -C "$FIXTURE" rev-parse HEAD)"
  rm "$FIXTURE/.editorconfig"
  commit_change
  run "$SCRIPT" --root "$FIXTURE" --base "$base" --plan
  [ "$status" -eq 0 ]
  [ "$output" = full ]
}

# The diff lists paths sorted, so package.json matches early and the wiki
# paths after it run well past a pipe buffer: a reader that exits on the match
# while the writer is still writing is the SIGPIPE shape, and a missed full
# lint here reads as `none`, since no wiki path is lintable.
@test "a lint input listed before a long tail of other paths still selects the full lint" {
  for index in $(seq 1 3000); do
    printf 'note\n' > "$FIXTURE/wiki/a-long-page-name-to-fill-the-pipe-buffer-$index.md"
  done
  printf '{"changed": true}\n' > "$FIXTURE/package.json"
  commit_change
  run "$SCRIPT" --root "$FIXTURE" --base "$BASE" --plan
  [ "$status" -eq 0 ]
  [ "$output" = full ]
}

@test "working tree: committed, uncommitted and untracked changes, members, no deleted file, full on a lint input" {
  mkdir -p "$FIXTURE/packages/lib/src"
  printf '{}\n' > "$FIXTURE/packages/lib/package.json"
  git -C "$FIXTURE" add -A
  git -C "$FIXTURE" commit -q -m member
  base="$(git -C "$FIXTURE" rev-parse HEAD)"
  printf 'export const value = 1;\n' > "$FIXTURE/apps/web/app/committed.ts"
  commit_change
  printf 'export const kept = 2;\n' > "$FIXTURE/apps/web/app/kept.ts"
  printf 'export const value = 1;\n' > "$FIXTURE/apps/web/app/untracked.ts"
  rm "$FIXTURE/apps/web/app/gone.ts"
  printf 'export const value = 1;\n' > "$FIXTURE/packages/lib/src/value.ts"

  copy_script_into_fixture

  run "$SCRIPT" --root "$FIXTURE" --working-tree --base "$base" --plan
  [ "$status" -eq 0 ]
  expected="$(printf 'delta\napp/committed.ts\napp/kept.ts\napp/untracked.ts\nmember packages/lib')"
  [ "$output" = "$expected" ] || { echo "got: $output" >&2; return 1; }

  echo "case: a skipped member is left out, and an unchanged file is never listed"
  run "$SCRIPT" --root "$FIXTURE" --working-tree --base "$base" --skip-member packages/lib --plan
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf 'delta\napp/committed.ts\napp/kept.ts\napp/untracked.ts')" ]

  echo "case: an untracked lint input"
  printf 'root = true\n' > "$FIXTURE/.editorconfig"
  run "$SCRIPT" --root "$FIXTURE" --working-tree --base "$base" --plan
  [ "$status" -eq 0 ]
  [ "$output" = full ]
}

@test "working tree without --base: the delta since the default branch, and full when no base resolves" {
  git -C "$FIXTURE" branch -M main
  git -C "$FIXTURE" checkout -q -b feature
  printf 'export const value = 1;\n' > "$FIXTURE/apps/web/app/committed.ts"
  commit_change
  printf 'export const kept = 2;\n' > "$FIXTURE/apps/web/app/kept.ts"
  copy_script_into_fixture

  run "$SCRIPT" --root "$FIXTURE" --working-tree --plan
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf 'delta\napp/committed.ts\napp/kept.ts')" ] || { echo "got: $output" >&2; return 1; }

  echo "case: no default branch to compare with"
  git -C "$FIXTURE" branch -q -D main
  run "$SCRIPT" --root "$FIXTURE" --working-tree --plan
  [ "$status" -eq 0 ]
  [ "$output" = full ] || { echo "got: $output" >&2; return 1; }
}

@test "a lint without --working-tree runs plain eslint and writes no fix" {
  printf 'export const kept = 2;\n' > "$FIXTURE/apps/web/app/kept.ts"
  commit_change
  copy_script_into_fixture
  stubs="$BATS_TEST_TMPDIR/stubs"
  pnpm_arguments="$BATS_TEST_TMPDIR/pnpm-arguments"
  mkdir -p "$stubs"
  printf '#!/bin/sh\nprintf "%%s\\n" "$*" >> "%s"\n' "$pnpm_arguments" > "$stubs/pnpm"
  chmod +x "$stubs/pnpm"

  run env PATH="$stubs:$PATH" "$SCRIPT" --root "$FIXTURE" --base "$BASE"
  [ "$status" -eq 0 ]
  [ "$(cat "$pnpm_arguments")" = "-C $FIXTURE/apps/web exec eslint --fix-dry-run --max-warnings=0 --no-warn-ignored -- app/kept.ts" ] || { cat "$pnpm_arguments" >&2; return 1; }
}

@test "working tree lint: the pnpm calls for changed files, a changed member and a lint input change" {
  mkdir -p "$FIXTURE/packages/lib"
  printf '{}\n' > "$FIXTURE/packages/lib/package.json"
  git -C "$FIXTURE" add -A
  git -C "$FIXTURE" commit -q -m member
  BASE="$(git -C "$FIXTURE" rev-parse HEAD)"
  printf 'export const kept = 2;\n' > "$FIXTURE/apps/web/app/kept.ts"
  copy_script_into_fixture
  stubs="$BATS_TEST_TMPDIR/stubs"
  pnpm_arguments="$BATS_TEST_TMPDIR/pnpm-arguments"
  mkdir -p "$stubs"
  printf '#!/bin/sh\nprintf "%%s\\n" "$*" >> "%s"\n' "$pnpm_arguments" > "$stubs/pnpm"
  chmod +x "$stubs/pnpm"

  keyed_eslint='node ../../.gaia/scripts/eslint-keyed-cache.mjs ./node_modules/.cache/eslint'

  run env PATH="$stubs:$PATH" "$SCRIPT" --root "$FIXTURE" --working-tree --base "$BASE"
  [ "$status" -eq 0 ]
  [ "$(cat "$pnpm_arguments")" = "-C $FIXTURE/apps/web exec $keyed_eslint --fix --max-warnings=0 --no-warn-ignored -- app/kept.ts" ] || { cat "$pnpm_arguments" >&2; return 1; }

  echo "case: a changed member runs its lint script, and its failure fails the run"
  printf 'export const value = 1;\n' > "$FIXTURE/packages/lib/value.ts"
  printf '#!/bin/sh\nprintf "%%s\\n" "$*" >> "%s"\ncase "$*" in *"run lint"*) exit 1 ;; esac\n' "$pnpm_arguments" > "$stubs/pnpm"
  rm "$pnpm_arguments"
  run env PATH="$stubs:$PATH" "$SCRIPT" --root "$FIXTURE" --working-tree --base "$BASE"
  [ "$status" -eq 1 ]
  expected="$(printf '%s\n' "-C $FIXTURE --filter ./packages/lib --if-present --no-bail run lint" \
    "-C $FIXTURE/apps/web exec $keyed_eslint --fix --max-warnings=0 --no-warn-ignored -- app/kept.ts")"
  [ "$(cat "$pnpm_arguments")" = "$expected" ] || { cat "$pnpm_arguments" >&2; return 1; }

  echo "case: a lint input change runs the whole lint"
  printf 'root = true\n' > "$FIXTURE/.editorconfig"
  rm "$pnpm_arguments"
  run env PATH="$stubs:$PATH" "$SCRIPT" --root "$FIXTURE" --working-tree --base "$BASE"
  [ "$status" -eq 0 ]
  [ "$(cat "$pnpm_arguments")" = "-C $FIXTURE lint" ] || { cat "$pnpm_arguments" >&2; return 1; }

  echo "case: a lint input change with a skipped member lints every other member"
  rm "$pnpm_arguments"
  run env PATH="$stubs:$PATH" "$SCRIPT" --root "$FIXTURE" --working-tree --base "$BASE" --skip-member packages/lib
  [ "$status" -eq 1 ]
  [ "$(cat "$pnpm_arguments")" = "-C $FIXTURE -r --filter !./packages/lib --if-present --no-bail run lint" ] || { cat "$pnpm_arguments" >&2; return 1; }
}

# bats test_tags=protected
@test "refusals: an unreadable base exits 2, and a missing --base or --root is a usage error" {
  echo "case: an unreadable base fails rather than reading as no change"
  printf 'export const kept = 2;\n' > "$FIXTURE/apps/web/app/kept.ts"
  commit_change
  run "$SCRIPT" --root "$FIXTURE" --base refs/heads/no-such-branch --plan
  [ "$status" -eq 2 ]
  grep -qF -- "could not read the diff" <<<"$output"

  echo "case: a lint of a checkout that does not hold the script is refused"
  run "$SCRIPT" --root "$FIXTURE" --working-tree --base "$BASE"
  [ "$status" -eq 2 ]
  grep -qF -- "must be the checkout holding this script" <<<"$output"

  echo "case: a working-tree plan of a checkout that does not hold the script is refused"
  run "$SCRIPT" --root "$FIXTURE" --working-tree --base "$BASE" --plan
  [ "$status" -eq 2 ]
  grep -qF -- "must be the checkout holding this script" <<<"$output"

  echo "case: every --working-tree run of a checkout that does not hold the script is refused"
  stubs="$BATS_TEST_TMPDIR/stubs"
  pnpm_ran="$BATS_TEST_TMPDIR/pnpm-ran"
  mkdir -p "$stubs"
  printf '#!/bin/sh\n: > "%s"\n' "$pnpm_ran" > "$stubs/pnpm"
  chmod +x "$stubs/pnpm"
  for options in \
    "--base $BASE" \
    "--base $BASE --plan" \
    "" \
    "--plan" \
    "--base $BASE --skip-member packages/lib" \
    "--base $BASE --skip-member packages/lib --plan"; do
    read -r -a arguments <<<"$options"
    run env PATH="$stubs:$PATH" "$SCRIPT" --root "$FIXTURE" --working-tree ${arguments[@]+"${arguments[@]}"}
    [ "$status" -eq 2 ] || { echo "status $status for: $options" >&2; return 1; }
    grep -qF -- "must be the checkout holding this script" <<<"$output" || { echo "got for: $options: $output" >&2; return 1; }
    grep -qF -- "app/kept.ts" <<<"$output" && { echo "listed a path for: $options" >&2; return 1; }
    [ ! -e "$pnpm_ran" ] || { echo "pnpm ran for: $options" >&2; return 1; }
  done

  echo "case: a real lint without --working-tree of another checkout is refused"
  run env PATH="$stubs:$PATH" "$SCRIPT" --root "$FIXTURE" --base "$BASE"
  [ "$status" -eq 2 ]
  grep -qF -- "must be the checkout holding this script" <<<"$output"
  [ ! -e "$pnpm_ran" ]

  echo "case: a base that starts with a dash is no option of git's, so it writes no file"
  written="$BATS_TEST_TMPDIR/written"
  run "$SCRIPT" --root "$FIXTURE" --base "--output=$written" --plan
  [ "$status" -eq 2 ]
  grep -qF -- "could not read the diff" <<<"$output"
  [ ! -e "$written...HEAD" ]

  echo "case: --skip-member without --working-tree is a usage error"
  run "$SCRIPT" --root "$FIXTURE" --base "$BASE" --skip-member packages/lib --plan
  [ "$status" -eq 2 ]
  grep -qF -- "--skip-member needs --working-tree" <<<"$output"

  echo "case: a missing --base is a usage error"
  run "$SCRIPT" --root "$FIXTURE" --plan
  [ "$status" -eq 2 ]

  echo "case: a missing --root is a usage error"
  run "$SCRIPT" --base "$BASE" --plan
  [ "$status" -eq 2 ]
}

@test "a change to the script or the cache wrapper alone runs the job, so the Lint step exercises it" {
  pattern="$(sed -n "s/^ *pattern='\(.*\)'$/\1/p" "$WORKFLOW")"
  [ -n "$pattern" ]
  grep -qE -- "$pattern" <<<".gaia/scripts/frontend-lint-delta.sh"
  grep -qE -- "$pattern" <<<".gaia/scripts/eslint-keyed-cache.mjs"
  grep -qE -- "$pattern" <<<".editorconfig"
}

@test "the workflow's Lint step calls the script with the resolved base" {
  grep -qF -- 'run: bash .gaia/scripts/frontend-lint-delta.sh --root . --base "$CHECK_BASE"' "$WORKFLOW"
  grep -qF -- 'CHECK_BASE: ${{ steps.base.outputs.base }}' "$WORKFLOW"
}
