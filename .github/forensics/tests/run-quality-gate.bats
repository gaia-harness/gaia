#!/usr/bin/env bats
# Tests for `.github/forensics/run-quality-gate.sh`.
#
# Strategy: shim `pnpm` with a wrapper whose per-subcommand exit code is
# driven by env vars (PNPM_INSTALL_EXIT, PNPM_TYPECHECK_EXIT, etc). The
# shim also prints configurable stdout/stderr so the log-excerpt path
# can be exercised. Each test verifies the JSON summary, the exit code,
# and the halt-on-first-failure invariant.
#
# Coverage targets:
#   - Halts on the FIRST failing step (no later step runs).
#   - JSON summary names the failed step + non-zero exit_code + excerpt.
#   - Excerpt is ≤2000 chars and ≤50 lines.
#   - All-green path emits the steps_run array and exits 0.
#   - Knip is in scope (failure → demote, identical to lint/test).

setup() {
  THIS_DIRECTORY="$( cd "$( dirname "$BATS_TEST_FILENAME" )" && pwd )"
  RUNNER="$THIS_DIRECTORY/../run-quality-gate.sh"

  SANDBOX="$BATS_TEST_TMPDIR/sandbox"
  mkdir -p "$SANDBOX/bin"
  PNPM_LOG="$SANDBOX/pnpm.log"
  export PNPM_LOG

  # pnpm shim. Subcommand-aware: dispatches on $1 (install / typecheck /
  # lint / test / knip). Exit code controlled per-step via env vars
  # (default 0). Stdout content controlled via PNPM_<STEP>_STDOUT
  # (default empty). Records every invocation to $PNPM_LOG.
  cat > "$SANDBOX/bin/pnpm" <<'SHIM'
#!/usr/bin/env bash
{
  printf 'pnpm'
  for argument in "$@"; do
    printf ' %q' "$argument"
  done
  printf '\n'
} >> "$PNPM_LOG"

step="$1"
case "$step" in
  install)   exit_var="PNPM_INSTALL_EXIT";   stdout_var="PNPM_INSTALL_STDOUT" ;;
  typecheck) exit_var="PNPM_TYPECHECK_EXIT"; stdout_var="PNPM_TYPECHECK_STDOUT" ;;
  lint)      exit_var="PNPM_LINT_EXIT";      stdout_var="PNPM_LINT_STDOUT" ;;
  -C)        exit_var="PNPM_BROWSERS_EXIT";   stdout_var="PNPM_BROWSERS_STDOUT" ;;
  test)      exit_var="PNPM_TEST_EXIT";      stdout_var="PNPM_TEST_STDOUT" ;;
  knip)      exit_var="PNPM_KNIP_EXIT";      stdout_var="PNPM_KNIP_STDOUT" ;;
  *)         echo "shim: unknown subcommand: $step" >&2; exit 99 ;;
esac

exit_code="${!exit_var:-0}"
stdout_content="${!stdout_var:-}"
[ -n "$stdout_content" ] && printf '%s\n' "$stdout_content"
exit "$exit_code"
SHIM
  chmod +x "$SANDBOX/bin/pnpm"

  # The runner is started at the root of the checkout it gates. A stand-in for
  # the lint script answers through the pnpm shim, so one log holds every step.
  mkdir -p "$SANDBOX/checkout/.gaia/scripts"
  printf '%s\n' '#!/usr/bin/env bash' 'exec pnpm lint "$@"' > "$SANDBOX/checkout/.gaia/scripts/frontend-lint-delta.sh"
  cd "$SANDBOX/checkout" || return 1

  # The browsers step installs apt dependencies only on Linux. uname reports
  # Darwin unless a test sets UNAME_SYSTEM, so the suite takes the same path
  # on a Mac and on a Linux runner, where the real apt-get must never run.
  # The Linux tests drive the real apt helper with sudo, timeout, apt-get and
  # sleep stubbed, and node standing in for Playwright's install-deps.
  printf '%s\n' '#!/usr/bin/env bash' 'echo "${UNAME_SYSTEM:-Darwin}"' > "$SANDBOX/bin/uname"
  printf '%s\n' '#!/usr/bin/env bash' 'exec "$@"' > "$SANDBOX/bin/sudo"
  # Skips any options (the install helper passes --kill-after), then the bound.
  printf '%s\n' '#!/usr/bin/env bash' 'while [ "${1#-}" != "$1" ]; do shift; done' 'shift' 'exec "$@"' > "$SANDBOX/bin/timeout"
  printf '%s\n' '#!/usr/bin/env bash' 'exit 0' > "$SANDBOX/bin/apt-get"
  printf '%s\n' '#!/usr/bin/env bash' 'exit 0' > "$SANDBOX/bin/sleep"
  printf '%s\n' '#!/usr/bin/env bash' \
    'echo "node $*" >> "$PNPM_LOG"' \
    'exit "${NODE_INSTALL_DEPS_EXIT:-0}"' > "$SANDBOX/bin/node"
  chmod +x "$SANDBOX/bin"/*
  export APT_CONFIGURATION_FILE="$SANDBOX/90gaia-archive-cache"
  export RUNNER_TEMP="$SANDBOX/runner-temp"

  PATH="$SANDBOX/bin:$PATH"
  export PATH

  SUMMARY="$SANDBOX/summary.json"
  export SUMMARY
}

# Helper: count pnpm-shim invocations by subcommand (matches the line
# `pnpm <subcommand> ...`).
pnpm_log_count() {
  if [ ! -f "$PNPM_LOG" ]; then
    printf '0'
    return
  fi
  grep -cE "^pnpm ${1}( |$)" "$PNPM_LOG" || true
}

# Helper: clear the pnpm log and the summary between the cases of one test,
# so each case reads only its own runner pass.
reset_run() {
  rm -f "$PNPM_LOG" "$SUMMARY"
}

# ---------------------------------------------------------------------------
# Usage / argument validation
# ---------------------------------------------------------------------------

@test "a summary file whose parent directory does not exist exits 2" {
  run "$RUNNER" "$BATS_TEST_TMPDIR/no-such-dir/out.json"
  [ "$status" -eq 2 ]
}

# ---------------------------------------------------------------------------
# All-green path
# ---------------------------------------------------------------------------

@test "all-green: passed summary, steps_run names every step, each step once in order, Chromium before test" {
  # One green run serves every case below.
  run "$RUNNER" "$SUMMARY"
  [ "$status" -eq 0 ]

  echo "case: all-green: exits 0 and writes passed-true summary"
  [ -f "$SUMMARY" ]
  grep -qF '"passed": true' "$SUMMARY"

  echo "case: all-green: summary names every step in steps_run"
  grep -qF '"install"' "$SUMMARY"
  grep -qF '"typecheck"' "$SUMMARY"
  grep -qF '"lint"' "$SUMMARY"
  grep -qF '"test"' "$SUMMARY"
  grep -qF '"knip"' "$SUMMARY"

  echo "case: all-green: each pnpm step is invoked exactly once, in order"
  [ "$(pnpm_log_count install)" = "1" ]
  [ "$(pnpm_log_count typecheck)" = "1" ]
  [ "$(pnpm_log_count lint)" = "1" ]
  [ "$(pnpm_log_count test)" = "1" ]
  [ "$(pnpm_log_count knip)" = "1" ]
  # Order: install before typecheck before lint before test before knip.
  install_line=$(grep -nE '^pnpm install( |$)' "$PNPM_LOG" | head -1 | cut -d: -f1)
  typecheck_line=$(grep -nE '^pnpm typecheck( |$)' "$PNPM_LOG" | head -1 | cut -d: -f1)
  lint_line=$(grep -nE '^pnpm lint( |$)' "$PNPM_LOG" | head -1 | cut -d: -f1)
  test_line=$(grep -nE '^pnpm test( |$)' "$PNPM_LOG" | head -1 | cut -d: -f1)
  knip_line=$(grep -nE '^pnpm knip( |$)' "$PNPM_LOG" | head -1 | cut -d: -f1)
  [ "$install_line" -lt "$typecheck_line" ]
  [ "$typecheck_line" -lt "$lint_line" ]
  [ "$lint_line" -lt "$test_line" ]
  [ "$test_line" -lt "$knip_line" ]

  echo "case: all-green: lint reads only what the fix changed"
  grep -qxF 'pnpm lint --root . --working-tree' "$PNPM_LOG"

  echo "case: all-green: the Chromium install runs once, before test"
  grep -qF '"browsers"' "$SUMMARY"
  [ "$(grep -cE '^pnpm -C apps/web exec playwright install .*chromium' "$PNPM_LOG")" = "1" ]
  browsers_line=$(grep -nE '^pnpm -C apps/web exec playwright install' "$PNPM_LOG" | head -1 | cut -d: -f1)
  [ "$lint_line" -lt "$browsers_line" ]
  [ "$browsers_line" -lt "$test_line" ]
}

@test "apt dependencies install only on Linux and never with --with-deps" {
  echo "case: all-green off Linux: no apt dependency install, and never --with-deps"
  run "$RUNNER" "$SUMMARY"
  [ "$status" -eq 0 ]
  grep -qF 'install-deps' "$PNPM_LOG" && return 1
  grep -qF -- '--with-deps' "$PNPM_LOG" && return 1

  reset_run
  echo "case: all-green on Linux: apt dependencies install through the helper, then the browser"
  UNAME_SYSTEM=Linux run "$RUNNER" "$SUMMARY"
  [ "$status" -eq 0 ]
  [ "$(grep -cxF 'node apps/web/node_modules/playwright/cli.js install-deps chromium' "$PNPM_LOG")" = "1" ]
  deps_line=$(grep -nF 'install-deps chromium' "$PNPM_LOG" | head -1 | cut -d: -f1)
  browsers_line=$(grep -nxF 'pnpm -C apps/web exec playwright install chromium' "$PNPM_LOG" | head -1 | cut -d: -f1)
  [ "$deps_line" -lt "$browsers_line" ]
  grep -qF -- '--with-deps' "$PNPM_LOG" && return 1
  true
}

# bats test_tags=protected
@test "fail at the Linux apt dependencies: browsers fails after three attempts, naming the re-run" {
  UNAME_SYSTEM=Linux NODE_INSTALL_DEPS_EXIT=100 run "$RUNNER" "$SUMMARY"
  [ "$status" -eq 1 ]
  [ "$(grep -cF 'install-deps chromium' "$PNPM_LOG")" = "3" ]
  grep -qxF 'pnpm -C apps/web exec playwright install chromium' "$PNPM_LOG" && return 1
  [ "$(pnpm_log_count test)" = "0" ]
  grep -qF '"failed_step": "browsers"' "$SUMMARY"
  grep -qF 'gh run rerun' "$SUMMARY"
}

# bats test_tags=protected
@test "step invocation flags: --frozen-lockfile, --ignore-scripts, test --run" {
  # One green run serves every case below.
  run "$RUNNER" "$SUMMARY"
  [ "$status" -eq 0 ]
  echo "case: all-green: install uses --frozen-lockfile"
  grep -qE '^pnpm install --frozen-lockfile' "$PNPM_LOG"
  # The gate installs over model-edited files; a lifecycle script in any
  # workspace manifest must not run.
  echo "case: all-green: install runs no lifecycle scripts (--ignore-scripts)"
  grep -qE '^pnpm install( .*)? --ignore-scripts( |$)' "$PNPM_LOG"
  echo "case: all-green: test step uses --run (vitest non-watch)"
  grep -qE '^pnpm test --run' "$PNPM_LOG"
}

# ---------------------------------------------------------------------------
# Halt-on-first-fail per step
# ---------------------------------------------------------------------------

# bats test_tags=protected
@test "halt on first failing step: install, typecheck, lint, Chromium install, test, knip" {
  echo "case: fail at install: halts immediately, no later steps run"
  PNPM_INSTALL_EXIT=1 run "$RUNNER" "$SUMMARY"
  [ "$status" -eq 1 ]
  [ "$(pnpm_log_count install)" = "1" ]
  [ "$(pnpm_log_count typecheck)" = "0" ]
  [ "$(pnpm_log_count lint)" = "0" ]
  [ "$(pnpm_log_count test)" = "0" ]
  [ "$(pnpm_log_count knip)" = "0" ]
  grep -qF '"passed": false' "$SUMMARY"
  grep -qF '"failed_step": "install"' "$SUMMARY"

  reset_run
  echo "case: fail at typecheck: install ran, typecheck ran, nothing after"
  PNPM_TYPECHECK_EXIT=2 run "$RUNNER" "$SUMMARY"
  [ "$status" -eq 1 ]
  [ "$(pnpm_log_count install)" = "1" ]
  [ "$(pnpm_log_count typecheck)" = "1" ]
  [ "$(pnpm_log_count lint)" = "0" ]
  [ "$(pnpm_log_count test)" = "0" ]
  [ "$(pnpm_log_count knip)" = "0" ]
  grep -qF '"failed_step": "typecheck"' "$SUMMARY"
  grep -qF '"exit_code": 2' "$SUMMARY"

  reset_run
  echo "case: fail at lint: nothing after lint runs"
  PNPM_LINT_EXIT=1 run "$RUNNER" "$SUMMARY"
  [ "$status" -eq 1 ]
  [ "$(pnpm_log_count lint)" = "1" ]
  [ "$(pnpm_log_count test)" = "0" ]
  [ "$(pnpm_log_count knip)" = "0" ]
  grep -qF '"failed_step": "lint"' "$SUMMARY"

  reset_run
  echo "case: fail at the Chromium install: summary names browsers and test never runs"
  PNPM_BROWSERS_STDOUT="Failed to download Chromium" PNPM_BROWSERS_EXIT=1 run "$RUNNER" "$SUMMARY"
  [ "$status" -eq 1 ]
  [ "$(pnpm_log_count lint)" = "1" ]
  grep -qE '^pnpm -C apps/web exec playwright install' "$PNPM_LOG"
  [ "$(pnpm_log_count test)" = "0" ]
  [ "$(pnpm_log_count knip)" = "0" ]
  grep -qF '"failed_step": "browsers"' "$SUMMARY"
  grep -qF 'Failed to download Chromium' "$SUMMARY"

  reset_run
  echo "case: fail at test: knip never runs"
  PNPM_TEST_EXIT=1 run "$RUNNER" "$SUMMARY"
  [ "$status" -eq 1 ]
  [ "$(pnpm_log_count test)" = "1" ]
  [ "$(pnpm_log_count knip)" = "0" ]
  grep -qF '"failed_step": "test"' "$SUMMARY"

  reset_run
  echo "case: fail at knip: knip failure is treated identically to lint/test"
  PNPM_KNIP_EXIT=1 run "$RUNNER" "$SUMMARY"
  [ "$status" -eq 1 ]
  [ "$(pnpm_log_count knip)" = "1" ]
  grep -qF '"passed": false' "$SUMMARY"
  grep -qF '"failed_step": "knip"' "$SUMMARY"
  grep -qF '"exit_code": 1' "$SUMMARY"
}

# ---------------------------------------------------------------------------
# Log excerpt fidelity
# ---------------------------------------------------------------------------

@test "failure log_excerpt is present and bounded to 2000 chars and 50 lines (tail kept)" {
  echo "case: failure summary includes a log_excerpt field"
  PNPM_LINT_STDOUT="error TS2304: cannot find name foo" PNPM_LINT_EXIT=1 \
    run "$RUNNER" "$SUMMARY"
  [ "$status" -eq 1 ]
  grep -qF '"log_excerpt":' "$SUMMARY"
  grep -qF 'cannot find name foo' "$SUMMARY"

  reset_run
  echo "case: log excerpt is bounded to <= 2000 chars"
  # Generate a 4000-char single-line payload; the runner should clip it.
  big=""
  i=0
  while [ "$i" -lt 4000 ]; do
    big="${big}x"
    i=$((i + 1))
  done
  PNPM_TEST_STDOUT="$big" PNPM_TEST_EXIT=1 run "$RUNNER" "$SUMMARY"
  [ "$status" -eq 1 ]
  # Pull just the log_excerpt string value via awk; verify length.
  excerpt_length=$(awk 'BEGIN { RS = ""; FS = "\"log_excerpt\": \"" } NR==1 { sub(/".*/, "", $2); print length($2) }' "$SUMMARY")
  [ "$excerpt_length" -le 2000 ]

  reset_run
  echo "case: log excerpt is bounded to <= 50 lines"
  # 200 short lines; runner trims to last 50.
  many=""
  i=0
  while [ "$i" -lt 200 ]; do
    many="${many}line-${i}"$'\n'
    i=$((i + 1))
  done
  PNPM_TEST_STDOUT="$many" PNPM_TEST_EXIT=1 run "$RUNNER" "$SUMMARY"
  [ "$status" -eq 1 ]
  # The excerpt is JSON-escaped so each newline shows as \n; count those.
  newline_count=$(awk 'BEGIN { RS = ""; FS = "\"log_excerpt\": \"" } NR==1 { sub(/".*/, "", $2); escaped_newline_count = gsub(/\\n/, "&", $2); print escaped_newline_count }' "$SUMMARY")
  [ "$newline_count" -le 50 ]
  # And the LAST line (line-199) must be retained, tail-50, not head-50.
  grep -qF 'line-199' "$SUMMARY"
  # An EARLY line dropped by the tail trim must NOT be present.
  ! grep -qF 'line-0\\n' "$SUMMARY"
}

# ---------------------------------------------------------------------------
# JSON shape sanity
# ---------------------------------------------------------------------------

@test "summary is valid JSON on pass, on fail, and with embedded quotes and backslashes" {
  command -v jq >/dev/null || skip "jq not installed"

  echo "case: summary is parseable as JSON (jq) on pass"
  run "$RUNNER" "$SUMMARY"
  [ "$status" -eq 0 ]
  run jq -e '.passed == true' "$SUMMARY"
  [ "$status" -eq 0 ]

  reset_run
  echo "case: summary is parseable as JSON (jq) on fail"
  PNPM_LINT_STDOUT="boom" PNPM_LINT_EXIT=1 run "$RUNNER" "$SUMMARY"
  [ "$status" -eq 1 ]
  run jq -e '.passed == false and .failed_step == "lint" and .exit_code == 1' "$SUMMARY"
  [ "$status" -eq 0 ]

  reset_run
  echo "case: summary JSON-escapes embedded quotes and backslashes"
  PNPM_LINT_STDOUT='msg with "quote" and \backslash' PNPM_LINT_EXIT=1 \
    run "$RUNNER" "$SUMMARY"
  [ "$status" -eq 1 ]
  run jq -er '.log_excerpt' "$SUMMARY"
  [ "$status" -eq 0 ]
  [[ "$output" == *'"quote"'* ]] || return 1
  [[ "$output" == *'\backslash'* ]]
}
