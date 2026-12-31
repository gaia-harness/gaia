#!/usr/bin/env bash
# 18-fresh-apps-web.sh
# distribution-runner: exclusive
# distribution-runner: paths .gaia/cli/src/util/** .gaia/cli/src/setup/** pnpm-workspace.yaml pnpm-lock.yaml apps/web/package.json apps/web/vite.config.ts apps/web/vitest.config.ts apps/web/server.ts apps/web/app/middleware/same-origin.server.ts .gaia/release-exclude .gaia/tests/distribution/lib/** .gaia/tests/distribution/fixtures/production-server/**
#
# A fresh project from the staged bundle, as an adopter's first run sees it:
# the maintainer-only CLI member stripped and packages/ holding only .gitkeep.
#
#   1. No path named frontend exists outside node_modules, the app lives at
#      apps/web, the workspace lists apps/* and packages/*, and packages/ holds
#      only .gitkeep.
#   2. `pnpm install --frozen-lockfile` exits 0 although packages/* matches no
#      member.
#   3. The setup env seed writes apps/web/.env.
#   4. typecheck, lint, test:ci, build, build-storybook, Playwright and a
#      dev-server smoke each exit 0 from the root. The build writes
#      apps/web/build. The test run reports at least as many test files as the
#      fresh project's tree holds, derived here, because test:ci passes when it
#      finds none.
#   5. The production server that `pnpm start` runs accepts the app's own form
#      post over plain HTTP and behind a proxy that ends TLS, and refuses one
#      from another site and an https one with no X-Forwarded-Proto. It refuses
#      a direct post from another site to a route without a component. The
#      server the Docker image starts finishes a request in progress after
#      SIGTERM, takes no new connection, and exits.
#
# Layer 0: needs host pnpm and network access for the install and Chromium.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
source "$HERE/lib/lib.sh"
source "$HERE/lib/data-layer.sh"

require_command pnpm "pnpm required for the fresh apps/web scenario (Layer 0)"
require_command rsync "rsync required for adopter-flow scaffold copy"
require_command node "node required to read the test report"
require_command curl "curl required for the dev-server smoke"

SECONDS=0
stage_adopter_tree fresh-apps-web

# --- 1. Shape ----------------------------------------------------------------

LEGACY_NAME="$(printf 'front%s' end)"
LEGACY_PATHS="$(find "$SCAFFOLD" -name node_modules -prune -o -name "$LEGACY_NAME" -print)"
[ -z "$LEGACY_PATHS" ] \
  || { fail "the fresh project holds a path named $LEGACY_NAME: $LEGACY_PATHS"; exit 1; }
[ -f "$FRONTEND/package.json" ] \
  || { fail "the fresh project has no apps/web/package.json"; exit 1; }
[ ! -e "$SCAFFOLD/.gaia/cli/package.json" ] \
  || { fail "the maintainer-only CLI member is still in the fresh project"; exit 1; }
[ "$(ls -A "$SCAFFOLD/packages")" = ".gitkeep" ] \
  || { fail "packages/ holds more than .gitkeep: $(ls -A "$SCAFFOLD/packages")"; exit 1; }
[ "$(grep -cxE '  - (apps|packages)/\*' "$SCAFFOLD/pnpm-workspace.yaml")" -eq 2 ] \
  || { fail "pnpm-workspace.yaml does not list apps/* and packages/*"; exit 1; }

# --- 2. Install --------------------------------------------------------------

log "pnpm install --frozen-lockfile"
run_logged "pnpm install --frozen-lockfile" "$WORK/install.log" pnpm -C "$SCAFFOLD" install --frozen-lockfile
log "playwright install chromium"
run_logged "playwright install chromium" "$WORK/chromium.log" install_chromium "$SCAFFOLD"

# --- 3. Env seed -------------------------------------------------------------

[ ! -e "$FRONTEND/.env" ] \
  || { fail "the staged tree already carries apps/web/.env"; exit 1; }
gaia_json "setup bootstrap-env" setup bootstrap-env >/dev/null
[ -f "$FRONTEND/.env" ] \
  || { fail "setup bootstrap-env wrote no apps/web/.env"; exit 1; }
cmp -s "$FRONTEND/.env" "$FRONTEND/.env.example" \
  || { fail "apps/web/.env is not the seeded copy of .env.example"; exit 1; }

# --- 4. Gate -----------------------------------------------------------------

run_pnpm_steps fresh- "fresh project" typecheck lint
run_test_ci_with_report fresh- "fresh project" "$WORK/test-ci-report.json"

SOURCE_TEST_FILES="$(find "$FRONTEND/app" "$FRONTEND/test" \
  -name node_modules -prune -o -type f \( -name '*.test.ts' -o -name '*.test.tsx' \) -print | wc -l | tr -d ' ')"
RAN_TEST_FILES="$(node -e '
  const report = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  process.stdout.write(String(report.testResults.filter((result) => /\.test\.tsx?$/.test(result.name)).length));
' "$WORK/test-ci-report.json")"
[ "$SOURCE_TEST_FILES" -gt 0 ] \
  || { fail "the fresh project's tree holds no test files to compare against"; exit 1; }
[ "$RAN_TEST_FILES" -ge "$SOURCE_TEST_FILES" ] \
  || { fail "test:ci ran $RAN_TEST_FILES test files, the fresh project's tree holds $SOURCE_TEST_FILES"; exit 1; }

run_pnpm_steps fresh- "fresh project" build
[ -d "$FRONTEND/build" ] \
  || { fail "the build wrote no apps/web/build"; exit 1; }

# --- 5. Production start -----------------------------------------------------

free_port() {
  node -e '
    const server = require("node:net").createServer();
    server.listen(0, "127.0.0.1", () => { process.stdout.write(String(server.address().port)); server.close(); });
  '
}

START_PORT="$(free_port)"
# `exec`, so START_PID is pnpm itself and not a subshell around it.
(cd "$FRONTEND" && exec env -i PATH="$PATH" HOME="$HOME" DOTENV_CONFIG_PATH=/dev/null \
  PORT="$START_PORT" HOST=127.0.0.1 API_URL=http://localhost/ SITE_URL=https://example.com \
  SESSION_SECRET=0123456789abcdef0123456789abcdef \
  pnpm start) >"$WORK/start.log" 2>&1 &
START_PID=$!
# pnpm does not pass a signal on, so stopping it alone leaves the server running.
# A pnpm that switches to the version `packageManager` pins puts the server more
# than one level down.
kill_process_tree() {
  local child
  for child in $(pgrep -P "$1" 2>/dev/null); do
    kill_process_tree "$child"
  done
  kill "$1" 2>/dev/null || true
}
stop_production_server() {
  kill_process_tree "$START_PID"
  wait "$START_PID" 2>/dev/null || true
}
trap 'stop_production_server; rm -rf "$STAGING" "$SCAFFOLD" "$WORK"' EXIT
for _ in $(seq 1 60); do
  curl -s -o /dev/null "http://127.0.0.1:$START_PORT/" && break
  kill -0 "$START_PID" 2>/dev/null || break
  sleep 0.5
done

# assert_post <expected status> <path> <label> <curl header arguments...>
assert_post() {
  local expected="$1" path="$2" label="$3" status
  shift 3
  status="$(curl -s -m 10 -o /dev/null -w '%{http_code}' -d theme=dark -H 'Host: example.com' "$@" \
    "http://127.0.0.1:$START_PORT$path" || true)"
  if [ "$status" != "$expected" ]; then
    tail -n 40 "$WORK/start.log" >&2
    fail "production server: a post to $path $label answered $status, expected $expected"
    exit 1
  fi
}
log "production server"
FORM_POST=/resources/theme-switch.data
assert_post 200 "$FORM_POST" "over plain HTTP" -H 'Origin: http://example.com'
assert_post 200 "$FORM_POST" "behind a proxy that ends TLS" -H 'Origin: https://example.com' -H 'X-Forwarded-Proto: https'
assert_post 400 "$FORM_POST" "from another site" -H 'Origin: https://www.example.org' -H 'X-Forwarded-Proto: https'
assert_post 400 "$FORM_POST" "from an https page when the proxy sends no X-Forwarded-Proto" -H 'Origin: https://example.com'
assert_post 403 /resources/theme-switch "from another site" -H 'Origin: https://www.example.org' -H 'X-Forwarded-Proto: https'
stop_production_server
for _ in $(seq 1 20); do
  curl -s -o /dev/null -m 2 "http://127.0.0.1:$START_PORT/" || break
  sleep 0.5
done
if curl -s -o /dev/null -m 2 "http://127.0.0.1:$START_PORT/"; then
  fail "the production server still answers on its port after it was stopped"
  exit 1
fi

log "production server stop"
run_logged "production server stop" "$WORK/stop.log" \
  node "$HERE/fixtures/production-server/check-stop.mjs" "$FRONTEND" "$(free_port)"

# Its own step: the specs below do not use Storybook, so `pnpm pw` skips it.
run_pnpm_steps fresh- "fresh project" build-storybook

log "pnpm pw"
run_logged "pnpm pw" "$WORK/pw.log" \
  pnpm -C "$SCAFFOLD" pw .playwright/e2e/route-status.spec.ts .playwright/e2e/theme-toggle.spec.ts .playwright/e2e/hydration.spec.ts .playwright/e2e/home-a11y.spec.ts

# --- Dev-server smoke --------------------------------------------------------

DEV_PORT="$(free_port)"
(cd "$SCAFFOLD" && GAIA_DEV_PORT_OVERRIDE="$DEV_PORT" exec pnpm dev) >"$WORK/dev.log" 2>&1 &
DEV_PID=$!
# Killing pnpm alone orphans its dev-server children, which keep the port and
# write into the fixture after its removal; every one carries the fixture's
# unique path in its command line.
stop_dev_server() {
  kill "$DEV_PID" 2>/dev/null || true
  # An empty pattern would match every process on the machine.
  [ -n "${SCAFFOLD:-}" ] && [ -d "$SCAFFOLD" ] || return 0
  pkill -f -- "$SCAFFOLD" 2>/dev/null || true
  wait "$DEV_PID" 2>/dev/null || true
}
trap 'stop_dev_server; rm -rf "$STAGING" "$SCAFFOLD" "$WORK"' EXIT
SMOKE_STATUS=000
for _ in $(seq 1 60); do
  SMOKE_STATUS="$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$DEV_PORT/" || true)"
  [ "$SMOKE_STATUS" = "200" ] && break
  kill -0 "$DEV_PID" 2>/dev/null || break
  sleep 1
done
if [ "$SMOKE_STATUS" != "200" ]; then
  tail -n 40 "$WORK/dev.log" >&2
  fail "the dev server answered $SMOKE_STATUS at the root route"
  exit 1
fi

pass "fresh project: no legacy root, install on an unmatched glob, env seed, gate, build, production server, Playwright and dev smoke all green (${SECONDS}s)"
