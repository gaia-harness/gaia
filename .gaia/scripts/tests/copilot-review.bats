#!/usr/bin/env bats
# Tests for .gaia/scripts/copilot-review.sh, run from a copy in a fixture
# checkout whose .gaia/project.json each test controls. GitHub is a `gh` stub
# that answers from files and logs every call, so a test can assert what was
# asked of GitHub and what was not. A wait costs no time: `--interval 0`.

setup() {
  REPO_ROOT="$(cd "$(dirname "$BATS_TEST_FILENAME")/../../.." && pwd)"
  CHECKOUT="$BATS_TEST_TMPDIR/checkout"
  STUB_DIRECTORY="$BATS_TEST_TMPDIR/stub"
  mkdir -p "$CHECKOUT/.gaia/scripts" "$STUB_DIRECTORY/bin"
  cp "$REPO_ROOT/.gaia/scripts/copilot-review.sh" "$REPO_ROOT/.gaia/scripts/machine-local-ref-lib.sh" "$CHECKOUT/.gaia/scripts/"
  REVIEW="$CHECKOUT/.gaia/scripts/copilot-review.sh"
  set_config '{"version":1,"copilot_review":true}'
  git -C "$CHECKOUT" init -q
  git -C "$CHECKOUT" -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m first
  COMMIT="$(git -C "$CHECKOUT" rev-parse HEAD)"

  cat >"$STUB_DIRECTORY/bin/gh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" | tr '\n' ' ' >>"$STUB_DIRECTORY/calls.log"
printf '\n' >>"$STUB_DIRECTORY/calls.log"
case "$*" in
  *resolveReviewThread*) exit "$(cat "$STUB_DIRECTORY/resolve-exit" 2>/dev/null || echo 0)" ;;
  *REVIEW_REQUESTED_EVENT*)
    # The state after the request, once there is one.
    if [ -f "$STUB_DIRECTORY/asked" ] && [ -f "$STUB_DIRECTORY/state-after.json" ]; then
      cat "$STUB_DIRECTORY/state-after.json"
    else
      cat "$STUB_DIRECTORY/state.json"
    fi
    ;;
  *reviewed-by:*) cat "$STUB_DIRECTORY/rate.json" ;;
  *reviewThreads*) cat "$STUB_DIRECTORY/threads.json" ;;
  *copilot-code-review*)
    touch "$STUB_DIRECTORY/asked"
    [ ! -f "$STUB_DIRECTORY/refusal.json" ] || {
      cat "$STUB_DIRECTORY/refusal.json"
      cat "$STUB_DIRECTORY/refusal.txt" >&2
      exit 1
    }
    echo '{"state":"PENDING"}'
    ;;
  *replies*) ;;
  *nameWithOwner*) echo owner/repo ;;
  *) exit 1 ;;
esac
EOF
  chmod +x "$STUB_DIRECTORY/bin/gh"
  touch "$STUB_DIRECTORY/calls.log"
  export STUB_DIRECTORY
  PATH="$STUB_DIRECTORY/bin:$PATH"
}

set_config() { printf '%s\n' "$1" >"$CHECKOUT/.gaia/project.json"; }

calls() { grep -cF -- "$1" "$STUB_DIRECTORY/calls.log" || true; }

# state_json <file> <requested-seconds-ago|none> [<review-body> <comment-count>]
# The review landed REVIEW_AGE_SECONDS ago (default: now), so it answers any
# request made before that.
state_json() {
  jq -n --argjson review_age "${REVIEW_AGE_SECONDS:-0}" --arg requested "$2" --arg body "${3-}" --argjson comments "${4:-0}" --argjson has_review "$([ $# -ge 3 ] && echo true || echo false)" '
    {data: {repository: {pullRequest: {
      state: "OPEN",
      timelineItems: {nodes: (if $requested == "none" then [] else
        [{createdAt: (now - ($requested | tonumber) | floor | todate), requestedReviewer: {login: "copilot-pull-request-reviewer"}}] end)},
      reviews: {nodes: (if $has_review then
        [{isCopilotCodeReview: true, submittedAt: (now - $review_age | floor | todate), body: $body, comments: {totalCount: $comments}}] else [] end)}
    }}}}' >"$STUB_DIRECTORY/$1"
}

# thread <comment-id> <is-copilot> <is-resolved> [<reply-body> <reply-association>]
thread() {
  jq -nc --argjson id "$1" --argjson copilot "$2" --argjson resolved "$3" --arg reply "${4-}" --arg association "${5-}" '
    {id: "thread-\($id)", isResolved: $resolved, comments: {nodes: ([
      {databaseId: $id, isCopilotCodeReview: $copilot, copilotCodeReviewSeverity: "HIGH", path: "a.ts", line: 3, originalLine: 3,
       url: "u", body: "claim \($id)", viewerDidAuthor: false, authorAssociation: "NONE"}]
      + (if $reply == "" then [] else [{isCopilotCodeReview: false, body: $reply, viewerDidAuthor: false, authorAssociation: $association}] end))}}'
}

threads_json() {
  printf '%s\n' "$@" | jq -s '[{data: {repository: {pullRequest: {reviewThreads: {nodes: .}}}}}]' >"$STUB_DIRECTORY/threads.json"
}

mark() { printf '<!-- gaia-copilot-answer: %s -->\ntext' "$1"; }

@test "without copilot_review true, run and open print OFF and call GitHub for nothing" {
  local config subcommand
  for config in '{"version":1}' '{"version":1,"copilot_review":false}' '{"version":1,"copilot_review":"true"}' 'not json'; do
    set_config "$config"
    for subcommand in run open; do
      run bash "$REVIEW" "$subcommand" --pr 12 --interval 0
      [ "$status" -eq 0 ] || return 1
      [ "$output" = OFF ] || return 1
    done
  done
  [ ! -s "$STUB_DIRECTORY/calls.log" ] || return 1
}

@test "run asks once, names no effort level, and reports the review" {
  state_json state.json none
  state_json state-after.json 60 '<!-- ccr-overview-v2 --> ### Changes recommended' 3
  run bash "$REVIEW" run --pr 12 --interval 0
  [ "$status" -eq 0 ] || return 1
  [ "$output" = "REVIEWED 3" ] || return 1
  [ "$(calls pulls/12/copilot-code-review)" -eq 1 ] || return 1
  [ "$(calls review_effort)" -eq 0 ] || return 1

  # GitHub does not show the request yet.
  rm "$STUB_DIRECTORY/asked" "$STUB_DIRECTORY/state-after.json"
  : >"$STUB_DIRECTORY/calls.log"
  run bash "$REVIEW" run --pr 12 --interval 0 --attempts 3
  [ "$status" -eq 3 ] || return 1
  [ "$(calls pulls/12/copilot-code-review)" -eq 1 ] || return 1
}

@test "run waits when a person asked again after a review that failed" {
  REVIEW_AGE_SECONDS=120 state_json state.json 60 'Copilot encountered an error and was unable to review this pull request.' 0
  run bash "$REVIEW" run --pr 12 --interval 0 --attempts 2
  [ "$output" = "NO_REVIEW nothing arrived within 15 minutes" ] || return 1
  [ "$(calls REVIEW_REQUESTED_EVENT)" -eq 2 ] || return 1
  [ "$(calls pulls/12/copilot-code-review)" -eq 0 ] || return 1
}

@test "run asks nothing when Copilot already reviewed or was already asked" {
  state_json state.json 86400 '<!-- ccr-overview-v2 --> ### Approval recommended' 0
  run bash "$REVIEW" run --pr 12 --interval 0
  [ "$output" = "REVIEWED 0" ] || return 1

  state_json state.json 60
  run bash "$REVIEW" run --pr 12 --interval 0 --attempts 3
  [ "$status" -eq 3 ] || return 1
  [ "$output" = "NO_REVIEW nothing arrived within 15 minutes" ] || return 1
  [ "$(calls REVIEW_REQUESTED_EVENT)" -eq 4 ] || return 1

  # Asked in an earlier session and never answered: no new wait.
  state_json state.json 3600
  run bash "$REVIEW" run --pr 12 --interval 0 --attempts 3
  [ "$status" -eq 3 ] || return 1
  [ "$(calls REVIEW_REQUESTED_EVENT)" -eq 5 ] || return 1
  [ "$(calls pulls/12/copilot-code-review)" -eq 0 ] || return 1

  # An overview with no mark that opens with a level-two heading.
  state_json state.json 86400 '## Pull request overview' 0
  run bash "$REVIEW" run --pr 12 --interval 0
  [ "$output" = "REVIEWED 0" ] || return 1
}

# bats test_tags=protected
@test "a review that says it could not review is NO_REVIEW, never REVIEWED" {
  local body
  for body in \
    'Copilot was unable to review this pull request because the user who requested the review has insufficient remaining quota. Try requesting a review at a lower effort level.' \
    'Copilot encountered an error and was unable to review this pull request. You can try again by re-requesting a review.' \
    "Copilot wasn't able to review any files in this pull request." \
    'Some text GitHub has not used yet.'; do
    state_json state.json 60 "$body" 0
    run bash "$REVIEW" run --pr 12 --interval 0
    [ "$status" -eq 3 ] || return 1
    [[ "$output" == "NO_REVIEW "* ]] || return 1
  done
  state_json state.json 60 'Copilot was unable to review this pull request because the user who requested the review has insufficient remaining quota. Try again.' 0
  run bash "$REVIEW" run --pr 12 --interval 0
  [ "$output" = "NO_REVIEW the user who requested the review has insufficient remaining quota." ] || return 1
}

@test "run asks nothing on a closed pull request, or when GitHub cannot be read" {
  state_json state.json none
  jq '.data.repository.pullRequest.state = "CLOSED"' "$STUB_DIRECTORY/state.json" >"$STUB_DIRECTORY/closed.json"
  mv "$STUB_DIRECTORY/closed.json" "$STUB_DIRECTORY/state.json"
  run bash "$REVIEW" run --pr 12 --interval 0
  [ "$status" -eq 3 ] || return 1
  [ "$output" = "NO_REVIEW the pull request is not open" ] || return 1

  echo 'not json' >"$STUB_DIRECTORY/state.json"
  run bash "$REVIEW" run --pr 12 --interval 0 --attempts 2
  [ "$status" -eq 3 ] || return 1
  [ "$output" = "NO_REVIEW GitHub could not be read" ] || return 1
  [ "$(calls pulls/12/copilot-code-review)" -eq 0 ] || return 1
}

@test "a 409 waits for the review that is on its way; another refusal is NO_REVIEW with GitHub's reason" {
  state_json state.json none
  state_json state-after.json 60 '<!-- ccr-overview-v2 -->' 1
  echo '{"message":"already pending"}' >"$STUB_DIRECTORY/refusal.json"
  echo 'gh: already pending (HTTP 409)' >"$STUB_DIRECTORY/refusal.txt"
  run bash "$REVIEW" run --pr 12 --interval 0
  [ "$output" = "REVIEWED 1" ] || return 1

  rm "$STUB_DIRECTORY/asked"
  echo '{"message":"Validation failed","failure_reason":"NO_QUOTA"}' >"$STUB_DIRECTORY/refusal.json"
  echo 'gh: Validation failed (HTTP 422)' >"$STUB_DIRECTORY/refusal.txt"
  run bash "$REVIEW" run --pr 12 --interval 0
  [ "$status" -eq 3 ] || return 1
  [ "$output" = "NO_REVIEW Validation failed NO_QUOTA" ] || return 1
}

@test "open lists only Copilot's unresolved comments without a trusted answer mark" {
  threads_json "$(thread 1 true false)" "$(thread 2 true false "$(mark kept)" MEMBER)" "$(thread 3 true false "$(mark fixed)" NONE)" \
    "$(thread 4 true true)" "$(thread 5 false false)" "$(thread 6 true false 'a remark' OWNER)"
  run bash "$REVIEW" open --pr 12
  [ "$status" -eq 0 ] || return 1
  [ "${lines[0]}" = "OPEN 3" ] || return 1
  [ "$(printf '%s\n' "${lines[@]:1}" | jq -c 'map(.id)')" = "[1,3,6]" ] || return 1
}

@test "answer replies with the outcome's text and resolves the thread" {
  local expected options
  threads_json "$(thread 7 true false)"
  while IFS='|' read -r options expected; do
    : >"$STUB_DIRECTORY/calls.log"
    eval "run bash \"\$REVIEW\" answer --pr 12 --comment 7 $options"
    [ "$status" -eq 0 ] || return 1
    [ "$(calls "pulls/12/comments/7/replies -f body=$expected")" -eq 1 ] || return 1
    [ "$(calls resolveReviewThread)" -eq 1 ] || return 1
  done <<EOF
--outcome fixed --commit $COMMIT|<!-- gaia-copilot-answer: fixed --> Fixed in $COMMIT.
--outcome filed --issue 34|<!-- gaia-copilot-answer: filed --> Right, but not part of this change: #34.
--outcome kept --reason 'it cannot happen'|<!-- gaia-copilot-answer: kept --> Right, but not changed: it cannot happen
--outcome wrong --reason 'line 9 checks it'|<!-- gaia-copilot-answer: wrong --> Not changed: line 9 checks it
EOF
}

# bats test_tags=protected
@test "an answer to a security comment says nothing of a defect that is still there" {
  local outcome
  threads_json "$(thread 7 true false)"
  for outcome in kept wrong; do
    : >"$STUB_DIRECTORY/calls.log"
    run bash "$REVIEW" answer --pr 12 --comment 7 --outcome "$outcome" --reason 'the token leaks' --security
    [ "$status" -eq 0 ] || return 1
    [ "$(calls 'body=<!-- gaia-copilot-answer: checked --> Checked.')" -eq 1 ] || return 1
    [ "$(calls 'token leaks')" -eq 0 ] || return 1
  done
  : >"$STUB_DIRECTORY/calls.log"
  run bash "$REVIEW" answer --pr 12 --comment 7 --outcome filed --issue 34 --security
  [ "$status" -eq 2 ] || return 1
  [ ! -s "$STUB_DIRECTORY/calls.log" ] || return 1
}

# bats test_tags=protected
@test "a reply that names a machine-local reference is refused before GitHub is called" {
  run bash "$REVIEW" answer --pr 12 --comment 7 --outcome kept --reason "SPEC-$((100 + 41)) says so"
  [ "$status" -eq 2 ] || return 1
  [ ! -s "$STUB_DIRECTORY/calls.log" ] || return 1
}

@test "answering twice posts nothing new, and finishes a thread that was not resolved" {
  threads_json "$(thread 7 true false)"
  echo 1 >"$STUB_DIRECTORY/resolve-exit"
  run bash "$REVIEW" answer --pr 12 --comment 7 --outcome kept --reason 'it cannot happen'
  [ "$status" -eq 1 ] || return 1

  rm "$STUB_DIRECTORY/resolve-exit"
  : >"$STUB_DIRECTORY/calls.log"
  threads_json "$(thread 7 true false "$(mark kept)" OWNER)"
  run bash "$REVIEW" answer --pr 12 --comment 7 --outcome kept --reason 'it cannot happen'
  [ "$status" -eq 0 ] || return 1
  [ "$(calls /replies)" -eq 0 ] || return 1
  [ "$(calls resolveReviewThread)" -eq 1 ] || return 1
}

@test "rate counts the trusted answers and both shares" {
  jq -s '[{data: {search: {issueCount: 2, nodes: [{number: 1, reviewThreads: {totalCount: 4, nodes: .[0:4]}}, {number: 2, reviewThreads: {totalCount: 101, nodes: .[4:]}}]}}}]' \
    >"$STUB_DIRECTORY/rate.json" <<EOF
$(thread 1 true true "$(mark fixed)" OWNER)
$(thread 2 true true "$(mark filed)" MEMBER)
$(thread 3 true true "$(mark kept)" COLLABORATOR)
$(thread 4 true true "$(mark wrong)" OWNER)
$(thread 5 true true "$(mark checked)" OWNER)
$(thread 6 true false "$(mark fixed)" NONE)
$(thread 7 false false)
EOF
  run bash "$REVIEW" rate
  [ "$status" -eq 0 ] || return 1
  [ "$output" = "Copilot responded on 2 pull requests and made 6 comments.
fixed 1, filed 1, kept 1, wrong 1
Right: 75%. Led to a change or an issue: 50%.
Security comments not counted above: 1
Without an answer: 1
Pull request #2 has more review threads than were read, so its comments may be missing from the counts." ] || return 1
}

@test "--help prints the whole header's usage from a relative path" {
  cd "$CHECKOUT" || return 1
  run bash .gaia/scripts/copilot-review.sh --help
  [ "$status" -eq 0 ] || return 1
  [[ "${lines[0]}" == "The opt-in GitHub Copilot review"* ]] || return 1
  [[ "${lines[${#lines[@]} - 1]}" == *"3 NO_REVIEW." ]] || return 1
}
