#!/usr/bin/env bats
# shellcheck disable=SC2016 # the gh stub source is literal text, not an expansion
# Flow test: a /gaia-next run whose own 5-hour reading is at its usage line
# takes no job, and the next run after that window resets takes the queued plan.
#
# Only the journey's outcomes are asserted here; every per-case literal (window,
# figure, label, rounding, resume pin, fail-open cases) belongs to
# .gaia/scripts/tests/gaia-next-usage-lib.bats.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/lib/gaia-next-usage-pause.bats < /dev/null

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  command -v jq >/dev/null 2>&1 || skip "jq missing"
  # The session running bats exports its own entrypoint; this journey is attended.
  unset CLAUDE_CODE_ENTRYPOINT
  NEXT="$REPO_ROOT/.gaia/scripts/gaia-next.sh"
  SESSION=0a1b2c3d-1111-4222-8333-444455556666
  NOW=1790000000
  export TZ=UTC CLAUDE_CODE_SESSION_ID="$SESSION" GAIA_RATE_LIMITS_NOW="$NOW"
  BIN="$BATS_TEST_TMPDIR/bin"
  mkdir -p "$BATS_TEST_TMPDIR/work/apps/web" "$BATS_TEST_TMPDIR/work/.notebook" "$BIN"
  # Physical, as the script resolves it: macOS links /var to /private/var.
  WORK="$(cd "$BATS_TEST_TMPDIR/work" && pwd -P)"
  cp "$REPO_ROOT/apps/web/gaia.package.json" "$WORK/apps/web/gaia.package.json"
  printf '.notebook\n.gaia/local\n' >"$WORK/.gitignore"
  printf '{"version":1,"items":[]}\n' >"$WORK/.notebook/catalog.json"
  printf '%s\n' '#!/usr/bin/env bash' \
    'if [ "$1 $2" = "pr list" ]; then case "$*" in *--head*) printf "[]" ;; esac; exit 0; fi' \
    'if [ "$1 $2" = "issue list" ]; then printf "[]"; exit 0; fi' \
    'exit 9' >"$BIN/gh"
  chmod +x "$BIN/gh"
  export PATH="$BIN:$PATH"
  git -C "$WORK" init -q -b main
  git -C "$WORK" config user.email next@example.invalid
  git -C "$WORK" config user.name next
  git -C "$WORK" add -A
  git -C "$WORK" commit -q -m base
  git -C "$WORK" branch feat/1-plan-work
  local plans_directory="$WORK/.notebook/plans"
  mkdir -p "$plans_directory/alpha-plan"
  printf 'branch: feat/1-plan-work\nmode: worktree\n' >"$plans_directory/alpha-plan/RUNNING"
}

@test "a pick at the usage line pauses and takes no queue job, and the pick after the reset takes the plan" {
  local reset=$((NOW + 7200)) directory="$WORK/.gaia/local/cache/shared/rate-limits"
  mkdir -p "$directory"
  jq -n --argjson changed "$((NOW - 100))" --argjson reset "$reset" '
    {version: 2, windows: {five_hour: {used_percentage: 92, resets_at: $reset, changed_at: $changed,
      confirmed: true, history: [{used_percentage: 92, changed_at: $changed}]}}}' \
    >"$directory/$SESSION.json"
  mkdir -p "$WORK/.gaia/local/protected"
  printf '%s\n' '{"usage_line_five_hour": 90, "usage_line_seven_day": 90}' >"$WORK/.gaia/local/protected/autonomy.json"

  run --separate-stderr bash "$NEXT" pick --root "$WORK"
  [ "$status" -eq 0 ] || { echo "status $status: $output"; return 1; }
  [ "$(jq -r '.job' <<<"$output")" = pause ] || { echo "$output"; return 1; }

  GAIA_RATE_LIMITS_NOW=$((reset + 1)) run --separate-stderr bash "$NEXT" pick --root "$WORK"
  [ "$status" -eq 0 ] || { echo "status $status: $output"; return 1; }
  [ "$(jq -r '.job' <<<"$output")" = plan ] || { echo "$output"; return 1; }
}
