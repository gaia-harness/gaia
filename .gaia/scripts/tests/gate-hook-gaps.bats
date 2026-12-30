#!/usr/bin/env bats
# .gaia/scripts/gate-hook-gaps.sh: which changed paths the commit hook leaves
# unchecked. Assertion style per .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  REPO="$BATS_TEST_TMPDIR/repo"
  mkdir -p "$REPO/.gaia" "$REPO/.claude/hooks/lib" "$REPO/.githooks"
  cp "$REPO_ROOT/.claude/hooks/lib/gaia-packages.sh" "$REPO_ROOT/.claude/hooks/lib/safe-read.sh" "$REPO/.claude/hooks/lib/"
  printf '#!/bin/sh\n' >"$REPO/.githooks/pre-commit"
  chmod +x "$REPO/.githooks/pre-commit"
  git -C "$REPO" init -q
  printf '[{"name":"web","path":"apps/web"},{"name":"bare","path":"apps/bare"},{"name":"unstaged","path":"apps/unstaged"},{"name":"kit","path":"packages/kit"}]\n' >"$REPO/.gaia/packages.json"
  add_member apps/web '{"typecheck":"tsc","test:lint-staged":"vitest"}'
  add_member apps/bare '{"typecheck":"tsc"}'
  add_member apps/unstaged '{"typecheck":"tsc","test:lint-staged":"vitest"}'
  printf '{"scripts":{"typecheck":"tsc","test:lint-staged":"vitest"}}\n' >"$REPO/apps/unstaged/package.json"
  add_member packages/kit '{"typecheck":"tsc","test:lint-staged":"vitest"}'
}

add_member() {
  mkdir -p "$REPO/$1"
  printf '{"schemaVersion":1,"name":"%s","globs":{"unitTests":[],"strictCandidates":[],"emergentTests":[],"preCommitSource":["app/**"],"doctorConfigs":[],"dependencyManifests":["package.json"]},"wiki":{"sourcePaths":[],"inventoryPaths":[],"flowPaths":[]}}\n' "${1##*/}" >"$REPO/$1/gaia.package.json"
  printf '{"scripts":%s,"lint-staged":{}}\n' "$2" >"$REPO/$1/package.json"
}

arm_hook() {
  git -C "$REPO" config core.hooksPath .githooks
}

gaps() {
  run bash -c 'cd "$1" && shift && printf "%s\n" "$@" | bash "$0"' "$REPO_ROOT/.gaia/scripts/gate-hook-gaps.sh" "$REPO" "$@"
}

@test "each path the hook leaves unchecked is printed, and app source it checks is not" {
  local row path expected
  arm_hook
  for row in \
    "apps/web/app/a.ts|" \
    "apps/web/app/a.tsx|" \
    "apps/web/app/a.css|" \
    "apps/web/app/styles/tailwind.css|gap" \
    "apps/web/app/a.js|gap" \
    "apps/web/vite.config.ts|gap" \
    "apps/web/package.json|gap" \
    "apps/bare/app/a.ts|gap" \
    "apps/unstaged/app/a.ts|gap" \
    "packages/kit/app/a.ts|gap" \
    "scripts/a.ts|gap"; do
    path=${row%%|*}
    expected=${row#*|}
    [ -z "$expected" ] || expected="$path"
    gaps "$path"
    [ "$status" -eq 0 ] || { echo "$path: exit $status: $output"; return 1; }
    [ "$output" = "$expected" ] || { echo "$path: got '$output'"; return 1; }
  done
}

@test "every path is a gap in a clone whose git does not run the hook" {
  gaps apps/web/app/a.ts
  [ "$status" -eq 0 ]
  [[ "$output" == *$'\n'apps/web/app/a.ts ]]
  arm_hook
  chmod -x "$REPO/.githooks/pre-commit"
  gaps apps/web/app/a.ts
  [ "$status" -eq 0 ]
  [[ "$output" == *$'\n'apps/web/app/a.ts ]]
}

@test "no path, or a registry that cannot be read, is an error and never an answer" {
  arm_hook
  gaps ''
  [ "$status" -eq 1 ]
  printf 'not json\n' >"$REPO/.gaia/packages.json"
  gaps apps/web/app/a.ts
  [ "$status" -eq 1 ]
}
