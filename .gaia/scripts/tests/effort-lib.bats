#!/usr/bin/env bats
#
# Suite for .gaia/scripts/effort-lib.sh: what the stored effort reading accepts
# and refuses. The end-of-turn hook that writes it is covered by
# .gaia/tests/hooks/usage-capture.bats, and the record that reads it by
# usage-record-effort.bats.
#
# Run: .gaia/scripts/bats5.sh .gaia/scripts/tests/effort-lib.bats < /dev/null

bats_require_minimum_version 1.5.0

SESSION_ID=0a1b2c3d-1111-4222-8333-444455556666
OTHER_SESSION_ID=9f8e7d6c-aaaa-4bbb-8ccc-ddddeeeeffff

setup() {
  MAIN="$BATS_TEST_TMPDIR/main"
  FOLDER="$MAIN/.gaia/local/cache/shared/effort"
  # shellcheck source=.gaia/scripts/effort-lib.sh
  . "$BATS_TEST_DIRNAME/../effort-lib.sh"
}

@test "each session reads back its own level and no temporary file stays" {
  gaia_effort_write "$MAIN" "$SESSION_ID" high 1700000000
  gaia_effort_write "$MAIN" "$OTHER_SESSION_ID" low 1700000000
  [ "$(gaia_effort_read "$MAIN" "$SESSION_ID")" = high ]
  [ "$(gaia_effort_read "$MAIN" "$OTHER_SESSION_ID")" = low ]
  [ "$(find "$FOLDER" -type f | wc -l | tr -d ' ')" = 2 ]
}

# bats test_tags=protected
@test "a write with a bad session id, level or epoch stores nothing" {
  local row session_id level epoch
  for row in "not-a-uuid|high|1" "../../x|high|1" "$SESSION_ID|extreme|1" "$SESSION_ID||1" "$SESSION_ID|high|soon"; do
    IFS='|' read -r session_id level epoch <<<"$row"
    run gaia_effort_write "$MAIN" "$session_id" "$level" "$epoch"
    [ "$status" -eq 1 ] || { echo "$row: status $status"; return 1; }
    [ ! -e "$MAIN" ] || { echo "$row: wrote"; return 1; }
  done
}

@test "a read refuses a missing, corrupt, wrong-version, mismatched-session or unknown-level file" {
  local content
  run gaia_effort_read "$MAIN" "$SESSION_ID"
  [ "$status" -eq 1 ]
  [ -z "$output" ]
  mkdir -p "$FOLDER"
  for content in 'not json' \
    '{"version":2,"session_id":"'"$SESSION_ID"'","effort":"high","written_at":1}' \
    '{"version":1,"session_id":"'"$OTHER_SESSION_ID"'","effort":"high","written_at":1}' \
    '{"version":1,"session_id":"'"$SESSION_ID"'","effort":"extreme","written_at":1}'; do
    printf '%s\n' "$content" >"$FOLDER/$SESSION_ID.json"
    run gaia_effort_read "$MAIN" "$SESSION_ID"
    [ "$status" -eq 1 ] || { echo "$content: status $status"; return 1; }
    [ -z "$output" ] || { echo "$content: printed $output"; return 1; }
  done
}
