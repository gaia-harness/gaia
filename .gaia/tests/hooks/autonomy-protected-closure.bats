#!/usr/bin/env bats
#
# The autonomy protected set (.gaia/autonomy-protected-paths.json) holds every
# file a protected file sources or executes, transitively: a protected guard
# that runs an unprotected file could be changed through that file without the
# guard itself changing. The walk is .gaia/tests/helpers/protected-closure.sh.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/autonomy-protected-closure.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

# The fixture script's $ is literal on purpose.
# shellcheck disable=SC2016

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  WALK="$REPO_ROOT/.gaia/tests/helpers/protected-closure.sh"
}

# bats test_tags=protected,whole-tree
@test "every file a protected script sources or executes is in the protected set" {
  local entries closure
  run bash "$WALK" "$REPO_ROOT"
  [ "$status" -eq 0 ]
  grep -E '^(missing|unresolved) ' <<<"$output" && return 1
  entries=$(sed -n 's/^entries \([0-9][0-9]*\)$/\1/p' <<<"$output")
  closure=$(sed -n 's/^closure \([0-9][0-9]*\)$/\1/p' <<<"$output")
  # The walk read the set's scripts and followed references out of them.
  [ "${entries:-0}" -gt 0 ]
  [ "${closure:-0}" -ge "$entries" ]
  true
}

# bats test_tags=protected,whole-tree
@test "the determinism classifier, which the walk cannot reach through its variable, is in the protected set" {
  run bash -c '. "$1/.gaia/scripts/autonomy-lib.sh" && autonomy_protected_match .gaia/scripts/classifier/classify-determinism.mjs "$(autonomy_protected_globs "$1")"' _ "$REPO_ROOT"
  [ "$status" -eq 0 ]
}

@test "the walk reports a protected script's unprotected callee, sourced or run" {
  local tree="$BATS_TEST_TMPDIR/tree"
  mkdir -p "$tree/.claude/hooks/lib" "$tree/.gaia/scripts" "$tree/apps/web"
  cp -R "$REPO_ROOT/.claude/hooks/lib/." "$tree/.claude/hooks/lib/"
  cp "$REPO_ROOT/.gaia/scripts/autonomy-lib.sh" "$REPO_ROOT/.gaia/scripts/main-root-lib.sh" "$tree/.gaia/scripts/"
  cp "$REPO_ROOT/.gaia/autonomy-protected-paths.json" "$REPO_ROOT/.gaia/packages.json" "$tree/.gaia/"
  cp "$REPO_ROOT/apps/web/gaia.package.json" "$tree/apps/web/"
  printf '#!/usr/bin/env bash\n. "$hook_directory/../../tools/sourced.sh"\nbash "$ROOT/tools/run.sh" --flag\n' >"$tree/.claude/hooks/h.sh"
  mkdir -p "$tree/tools"
  printf 'x=1\n' >"$tree/tools/sourced.sh"
  printf 'exit 0\n' >"$tree/tools/run.sh"
  git -C "$tree" init -q
  git -C "$tree" add -A
  run bash "$WALK" "$tree"
  [ "$status" -eq 0 ]
  grep -qx 'missing tools/sourced.sh' <<<"$output"
  grep -qx 'missing tools/run.sh' <<<"$output"
}

@test "the walk reports an unprotected test-folder script a git hook runs, and only the guards a slug list names" {
  local tree="$BATS_TEST_TMPDIR/tree"
  mkdir -p "$tree/.claude/hooks/lib" "$tree/.gaia/scripts" "$tree/.gaia/tests" "$tree/.githooks" "$tree/apps/web"
  cp -R "$REPO_ROOT/.claude/hooks/lib/." "$tree/.claude/hooks/lib/"
  cp "$REPO_ROOT/.gaia/scripts/autonomy-lib.sh" "$REPO_ROOT/.gaia/scripts/main-root-lib.sh" "$tree/.gaia/scripts/"
  cp "$REPO_ROOT/.gaia/autonomy-protected-paths.json" "$REPO_ROOT/.gaia/packages.json" "$tree/.gaia/"
  cp "$REPO_ROOT/apps/web/gaia.package.json" "$tree/apps/web/"
  printf '#!/usr/bin/env sh\nRUNNER="$ROOT/.gaia/tests/runner.sh"\nexec bash "$RUNNER"\n' >"$tree/.githooks/pre-push"
  printf '#!/usr/bin/env bash\nbash "$ROOT/.gaia/scripts/$slug.sh"\nrun_guard named-guard\n' >"$tree/.gaia/tests/runner.sh"
  printf 'exit 0\n' >"$tree/.gaia/scripts/named-guard.sh"
  printf 'exit 0\n' >"$tree/.gaia/scripts/unnamed.sh"
  git -C "$tree" init -q
  git -C "$tree" add -A
  run bash "$WALK" "$tree"
  [ "$status" -eq 0 ]
  grep -qx 'missing .gaia/tests/runner.sh' <<<"$output"
  grep -qx 'missing .gaia/scripts/named-guard.sh' <<<"$output"
  grep -qx 'missing .gaia/scripts/unnamed.sh' <<<"$output" && return 1
  true
}

@test "the walk reports an unprotected script a protected settings file's command runs" {
  local tree="$BATS_TEST_TMPDIR/tree"
  mkdir -p "$tree/.claude/hooks/lib" "$tree/.gaia/scripts" "$tree/apps/web" "$tree/tools"
  cp -R "$REPO_ROOT/.claude/hooks/lib/." "$tree/.claude/hooks/lib/"
  cp "$REPO_ROOT/.gaia/scripts/autonomy-lib.sh" "$REPO_ROOT/.gaia/scripts/main-root-lib.sh" "$tree/.gaia/scripts/"
  cp "$REPO_ROOT/.gaia/autonomy-protected-paths.json" "$REPO_ROOT/.gaia/packages.json" "$tree/.gaia/"
  cp "$REPO_ROOT/apps/web/gaia.package.json" "$tree/apps/web/"
  jq -n '{hooks: {Stop: [{hooks: [{type: "command", command: "\"$(git rev-parse --show-toplevel)/tools/hook.sh\""}]}]},
    statusLine: {type: "command", command: "bash tools/line.sh --wide"}}' >"$tree/.claude/settings.json"
  printf 'exit 0\n' >"$tree/tools/hook.sh"
  printf 'exit 0\n' >"$tree/tools/line.sh"
  git -C "$tree" init -q
  git -C "$tree" add -A
  run bash "$WALK" "$tree"
  [ "$status" -eq 0 ]
  grep -qx 'missing tools/hook.sh' <<<"$output"
  grep -qx 'missing tools/line.sh' <<<"$output"
}

@test "the walk follows a callee behind a directory variable or a variable run, and reports one it cannot resolve" {
  local tree="$BATS_TEST_TMPDIR/tree"
  mkdir -p "$tree/.claude/hooks/lib" "$tree/.gaia/scripts" "$tree/apps/web" "$tree/tools"
  cp -R "$REPO_ROOT/.claude/hooks/lib/." "$tree/.claude/hooks/lib/"
  cp "$REPO_ROOT/.gaia/scripts/autonomy-lib.sh" "$REPO_ROOT/.gaia/scripts/main-root-lib.sh" "$tree/.gaia/scripts/"
  cp "$REPO_ROOT/.gaia/autonomy-protected-paths.json" "$REPO_ROOT/.gaia/packages.json" "$tree/.gaia/"
  cp "$REPO_ROOT/apps/web/gaia.package.json" "$tree/apps/web/"
  printf '#!/usr/bin/env bash\n. "$scripts/nested.sh"\nrunner="$root/tools/assigned.sh"\nbash "$runner"\nbash "$scripts/nowhere-lib.sh"\n' >"$tree/.claude/hooks/h.sh"
  printf 'x=1\n' >"$tree/tools/nested.sh"
  printf 'exit 0\n' >"$tree/tools/assigned.sh"
  git -C "$tree" init -q
  git -C "$tree" add -A
  run bash "$WALK" "$tree"
  [ "$status" -eq 0 ]
  grep -qx 'missing tools/nested.sh' <<<"$output"
  grep -qx 'missing tools/assigned.sh' <<<"$output"
  grep -qx 'unresolved .claude/hooks/h.sh "$scripts/nowhere-lib.sh"' <<<"$output"
}

@test "the walk follows a script run as a directory variable joined to a path variable" {
  local tree="$BATS_TEST_TMPDIR/tree"
  mkdir -p "$tree/.claude/hooks/lib" "$tree/.gaia/scripts" "$tree/apps/web" "$tree/tools"
  cp -R "$REPO_ROOT/.claude/hooks/lib/." "$tree/.claude/hooks/lib/"
  cp "$REPO_ROOT/.gaia/scripts/autonomy-lib.sh" "$REPO_ROOT/.gaia/scripts/main-root-lib.sh" "$tree/.gaia/scripts/"
  cp "$REPO_ROOT/.gaia/autonomy-protected-paths.json" "$REPO_ROOT/.gaia/packages.json" "$tree/.gaia/"
  cp "$REPO_ROOT/apps/web/gaia.package.json" "$tree/apps/web/"
  printf '#!/usr/bin/env bash\nCHECKER="tools/joined.sh"\nbash "$STAGING/$CHECKER" "$STAGING"\n' >"$tree/.claude/hooks/h.sh"
  printf 'exit 0\n' >"$tree/tools/joined.sh"
  git -C "$tree" init -q
  git -C "$tree" add -A
  run bash "$WALK" "$tree"
  [ "$status" -eq 0 ]
  grep -qx 'missing tools/joined.sh' <<<"$output"
}
