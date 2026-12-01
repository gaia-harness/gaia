#!/usr/bin/env bats
# Flow test: the /gaia-next command's handling of a pause job can be followed
# from the object `pick` prints, because every field its pause bullet reads is
# a key of that object.
#
# Only that link is asserted here; the handling's own literals (one-shot
# schedule, restart prompt, attended question, fixed-interval path, outside-a-
# loop report, no-park rule) belong to .gaia/scripts/tests/gaia-next.bats.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/lib/gaia-next-command-pause.bats < /dev/null

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  command -v jq >/dev/null 2>&1 || skip "jq missing"
  unset CLAUDE_CODE_ENTRYPOINT
  NEXT="$REPO_ROOT/.gaia/scripts/gaia-next.sh"
  COMMAND_FILE="$REPO_ROOT/.claude/commands/gaia-next.md"
  SESSION=0a1b2c3d-1111-4222-8333-444455556666
  NOW=1790000000
  export TZ=UTC CLAUDE_CODE_SESSION_ID="$SESSION" GAIA_RATE_LIMITS_NOW="$NOW"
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
}

@test "every field the command's pause bullet reads is a key of the pause object pick prints" {
  local directory="$WORK/.gaia/local/cache/shared/rate-limits"
  mkdir -p "$directory" "$WORK/.gaia/local/protected"
  jq -n --argjson changed "$((NOW - 100))" --argjson reset "$((NOW + 7200))" '
    {version: 2, windows: {five_hour: {used_percentage: 92, resets_at: $reset, changed_at: $changed,
      confirmed: true, history: [{used_percentage: 92, changed_at: $changed}]}}}' \
    >"$directory/$SESSION.json"
  printf '%s\n' '{"usage_line_five_hour": 90, "usage_line_seven_day": 90}' >"$WORK/.gaia/local/protected/autonomy.json"

  run --separate-stderr bash "$NEXT" pick --root "$WORK"
  [ "$status" -eq 0 ] || { echo "status $status: $output"; return 1; }
  [ "$(jq -r '.job' <<<"$output")" = pause ] || { echo "$output"; return 1; }

  local bullet fields field
  bullet="$(sed -n '/^- \*\*`pause`\*\*: a usage window/,/^- \*\*`/p' "$COMMAND_FILE")"
  [ -n "$bullet" ] || { echo "no pause bullet in $COMMAND_FILE"; return 1; }
  # The fields come from two reads of the bullet: the parenthesized list on its
  # opening line, and the resume_* fields its scheduling step names.
  fields="$({ head -n 1 <<<"$bullet" | grep -oE '\(`[^)]*\)' | grep -oE '`[a-z_]+`'
    grep -oE '`resume_[a-z]+`' <<<"$bullet"; } | tr -d '`' | sort -u)"
  for field in window used_percentage line resets_label resume_minute; do
    grep -qxF -- "$field" <<<"$fields" || { echo "pause bullet no longer names $field: $fields"; return 1; }
  done
  [ -n "$fields" ] || { echo "pause bullet reads no field"; return 1; }
  while IFS= read -r field; do
    jq -e --arg field "$field" 'has($field)' <<<"$output" >/dev/null || { echo "missing key $field in $output"; return 1; }
  done <<<"$fields"
}
