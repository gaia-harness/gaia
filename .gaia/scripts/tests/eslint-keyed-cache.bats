#!/usr/bin/env bats
# Tests for the lint scripts' cache wrapper (.gaia/scripts/eslint-keyed-cache.mjs).
#
# The wrapper's cases run a copy of it inside a scratch workspace, with a stub
# `eslint` on PATH that records the cache location it is given, so no case
# lints anything.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   bash .gaia/scripts/bats5.sh .gaia/scripts/tests/eslint-keyed-cache.bats

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  FIXTURE="$BATS_TEST_TMPDIR/fixture"
  PACKAGE="$FIXTURE/apps/web"
  CACHE="$PACKAGE/node_modules/.cache/eslint"
  mkdir -p "$FIXTURE/.gaia/scripts" "$PACKAGE/app" "$FIXTURE/packages/shared" \
    "$PACKAGE/node_modules/.cache" "$BATS_TEST_TMPDIR/bin"
  cp "$REPO_ROOT/.gaia/scripts/eslint-keyed-cache.mjs" "$FIXTURE/.gaia/scripts/"
  WRAPPER="$FIXTURE/.gaia/scripts/eslint-keyed-cache.mjs"
  printf 'export const provided = 1;\n' > "$PACKAGE/app/provider.ts"
  printf 'export const shared = 1;\n' > "$FIXTURE/packages/shared/index.ts"
  printf '{}\n' > "$PACKAGE/tsconfig.json"
  printf 'lockfileVersion: 9\n' > "$FIXTURE/pnpm-lock.yaml"
  cat > "$BATS_TEST_TMPDIR/bin/eslint" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" > "$ESLINT_ARGUMENTS"
while [ "$#" -gt 0 ]; do
  [ "$1" = --cache-location ] && { mkdir -p "$(dirname "$2")"; : >> "$2"; }
  shift
done
[ -z "${ESLINT_EDITS:-}" ] || printf '// edited mid-run\n' >> "$ESLINT_EDITS"
if [ -n "${ESLINT_REVERTS:-}" ]; then
  # The pause puts the writes in a later tick of the file system's clock.
  sleep 0.1
  original="$(cat "$ESLINT_REVERTS")"
  printf '// seen mid-run\n' >> "$ESLINT_REVERTS"
  printf '%s\n' "$original" > "$ESLINT_REVERTS"
fi
[ -z "${ESLINT_HANGS:-}" ] || { printf '%s\n' "$$" > "$ESLINT_HANGS"; exec sleep 30; }
exit "${ESLINT_STATUS:-0}"
STUB
  chmod +x "$BATS_TEST_TMPDIR/bin/eslint"
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH"
  export ESLINT_ARGUMENTS="$BATS_TEST_TMPDIR/arguments"
}

# run_wrapper: lint the fixture package and leave the cache file's name in KEY.
run_wrapper() {
  cd "$PACKAGE" || return 1
  run node "$WRAPPER" ./node_modules/.cache/eslint --max-warnings=0 src
  KEY="$(ls "$CACHE")"
}

@test "the cache is reused while nothing changes and dropped when any input changes" {
  run_wrapper
  [ "$status" -eq 0 ]
  first="$KEY"
  grep -qF -- "--cache --cache-location " "$ESLINT_ARGUMENTS"
  grep -qF -- "node_modules/.cache/eslint/$first --max-warnings=0 src" "$ESLINT_ARGUMENTS"

  echo "case: build output and installed packages are not inputs"
  printf 'kept\n' > "$CACHE/$first"
  mkdir -p "$PACKAGE/build" "$PACKAGE/.playwright/output" "$PACKAGE/node_modules/dependency"
  printf '{}\n' > "$PACKAGE/.playwright/output/results.json"
  printf 'export const built = 1;\n' > "$PACKAGE/build/server.js"
  printf 'export const installed = 1;\n' > "$PACKAGE/node_modules/dependency/index.js"
  run_wrapper
  [ "$KEY" = "$first" ]
  grep -qxF kept "$CACHE/$first"

  previous="$first"
  for input in app/provider.ts app/added.ts app/coverage/types.ts app/styles/theme.css \
    app/logo.svg tsconfig.json eslint.config.mjs .react-router/types/routes.d.ts \
    ../../packages/shared/dist/index.d.ts ../../tsconfig.base.json ../../pnpm-lock.yaml \
    ../../node_modules/.pnpm/lock.yaml ../../.editorconfig .prettierignore; do
    mkdir -p "$PACKAGE/$(dirname "$input")"
    printf '// changed\n' >> "$PACKAGE/$input"
    run_wrapper
    # One file in the directory: the earlier key's cache is gone.
    [ "$(wc -l <<<"$KEY")" -eq 1 ] || { echo "stale cache kept after $input" >&2; return 1; }
    [ "$KEY" != "$previous" ] || { echo "same key after $input" >&2; return 1; }
    previous="$KEY"
  done
}

@test "an unlisted file type is keyed by its path alone, and a transient or output file not at all" {
  printf '.provider {}\n' > "$PACKAGE/app/theme.scss"
  run_wrapper
  first="$KEY"

  echo "case: transient files and an output folder keep the cache"
  mkdir -p "$PACKAGE/.playwright-cli"
  : > "$PACKAGE/app/.provider.ts.swp"
  : > "$PACKAGE/app/provider.ts~"
  : > "$PACKAGE/dev.log"
  : > "$PACKAGE/.DS_Store"
  : > "$PACKAGE/app/#provider.ts#"
  : > "$PACKAGE/app/provider.ts.bak"
  : > "$PACKAGE/app/provider.ts.orig"
  : > "$PACKAGE/.playwright-cli/page.yml"
  run_wrapper
  [ "$KEY" = "$first" ]

  echo "case: an edit keeps the cache"
  printf '.changed {}\n' >> "$PACKAGE/app/theme.scss"
  run_wrapper
  [ "$KEY" = "$first" ]

  previous="$first"
  mv "$PACKAGE/app/theme.scss" "$PACKAGE/app/renamed.scss"
  run_wrapper
  [ "$KEY" != "$previous" ] || { echo "same key after a rename" >&2; return 1; }
  previous="$KEY"
  rm "$PACKAGE/app/renamed.scss"
  run_wrapper
  [ "$KEY" != "$previous" ] || { echo "same key after a delete" >&2; return 1; }
}

@test "a run whose inputs change while eslint reads them keeps no cache" {
  export ESLINT_EDITS="$PACKAGE/app/provider.ts"
  run_wrapper
  [ "$status" -eq 0 ]
  grep -qF -- "--cache-location " "$ESLINT_ARGUMENTS"
  [ -z "$KEY" ]
}

@test "a run that fails keeps no cache" {
  export ESLINT_STATUS=1
  run_wrapper
  [ "$status" -eq 1 ]
  grep -qF -- "--cache-location " "$ESLINT_ARGUMENTS"
  [ -z "$KEY" ]
}

@test "a run whose input changes and changes back while eslint runs keeps no cache" {
  export ESLINT_REVERTS="$PACKAGE/app/provider.ts"
  run_wrapper
  [ "$status" -eq 0 ]
  [ "$(cat "$PACKAGE/app/provider.ts")" = 'export const provided = 1;' ]
  grep -qF -- "--cache-location " "$ESLINT_ARGUMENTS"
  [ -z "$KEY" ]
}

@test "a marker for this key under another live process id lints without the cache" {
  run_wrapper
  printf 'unchecked\n' > "$CACHE/$KEY"
  # The bats process stands for the unrelated process that took the id.
  : > "$CACHE/$KEY.$$.running"
  cd "$PACKAGE"
  run node "$WRAPPER" ./node_modules/.cache/eslint src
  [ "$status" -eq 0 ]
  grep -qF -- "linting without a cache" <<<"$output"
  [ "$(cat "$ESLINT_ARGUMENTS")" = src ]
}

@test "killing the wrapper ends eslint, and the next run drops the cache it left unchecked" {
  run_wrapper
  first="$KEY"
  printf 'unchecked\n' > "$CACHE/$first"

  cd "$PACKAGE"
  ESLINT_HANGS="$BATS_TEST_TMPDIR/eslint-id" node "$WRAPPER" ./node_modules/.cache/eslint src >/dev/null 2>&1 3>&- &
  wrapper_id=$!
  for _ in $(seq 1 100); do
    [ -s "$BATS_TEST_TMPDIR/eslint-id" ] && break
    sleep 0.1
  done
  eslint_id="$(cat "$BATS_TEST_TMPDIR/eslint-id")"
  kill -9 "$wrapper_id"
  for _ in $(seq 1 100); do
    kill -0 "$eslint_id" 2>/dev/null || break
    sleep 0.1
  done
  kill -0 "$eslint_id" 2>/dev/null && return 1

  run_wrapper
  [ "$KEY" = "$first" ]
  grep -qxF unchecked "$CACHE/$first" && return 1
  true
}

@test "a marker carrying this run's own process id is a killed run's, and its cache is dropped" {
  run_wrapper
  printf 'unchecked\n' > "$CACHE/$KEY"
  # `exec` keeps the process id, so the marker names the wrapper itself.
  # shellcheck disable=SC2016
  run bash -c ': > "$1/$2.$$.running" && exec node "$3" ./node_modules/.cache/eslint src' \
    bash "$CACHE" "$KEY" "$WRAPPER"
  [ "$status" -eq 0 ]
  ! grep -qF -- "unchecked" "$CACHE/$KEY" || return 1
}

# bats test_tags=whole-tree
@test "lint-staged keeps its caches apart from the cache pnpm lint trusts" {
  directories() {
    grep -oE 'eslint-keyed-cache\.mjs [^ ]+' "$REPO_ROOT/$1" | awk '{print $2}' | sort -u
  }
  full="$(directories apps/web/package.json)"
  staged="$(directories apps/web/.lintstagedrc.json)"
  [ -n "$full" ]
  [ -n "$staged" ]
  grep -qxF -- "$full" <<<"$staged" && return 1
  # Each staged run starts from that cache, and the changed-files lint writes
  # it, so a commit after either lint is warm.
  [ "$(directories .gaia/scripts/frontend-lint-delta.sh)" = "$full" ]
  runs="$(grep -cF -- 'eslint-keyed-cache.mjs' "$REPO_ROOT/apps/web/.lintstagedrc.json")"
  seeded="$(grep -cF -- " --seed-from $full " "$REPO_ROOT/apps/web/.lintstagedrc.json")"
  [ "$runs" -gt 0 ]
  [ "$seeded" -eq "$runs" ]
}

@test "a seeded run starts from the other directory's checked cache and leaves it in place" {
  run_wrapper
  first="$KEY"
  printf 'verdicts\n' > "$CACHE/$first"
  staged="$PACKAGE/node_modules/.cache/eslint-staged"

  run_seeded() {
    cd "$PACKAGE" || return 1
    run node "$WRAPPER" ./node_modules/.cache/eslint-staged \
      --seed-from ./node_modules/.cache/eslint src
  }

  run_seeded
  [ "$status" -eq 0 ]
  grep -qxF verdicts "$staged/$first"
  grep -qxF verdicts "$CACHE/$first"
  grep -qF -- "seed-from" "$ESLINT_ARGUMENTS" && return 1

  echo "case: a cache a live run has not checked is not copied"
  rm "$staged/$first"
  : > "$CACHE/$first.$$.running"
  run_seeded
  grep -qxF verdicts "$staged/$first" && return 1
  rm "$CACHE/$first.$$.running"

  echo "case: a run with another key does not delete the seed directory's cache"
  printf '// changed\n' >> "$PACKAGE/app/provider.ts"
  run_seeded
  [ "$status" -eq 0 ]
  grep -qxF verdicts "$CACHE/$first"
}

@test "a file at the seed directory's path means no seed, and the run keeps its own cache" {
  : > "$CACHE"
  cd "$PACKAGE"
  run node "$WRAPPER" ./node_modules/.cache/eslint-staged \
    --seed-from ./node_modules/.cache/eslint src
  [ "$status" -eq 0 ]
  ! grep -qF -- "linting without a cache" <<<"$output" || return 1
  grep -qF -- "--cache-location " "$ESLINT_ARGUMENTS"
  staged="$(ls "$PACKAGE/node_modules/.cache/eslint-staged")"
  [[ "$staged" =~ ^[0-9a-f]{64}$ ]]
}

@test "a cache file at the directory path is replaced, and eslint's exit status passes through" {
  : > "$CACHE"
  export ESLINT_STATUS=1
  run_wrapper
  [ "$status" -eq 1 ]
  [ -d "$CACHE" ]
}

# bats test_tags=protected
@test "a cache directory outside node_modules is never cleared" {
  cd "$PACKAGE"
  # Named like a cache key, the one shape the wrapper deletes.
  hex_named="app/$(printf 'a%.0s' $(seq 1 64))"
  : > "$hex_named"
  run node "$WRAPPER" app
  [ "$status" -eq 0 ]
  [ -f "$hex_named" ]
  grep -qF -- "linting without a cache" <<<"$output"
}

@test "inputs that cannot be read lint without a cache" {
  mkdir -p "$PACKAGE/app/locked"
  chmod 000 "$PACKAGE/app/locked"
  cd "$PACKAGE"
  run node "$WRAPPER" ./node_modules/.cache/eslint src
  chmod 755 "$PACKAGE/app/locked"
  [ "$status" -eq 0 ]
  grep -qF -- "linting without a cache" <<<"$output"
  [ "$(cat "$ESLINT_ARGUMENTS")" = src ]
}

@test "a path-only file that cannot be stat'ed still counts, and lint keeps its cache" {
  # Claude Code's sandbox refuses to stat an app's .env. A link into a closed
  # directory fails the same way.
  mkdir -p "$BATS_TEST_TMPDIR/closed"
  : > "$BATS_TEST_TMPDIR/closed/env"
  ln -s "$BATS_TEST_TMPDIR/closed/env" "$PACKAGE/.env"
  chmod 000 "$BATS_TEST_TMPDIR/closed"
  run_wrapper
  chmod 755 "$BATS_TEST_TMPDIR/closed"
  [ "$status" -eq 0 ]
  ! grep -qF -- "linting without a cache" <<<"$output" || return 1
  grep -qF -- "--cache-location" "$ESLINT_ARGUMENTS"
  with_env="$KEY"
  rm "$PACKAGE/.env"
  run_wrapper
  [ "$KEY" != "$with_env" ]
}

@test "a missing cache directory argument is a usage error" {
  cd "$PACKAGE"
  run node "$WRAPPER"
  [ "$status" -eq 2 ]
}

# bats test_tags=whole-tree
@test "each lint script that keeps a cache keys it through the wrapper" {
  for manifest in apps/web/package.json apps/web/.lintstagedrc.json .gaia/cli/package.json; do
    [ -f "$REPO_ROOT/$manifest" ] || { echo "missing $manifest" >&2; return 1; }
    grep -qE -- '--cache([ "]|-location)' "$REPO_ROOT/$manifest" && { echo "unkeyed cache in $manifest" >&2; return 1; }
    grep -qF -- 'eslint-keyed-cache.mjs' "$REPO_ROOT/$manifest" || { echo "no wrapper in $manifest" >&2; return 1; }
  done
}
