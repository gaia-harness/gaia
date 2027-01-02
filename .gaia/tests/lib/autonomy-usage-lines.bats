#!/usr/bin/env bats
# shellcheck disable=SC2016 # the gh stub source is literal text, not an expansion
# Flow test: the command behind /gaia-limits sets a red percentage, and the
# picker pauses at it. Before that the picker at 85% takes the queued job; after
# it, the pick is a pause. Invalid values and the guard's refusal of Claude's
# writes stay on their own suites.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/lib/autonomy-usage-lines.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.
# Maintainer-only. `.gaia/tests` is wholesale release-excluded.

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  command -v jq >/dev/null 2>&1 || skip "jq missing"
  unset CLAUDE_CODE_ENTRYPOINT
  NEXT="$REPO_ROOT/.gaia/scripts/gaia-next.sh"
  SESSION=0a1b2c3d-1111-4222-8333-444455556666
  NOW=1790000000
  export GAIA_RATE_LIMITS_NOW="$NOW" TZ=UTC
  export GH_PR_HEADS="[]"
  BIN="$BATS_TEST_TMPDIR/bin"
  mkdir -p "$BATS_TEST_TMPDIR/work/apps/web" "$BATS_TEST_TMPDIR/work/.notebook" "$BIN"
  WORK="$(cd "$BATS_TEST_TMPDIR/work" && pwd -P)"
  cp "$REPO_ROOT/apps/web/gaia.package.json" "$WORK/apps/web/gaia.package.json"
  printf '.notebook\n.gaia/local\n' >"$WORK/.gitignore"
  printf '{"version":1,"items":[]}\n' >"$WORK/.notebook/catalog.json"
  printf '%s\n' '#!/usr/bin/env bash' \
    'if [ "$1 $2" = "pr list" ]; then case "$*" in *--head*) printf "[]" ;; *--jq*) [ -f "$GH_PRS_FILE" ] && cat "$GH_PRS_FILE" ;; esac; exit 0; fi' \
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
  export GH_PRS_FILE="$BATS_TEST_TMPDIR/prs"
  printf '1\tfeat/1-plan-work\n' >"$GH_PRS_FILE"
  # The session's own five-hour reading: 85%.
  local directory="$WORK/.gaia/local/cache/shared/rate-limits"
  mkdir -p "$directory"
  jq -n --argjson changed "$((NOW - 100))" --argjson reset "$((NOW + 7200))" '
    {version: 2, windows: {five_hour: {used_percentage: 85, resets_at: $reset, changed_at: $changed,
      confirmed: true, history: [{used_percentage: 85, changed_at: $changed}]}}}' \
    >"$directory/$SESSION.json"
}

@test "a red percentage the person sets turns the picker's 85% pick from a job into a pause" {
  run --separate-stderr env CLAUDE_CODE_SESSION_ID="$SESSION" bash "$NEXT" pick --root "$WORK"
  [ "$status" -eq 0 ] || { echo "status $status: $output"; return 1; }
  [ "$(jq -r '.job' <<<"$output")" = pr ] || { echo "$output"; return 1; }

  (cd "$WORK" && bash "$REPO_ROOT/.gaia/scripts/rate-limits.sh" write-levels five_hour 75 80)

  run --separate-stderr env CLAUDE_CODE_SESSION_ID="$SESSION" bash "$NEXT" pick --root "$WORK"
  [ "$status" -eq 0 ] || { echo "status $status: $output"; return 1; }
  [ "$(jq -r '.job' <<<"$output")" = pause ] || { echo "$output"; return 1; }
}
