#!/usr/bin/env bats
# shellcheck disable=SC2016 # the gh stub source is literal text, not an expansion
# Flow test: a human sets a usage line in the protected autonomy file with the
# Autonomy Switch wiki page's line-setting command, and the picker pauses at it.
# Before the line the picker at 85% takes the queued job; after it, the pick is
# a pause. The line field's value, invalid values and the guard's refusal of
# Claude's writes stay on their own suites.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/lib/autonomy-usage-lines.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.
# Maintainer-only. `.gaia/tests` is wholesale release-excluded.

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  command -v jq >/dev/null 2>&1 || skip "jq missing"
  unset CLAUDE_CODE_ENTRYPOINT
  PAGE="$REPO_ROOT/wiki/concepts/Autonomy Switch.md"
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
  # The session's own five-hour reading: 85%.
  local directory="$WORK/.gaia/local/cache/shared/rate-limits"
  mkdir -p "$directory"
  jq -n --argjson changed "$((NOW - 100))" --argjson reset "$((NOW + 7200))" '
    {version: 2, windows: {five_hour: {used_percentage: 85, resets_at: $reset, changed_at: $changed,
      confirmed: true, history: [{used_percentage: 85, changed_at: $changed}]}}}' \
    >"$directory/$SESSION.json"
}

# page_command <n>: the nth fenced command of the page's "Turning it on and
# off" section, 1-based, printed whole.
page_command() {
  awk -v want="$1" '
    /^## / { inside = ($0 == "## Turning it on and off"); next }
    inside && /^```/ { if (open) { open = 0 } else { open = 1; count++ } next }
    inside && open && count == want { print }
  ' "$PAGE"
}

@test "a usage line the human sets in the autonomy file turns the picker's 85% pick from a job into a pause" {
  local set_line
  set_line=$(page_command 3)
  [ -n "$set_line" ] || return 1

  run --separate-stderr env CLAUDE_CODE_SESSION_ID="$SESSION" bash "$NEXT" pick --root "$WORK"
  [ "$status" -eq 0 ] || { echo "status $status: $output"; return 1; }
  [ "$(jq -r '.job' <<<"$output")" = plan ] || { echo "$output"; return 1; }

  (cd "$WORK" && sh -c "$set_line")

  run --separate-stderr env CLAUDE_CODE_SESSION_ID="$SESSION" bash "$NEXT" pick --root "$WORK"
  [ "$status" -eq 0 ] || { echo "status $status: $output"; return 1; }
  [ "$(jq -r '.job' <<<"$output")" = pause ] || { echo "$output"; return 1; }
}
