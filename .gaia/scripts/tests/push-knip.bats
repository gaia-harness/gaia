#!/usr/bin/env bats
#
# Tests for .gaia/scripts/push-knip.sh over a scratch repository with a bare
# origin. A stub pnpm on PATH logs the directory each knip ran in and fails
# when the fixture's control file for that directory is non-empty, printing it
# as knip's output.
#
# Run: .gaia/scripts/bats5.sh .gaia/scripts/tests/push-knip.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd -P)"
  SCRIPT="$REPO_ROOT/.gaia/scripts/push-knip.sh"
  WORK="$BATS_TEST_TMPDIR/work"
  KNIP_LOG="$BATS_TEST_TMPDIR/knip.log"
  export KNIP_LOG
  : >"$KNIP_LOG"

  mkdir -p "$BATS_TEST_TMPDIR/bin"
  cat >"$BATS_TEST_TMPDIR/bin/pnpm" <<'EOF'
#!/usr/bin/env bash
[ "$1" = -C ] && [ "$3" = knip ] || exit 64
printf '%s\n' "$2" >>"$KNIP_LOG"
if [ -s "$2/knip-findings" ]; then
  cat "$2/knip-findings"
  exit 1
fi
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/pnpm"
  PATH="$BATS_TEST_TMPDIR/bin:$PATH"

  git init --quiet --initial-branch=main "$WORK"
  git -C "$WORK" config user.email test@example.com
  git -C "$WORK" config user.name Test
  git -C "$WORK" config commit.gpgsign false
  local directory
  for directory in apps/web .gaia/cli; do
    mkdir -p "$WORK/$directory/node_modules/.bin"
    printf '#!/bin/sh\n' >"$WORK/$directory/node_modules/.bin/knip"
    chmod +x "$WORK/$directory/node_modules/.bin/knip"
    printf 'node_modules/\nknip-findings\n' >"$WORK/$directory/.gitignore"
    printf 'export const used = 1;\n' >"$WORK/$directory/index.ts"
  done
  printf 'readme\n' >"$WORK/README.md"
  git -C "$WORK" add -A
  git -C "$WORK" commit --quiet -m main
  git init --quiet --bare --initial-branch=main "$BATS_TEST_TMPDIR/origin.git"
  git -C "$WORK" remote add origin "$BATS_TEST_TMPDIR/origin.git"
  git -C "$WORK" push --quiet origin main
  git -C "$WORK" fetch --quiet origin
  git -C "$WORK" checkout --quiet -b feature
}

# change <path>: append a line to <path> and commit it.
change() {
  mkdir -p "$(dirname "$WORK/$1")"
  printf 'export const added = 2;\n' >>"$WORK/$1"
  git -C "$WORK" add -A
  git -C "$WORK" commit --quiet -m "change $1"
}

push_head() {
  run bash "$SCRIPT" "$WORK" "$(git -C "$WORK" rev-parse HEAD)"
}

# bats test_tags=protected
@test "a branch that changes apps/web runs knip there, and a knip finding fails with knip's own output" {
  change apps/web/index.ts
  push_head
  [ "$status" -eq 0 ]
  [ "$(cat "$KNIP_LOG")" = "$WORK/apps/web" ]
  grep -qF -- "PASS  knip apps/web" <<<"$output"

  : >"$KNIP_LOG"
  printf 'Unused exports (1)\nadded  apps/web/index.ts\n' >"$WORK/apps/web/knip-findings"
  push_head
  [ "$status" -eq 1 ]
  grep -qF -- "Unused exports (1)" <<<"$output"
  grep -qF -- "FAIL  knip apps/web: fix the findings above, commit, and push again; a finding this branch did not cause means a stale install or base (run pnpm install, then merge the default branch)" <<<"$output"
}

@test "a branch that changes .gaia/cli runs knip there and not in apps/web" {
  change .gaia/cli/index.ts
  push_head
  [ "$status" -eq 0 ]
  [ "$(cat "$KNIP_LOG")" = "$WORK/.gaia/cli" ]
}

@test "a branch that changes neither package runs no knip, even after a docs-only commit" {
  change README.md
  push_head
  [ "$status" -eq 0 ]
  [ ! -s "$KNIP_LOG" ]
  [ -z "$output" ]
}

@test "a docs commit on a branch that already changed apps/web still runs knip there" {
  change apps/web/index.ts
  change README.md
  push_head
  [ "$status" -eq 0 ]
  [ "$(cat "$KNIP_LOG")" = "$WORK/apps/web" ]
}

@test "a pushed commit that is not HEAD, or a modified tracked file, skips knip and names CI" {
  change apps/web/index.ts
  local older_sha
  older_sha="$(git -C "$WORK" rev-parse HEAD)"
  change apps/web/other.ts
  run bash "$SCRIPT" "$WORK" "$older_sha"
  [ "$status" -eq 0 ]
  [ ! -s "$KNIP_LOG" ]
  grep -qF -- "SKIP  knip apps/web @${older_sha:0:9}: knip reads the working tree, and that commit is not a clean HEAD; CI runs knip" <<<"$output"

  printf 'more\n' >>"$WORK/apps/web/index.ts"
  push_head
  [ "$status" -eq 0 ]
  [ ! -s "$KNIP_LOG" ]
  grep -qF -- "SKIP  knip apps/web @" <<<"$output"
}

@test "a package whose knip is not installed is skipped with the install step" {
  change apps/web/index.ts
  rm "$WORK/apps/web/node_modules/.bin/knip"
  push_head
  [ "$status" -eq 0 ]
  [ ! -s "$KNIP_LOG" ]
  grep -qF -- "SKIP  knip apps/web: knip is not installed (run pnpm install); CI runs knip" <<<"$output"
}

@test "an untracked file under a package skips its knip and names CI" {
  change apps/web/index.ts
  printf 'export const scratch = 1;\n' >"$WORK/apps/web/scratch.ts"
  push_head
  [ "$status" -eq 0 ]
  [ ! -s "$KNIP_LOG" ]
  grep -qF -- "SKIP  knip apps/web: an untracked file under it is not in the push, and knip would read it; CI runs knip" <<<"$output"
}

@test "with no pnpm on PATH knip is skipped naming pnpm, not the install step" {
  change apps/web/index.ts
  rm "$BATS_TEST_TMPDIR/bin/pnpm"
  local bin_without_pnpm="$BATS_TEST_TMPDIR/bare-bin" tool
  mkdir -p "$bin_without_pnpm"
  for tool in git bash dirname tr cat env; do ln -s "$(command -v "$tool")" "$bin_without_pnpm/$tool"; done
  PATH="$bin_without_pnpm" run bash "$SCRIPT" "$WORK" "$(git -C "$WORK" rev-parse HEAD)"
  [ "$status" -eq 0 ]
  # Only apps/web changed, so a .gaia/cli line means the merge base was not computed.
  grep -qF -- 'SKIP  knip .gaia/cli' <<<"$output" && return 1
  grep -qF -- "SKIP  knip apps/web: pnpm is not on PATH; CI runs knip" <<<"$output"
}

@test "a malformed sha or a missing argument is a usage error" {
  run bash "$SCRIPT" "$WORK" not-a-sha
  [ "$status" -eq 2 ]
  run bash "$SCRIPT" "$WORK"
  [ "$status" -eq 2 ]
}
