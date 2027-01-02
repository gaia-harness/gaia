#!/usr/bin/env bats
# shellcheck disable=SC2016 # the gh stub source is literal text, not an expansion
# Flow test: a session that gave up on a pull request records it, and the
# picker skips that pull request in the same session until its head or its
# last-updated time moves.
#
# The writer and the picker run through their entry points against a throwaway
# git checkout. `gh` is a stub on PATH: `pr list` serves $GH_PRS (four tab
# columns) and `pr view` serves $GH_PR_VIEW (plain JSON).
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/lib/gaia-next-give-up-skip.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  command -v jq >/dev/null 2>&1 || skip "jq missing"
  # The session running bats exports its own entrypoint; these runs are attended.
  unset CLAUDE_CODE_ENTRYPOINT
  NEXT="$REPO_ROOT/.gaia/scripts/gaia-next.sh"
  WRITER="$REPO_ROOT/.gaia/scripts/gaia-next-give-up.sh"
  SESSION_ONE=0a1b2c3d-1111-4222-8333-444455556666
  SESSION_TWO=0a1b2c3d-2222-4222-8333-444455556666
  SESSION_THREE=0a1b2c3d-3333-4222-8333-444455556666
  HEAD_ONE=abc1234 UPDATED_ONE=2026-12-01T08:00:00Z
  BIN="$BATS_TEST_TMPDIR/bin"
  mkdir -p "$BATS_TEST_TMPDIR/work/apps/web" "$BATS_TEST_TMPDIR/work/.notebook" "$BIN"
  # Physical, as the script resolves it: macOS links /var to /private/var.
  WORK="$(cd "$BATS_TEST_TMPDIR/work" && pwd -P)"
  cp "$REPO_ROOT/apps/web/gaia.package.json" "$WORK/apps/web/gaia.package.json"
  printf '.notebook\n.gaia/local\n' >"$WORK/.gitignore"
  printf '{"version":1,"items":[]}\n' >"$WORK/.notebook/catalog.json"
  export GH_PRS="" GH_PRS_JSON="" GH_PR_VIEW="" GH_PR_VIEW_FAIL=""
  # With $GH_PRS_JSON set, `pr list` runs the caller's --jq over it, keeping only
  # the --json fields the caller asked for, as gh does.
  printf '%s\n' '#!/usr/bin/env bash' \
    'if [ "$1 $2" = "pr list" ] && [ -n "$GH_PRS_JSON" ]; then while [ $# -gt 0 ]; do case "$1" in --json) fields="$2" ;; --jq) program="$2" ;; esac; shift; done; printf "%s" "$GH_PRS_JSON" | jq -c --arg fields "$fields" "map(with_entries(select(.key as \$key | \$fields | split(\",\") | index(\$key))))" | jq -r "$program"; exit; fi' \
    'if [ "$1 $2" = "pr list" ]; then case "$*" in *--jq*) printf "%b" "$GH_PRS" ;; *) printf "[]" ;; esac; exit 0; fi' \
    'if [ "$1 $2" = "pr view" ]; then [ -z "$GH_PR_VIEW_FAIL" ] || exit 1; printf "%s" "$GH_PR_VIEW"; exit 0; fi' \
    'if [ "$1 $2" = "issue list" ]; then printf "[]"; exit 0; fi' \
    'exit 9' >"$BIN/gh"
  chmod +x "$BIN/gh"
  export PATH="$BIN:$PATH"
  git -C "$WORK" init -q -b main
  git -C "$WORK" config user.email next@example.invalid
  git -C "$WORK" config user.name next
  git -C "$WORK" add -A
  git -C "$WORK" commit -q -m base
  git -C "$WORK" branch feat/x
  git -C "$WORK" branch feat/y
  git -C "$WORK" branch 'feat/x@y'
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/scripts/gaia-next-give-up-lib.sh"
  REASON="$GAIA_NEXT_GIVE_UP_REASON"
  RECORD="$(gaia_next_give_up_file "$WORK" feat/x)"
  set_pr_view "$HEAD_ONE" "$UPDATED_ONE"
}

set_pr_view() {
  GH_PR_VIEW="$(jq -cn --arg head "$1" --arg updated "$2" '{headRefOid: $head, updatedAt: $updated}')"
  export GH_PR_VIEW
}

# serve_prs <number:branch:head:updated> ...: the open pull request list.
serve_prs() {
  local entry number branch head updated out=""
  for entry in "$@"; do
    # The updated time holds colons, so split from the left three times only.
    IFS=: read -r number branch head updated <<<"$entry"
    out="$out$number\t$branch\t$head\t$updated\n"
  done
  GH_PRS="$out"
  export GH_PRS
}

# give_up <session> [branch] [pr]: the writer, as that session.
give_up() {
  run --separate-stderr env CLAUDE_CODE_SESSION_ID="$1" bash "$WRITER" --pr "${3:-41}" --branch "${2:-feat/x}" --root "$WORK"
}

# pick_as <session>: the picker, as that session.
pick_as() {
  run --separate-stderr env CLAUDE_CODE_SESSION_ID="$1" bash "$NEXT" pick --root "$WORK"
}

# record_as <session>: the writer must succeed.
record_as() {
  give_up "$1"
  [ "$status" -eq 0 ] || { echo "writer status $status: $stderr"; return 1; }
}

@test "pick skips a pull request this session gave up on, with the skip line and skipped entry, before the parked check, and offers the next pull request or tier" {
  serve_prs "41:feat/x:$HEAD_ONE:$UPDATED_ONE"
  record_as "$SESSION_ONE"

  pick_as "$SESSION_ONE"
  [ "$status" -eq 0 ] || { echo "status $status: $stderr"; return 1; }
  [ "$(jq -r '.job' <<<"$output")" = backlog ] || { echo "$output"; return 1; }
  [ "$(jq -r --arg reason "$REASON" '.skipped | map(select(.item == "pr #41" and .reason == $reason)) | length' <<<"$output")" = 1 ] || { echo "$output"; return 1; }
  grep -qxF "gaia-next: skipped pr #41: $REASON" <<<"$stderr" || { echo "$stderr"; return 1; }

  serve_prs "41:feat/x:$HEAD_ONE:$UPDATED_ONE" "42:feat/y:def0000:$UPDATED_ONE"
  pick_as "$SESSION_ONE"
  [ "$(jq -c '{job, pr, branch}' <<<"$output")" = '{"job":"pr","pr":42,"branch":"feat/y"}' ] || { echo "$output"; return 1; }

  # Given up and parked: the give-up line prints once and no parked line for it.
  serve_prs "41:feat/x:$HEAD_ONE:$UPDATED_ONE"
  mkdir -p "$WORK/.gaia/local/protected"
  printf '%s\n' '{"enabled": true, "expires_at": "2099-01-01T00:00:00Z", "may_merge": false}' >"$WORK/.gaia/local/protected/autonomy.json"
  jq -n --arg head "$(git -C "$WORK" rev-parse refs/heads/feat/x)" \
    '{schema: 1, reason: "audit-checkpoint", branch: "feat/x", pr: 41, head: $head, parked_at: "2026-01-01T00:00:00Z"}' \
    >"$(dirname "$RECORD")/$(jq -r .marker_file "$REPO_ROOT/.gaia/autonomy-park-reasons.json")"
  pick_as "$SESSION_ONE"
  [ "$(jq -r '.job' <<<"$output")" = backlog ] || { echo "$output"; return 1; }
  [ "$(grep -c 'skipped pr #41' <<<"$stderr")" = 1 ] || { echo "$stderr"; return 1; }
  grep -qF "skipped pr #41: $REASON" <<<"$stderr" || { echo "$stderr"; return 1; }
}

@test "a new head on the pull request releases the give-up skip, whether the push came from this clone or elsewhere" {
  record_as "$SESSION_ONE"
  serve_prs "41:feat/x:def5678:$UPDATED_ONE"
  pick_as "$SESSION_ONE"
  [ "$(jq -c '{job, pr, branch}' <<<"$output")" = '{"job":"pr","pr":41,"branch":"feat/x"}' ] || { echo "$output"; return 1; }
  [ "$(jq -r '.skipped | length' <<<"$output")" = 0 ] || { echo "$output"; return 1; }
}

@test "new activity on the pull request releases the give-up skip" {
  record_as "$SESSION_ONE"
  serve_prs "41:feat/x:$HEAD_ONE:2026-12-01T09:15:00Z"
  pick_as "$SESSION_ONE"
  [ "$(jq -c '{job, pr, branch}' <<<"$output")" = '{"job":"pr","pr":41,"branch":"feat/x"}' ] || { echo "$output"; return 1; }
  [ "$(jq -r '.skipped | length' <<<"$output")" = 0 ] || { echo "$output"; return 1; }
}

@test "another session's pick offers a pull request this session gave up on" {
  record_as "$SESSION_ONE"
  serve_prs "41:feat/x:$HEAD_ONE:$UPDATED_ONE"
  pick_as "$SESSION_THREE"
  [ "$(jq -c '{job, pr, branch}' <<<"$output")" = '{"job":"pr","pr":41,"branch":"feat/x"}' ] || { echo "$output"; return 1; }
}

@test "a pull request recorded as waiting for a review is skipped by every session, until its head or its updated time moves" {
  serve_prs "41:feat/x:$HEAD_ONE:$UPDATED_ONE"
  run --separate-stderr env CLAUDE_CODE_SESSION_ID="$SESSION_ONE" bash "$WRITER" --pr 41 --branch feat/x --every-session --root "$WORK"
  [ "$status" -eq 0 ] || { echo "writer status $status: $stderr"; return 1; }
  grep -qxF 'gaia-next-give-up: recorded pr #41 on feat/x for every session' <<<"$output" || return 1

  local session moved
  for session in "$SESSION_ONE" "$SESSION_THREE" ''; do
    pick_as "$session"
    [ "$(jq -r '.job' <<<"$output")" = backlog ] || { echo "session '$session': $output"; return 1; }
    grep -qxF "gaia-next: skipped pr #41: $GAIA_NEXT_REVIEW_WAIT_REASON" <<<"$stderr" || { echo "$stderr"; return 1; }
  done

  for moved in "def5678:$UPDATED_ONE" "$HEAD_ONE:2026-12-01T09:15:00Z"; do
    serve_prs "41:feat/x:$moved"
    offered_as "$SESSION_THREE" || return 1
  done
}

@test "a pull request that is already approved is not recorded as waiting for a review" {
  GH_PR_VIEW="$(jq -c '. + {reviewDecision: "APPROVED"}' <<<"$GH_PR_VIEW")"
  serve_prs "41:feat/x:$HEAD_ONE:$UPDATED_ONE"
  run --separate-stderr env CLAUDE_CODE_SESSION_ID="$SESSION_ONE" bash "$WRITER" --pr 41 --branch feat/x --every-session --root "$WORK"
  [ "$status" -eq 0 ] || { echo "writer status $status: $stderr"; return 1; }
  offered_as "$SESSION_THREE"
}

@test "a review wait with withheld comments is skipped by every unattended session and offered to an attended one" {
  serve_prs "41:feat/x:$HEAD_ONE:$UPDATED_ONE"
  run --separate-stderr env CLAUDE_CODE_SESSION_ID="$SESSION_ONE" bash "$WRITER" --pr 41 --branch feat/x --every-unattended-session --seen-head "$HEAD_ONE" --seen-updated-at "$UPDATED_ONE" --root "$WORK"
  [ "$status" -eq 0 ] || { echo "writer status $status: $stderr"; return 1; }
  grep -qxF 'gaia-next-give-up: recorded pr #41 on feat/x for every unattended session' <<<"$output" || return 1

  offered_as "$SESSION_THREE" || return 1
  # The session that wrote the record is attended here, so it is offered too.
  offered_as "$SESSION_ONE" || return 1

  mkdir -p "$WORK/.gaia/local/protected"
  printf '%s\n' '{"enabled": true, "expires_at": "2099-01-01T00:00:00Z", "may_merge": false}' >"$WORK/.gaia/local/protected/autonomy.json"
  pick_as "$SESSION_THREE"
  [ "$(jq -r '.job' <<<"$output")" = backlog ] || { echo "$output $stderr"; return 1; }
  grep -qxF "gaia-next: skipped pr #41: $GAIA_NEXT_REVIEW_WAIT_REASON" <<<"$stderr" || { echo "$stderr"; return 1; }

  GH_PRS_JSON="$(jq -cn --arg head "$HEAD_ONE" --arg updated "$UPDATED_ONE" \
    '[{number: 41, headRefName: "feat/x", headRefOid: $head, updatedAt: $updated, mergeable: "CONFLICTING"}]')"
  export GH_PRS_JSON
  offered_as "$SESSION_THREE"
}

@test "an approved pull request is not recorded by a review wait that withheld comments, and a plain give-up still records it" {
  GH_PR_VIEW="$(jq -c '. + {reviewDecision: "APPROVED"}' <<<"$GH_PR_VIEW")"
  run --separate-stderr env CLAUDE_CODE_SESSION_ID="$SESSION_ONE" bash "$WRITER" --pr 41 --branch feat/x --seen-head "$HEAD_ONE" --seen-updated-at "$UPDATED_ONE" --root "$WORK"
  [ "$status" -eq 0 ] || { echo "writer status $status: $stderr"; return 1; }
  [ ! -e "$RECORD" ] || { cat "$RECORD"; return 1; }

  record_as "$SESSION_ONE"
  [ -f "$RECORD" ]
}

@test "activity posted after the run read the pull request releases a record written with the values it saw" {
  # The writer's own read is already past the review; the run saw the earlier time.
  set_pr_view "$HEAD_ONE" 2026-12-01T09:15:00Z
  serve_prs "41:feat/x:$HEAD_ONE:2026-12-01T09:15:00Z"
  run --separate-stderr env CLAUDE_CODE_SESSION_ID="$SESSION_ONE" bash "$WRITER" --pr 41 --branch feat/x --every-session --seen-head "$HEAD_ONE" --seen-updated-at "$UPDATED_ONE" --root "$WORK"
  [ "$status" -eq 0 ] || { echo "writer status $status: $stderr"; return 1; }
  offered_as "$SESSION_THREE"
}

@test "a merge conflict releases the every-session record and not this session's own give-up" {
  # serve_mergeable <mergeable>: pull request 41 as gh reports it.
  serve_mergeable() {
    GH_PRS_JSON="$(jq -cn --arg head "$HEAD_ONE" --arg updated "$UPDATED_ONE" --arg mergeable "$1" \
      '[{number: 41, headRefName: "feat/x", headRefOid: $head, updatedAt: $updated, mergeable: $mergeable}]')"
    export GH_PRS_JSON
  }
  run --separate-stderr env CLAUDE_CODE_SESSION_ID="$SESSION_ONE" bash "$WRITER" --pr 41 --branch feat/x --every-session --root "$WORK"
  [ "$status" -eq 0 ] || { echo "writer status $status: $stderr"; return 1; }

  local mergeable session
  for mergeable in MERGEABLE UNKNOWN; do
    serve_mergeable "$mergeable"
    pick_as "$SESSION_THREE"
    [ "$(jq -r '.job' <<<"$output")" = backlog ] || { echo "$mergeable: $output"; return 1; }
    grep -qxF "gaia-next: skipped pr #41: $GAIA_NEXT_REVIEW_WAIT_REASON" <<<"$stderr" || { echo "$stderr"; return 1; }
  done

  serve_mergeable CONFLICTING
  for session in "$SESSION_ONE" "$SESSION_THREE"; do
    offered_as "$session" || return 1
  done

  record_as "$SESSION_ONE"
  pick_as "$SESSION_ONE"
  grep -qxF "gaia-next: skipped pr #41: $REASON" <<<"$stderr" || { echo "$output $stderr"; return 1; }
}

@test "a cleared record offers the pull request again, and clearing needs no record" {
  local attempt
  serve_prs "41:feat/x:$HEAD_ONE:$UPDATED_ONE"
  record_as "$SESSION_ONE"
  for attempt in first second; do
    run --separate-stderr env CLAUDE_CODE_SESSION_ID="$SESSION_ONE" bash "$WRITER" --pr 41 --branch feat/x --clear --root "$WORK"
    [ "$status" -eq 0 ] || { echo "$attempt: status $status: $stderr"; return 1; }
    offered_as "$SESSION_ONE" || return 1
  done
}

# offered_as <session>: asserts pull request 41 is the job.
offered_as() {
  pick_as "$1"
  [ "$status" -eq 0 ] || { echo "status $status: $stderr"; return 1; }
  [ "$(jq -c '{job, pr, branch}' <<<"$output")" = '{"job":"pr","pr":41,"branch":"feat/x"}' ] || { echo "$output $stderr"; return 1; }
}

@test "every unknown in the give-up check offers the pull request" {
  serve_prs "41:feat/x:$HEAD_ONE:$UPDATED_ONE"
  record_as "$SESSION_ONE"
  local good
  good="$(cat "$RECORD")"

  # No session id.
  run --separate-stderr env -u CLAUDE_CODE_SESSION_ID bash "$NEXT" pick --root "$WORK"
  [ "$(jq -c '{job, pr}' <<<"$output")" = '{"job":"pr","pr":41}' ] || { echo "$output"; return 1; }

  # A record that is not JSON.
  printf 'not json' >"$RECORD"
  offered_as "$SESSION_ONE" || return 1

  # A record the user cannot read.
  printf '%s' "$good" >"$RECORD"
  chmod 000 "$RECORD"
  if [ ! -r "$RECORD" ]; then
    offered_as "$SESSION_ONE" || { chmod 600 "$RECORD"; return 1; }
  fi
  chmod 600 "$RECORD"

  # A record missing or holding an empty field.
  local field
  for field in session_id head updated_at; do
    jq --arg field "$field" 'del(.[$field])' <<<"$good" >"$RECORD"
    offered_as "$SESSION_ONE" || return 1
    jq --arg field "$field" '.[$field] = ""' <<<"$good" >"$RECORD"
    offered_as "$SESSION_ONE" || return 1
  done

  # No record.
  rm -f "$RECORD"
  offered_as "$SESSION_ONE" || return 1

  # A served row with no updatedAt, then no headRefOid.
  printf '%s' "$good" >"$RECORD"
  serve_prs "41:feat/x:$HEAD_ONE:"
  offered_as "$SESSION_ONE" || return 1
  serve_prs "41:feat/x::$UPDATED_ONE"
  offered_as "$SESSION_ONE" || return 1

  # A branch git accepts and the run-folder key refuses.
  mkdir -p "$WORK/.gaia/local/runs"
  serve_prs "41:feat/x@y:$HEAD_ONE:$UPDATED_ONE"
  pick_as "$SESSION_ONE"
  [ "$(jq -c '{job, pr, branch}' <<<"$output")" = '{"job":"pr","pr":41,"branch":"feat/x@y"}' ] || { echo "$output"; return 1; }
}

@test "the give-up writer records the session, head and updated time it reads itself, and the last writer wins" {
  record_as "$SESSION_ONE"
  [ "$(jq -r '[.schema, .session_id, .branch, (.pr | type), .pr, .head, .updated_at, (.recorded_at | test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z$") | tostring)] | join(" ")' "$RECORD")" \
    = "1 $SESSION_ONE feat/x number 41 $HEAD_ONE $UPDATED_ONE true" ] || { cat "$RECORD"; return 1; }
  grep -qxF 'gaia-next-give-up: recorded pr #41 on feat/x for this session' <<<"$output" || { echo "$output"; return 1; }
  CLAUDE_CODE_SESSION_ID="$SESSION_ONE" gaia_next_give_up_skip "$WORK" feat/x "$HEAD_ONE" "$UPDATED_ONE" || return 1

  # From a linked worktree the record still lands in the main checkout.
  rm -f "$RECORD"
  git -C "$WORK" worktree add -q "$BATS_TEST_TMPDIR/linked" feat/y
  run --separate-stderr env CLAUDE_CODE_SESSION_ID="$SESSION_ONE" bash "$WRITER" --pr 41 --branch feat/x --root "$BATS_TEST_TMPDIR/linked"
  [ "$status" -eq 0 ] || { echo "status $status: $stderr"; return 1; }
  [ -f "$RECORD" ] || return 1

  record_as "$SESSION_TWO"
  [ "$(jq -r '.session_id' "$RECORD")" = "$SESSION_TWO" ] || return 1
  run env CLAUDE_CODE_SESSION_ID="$SESSION_ONE" bash -c '. "$1"; gaia_next_give_up_skip "$2" feat/x "$3" "$4"' _ \
    "$REPO_ROOT/.gaia/scripts/gaia-next-give-up-lib.sh" "$WORK" "$HEAD_ONE" "$UPDATED_ONE"
  [ "$status" -eq 1 ] || { echo "status $status"; return 1; }
}

@test "the give-up writer refuses without a session id or with an unkeyable branch, and a failed read leaves an earlier record as it was" {
  local runs="$WORK/.gaia/local/runs" before
  run --separate-stderr env -u CLAUDE_CODE_SESSION_ID bash "$WRITER" --pr 41 --branch feat/x --root "$WORK"
  [ "$status" -eq 2 ] || { echo "status $status"; return 1; }
  [ "$(printf '%s' "$stderr" | grep -c '^gaia-next-give-up: ')" = 1 ] || { echo "$stderr"; return 1; }
  [ ! -e "$runs" ] || { find "$runs"; return 1; }

  local bad
  for bad in 'feat/../x' '/feat/x' 'feat/x/'; do
    give_up "$SESSION_ONE" "$bad"
    [ "$status" -eq 2 ] || { echo "$bad status $status"; return 1; }
    [ "$(printf '%s' "$stderr" | grep -c '^gaia-next-give-up: ')" = 1 ] || { echo "$stderr"; return 1; }
  done
  [ ! -e "$runs" ] || { find "$runs"; return 1; }

  record_as "$SESSION_ONE"
  before="$(cat "$RECORD")"
  GH_PR_VIEW_FAIL=1 give_up "$SESSION_TWO"
  [ "$status" -eq 1 ] || { echo "status $status"; return 1; }
  [ "$(printf '%s' "$stderr" | grep -c '^gaia-next-give-up: ')" = 1 ] || { echo "$stderr"; return 1; }
  [ "$(cat "$RECORD")" = "$before" ] || return 1

  GH_PR_VIEW='{"headRefOid":"","updatedAt":"2026-12-01T10:00:00Z"}' give_up "$SESSION_TWO"
  [ "$status" -eq 1 ] || { echo "status $status"; return 1; }
  [ "$(cat "$RECORD")" = "$before" ] || return 1
  GH_PR_VIEW='{"headRefOid":"abc1234"}' give_up "$SESSION_TWO"
  [ "$status" -eq 1 ] || { echo "status $status"; return 1; }
  [ "$(cat "$RECORD")" = "$before" ] || return 1
}
