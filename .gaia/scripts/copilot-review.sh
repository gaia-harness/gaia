#!/usr/bin/env bash
# The opt-in GitHub Copilot review of a pull request, before its first audit.
# How Claude judges the comments: .claude/skills/gaia/references/copilot-review.md.
#
#   copilot-review.sh run    --pr <n> [--attempts <n>] [--interval <seconds>]
#   copilot-review.sh open   --pr <n>
#   copilot-review.sh answer --pr <n> --comment <id> --outcome <outcome>
#                            [--commit <sha>] [--issue <n>] [--reason <text>] [--security]
#   copilot-review.sh rate
#
# `run` asks for one review and waits for it. It prints OFF, REVIEWED <comments>
# or NO_REVIEW <reason>. It asks nothing when the pull request already has a
# Copilot review or request, whoever made it, because each review costs money.
# `open` prints OPEN <count>, then a JSON array of the unresolved Copilot comments
# without a recorded answer. Both print OFF and call nothing unless `copilot_review` is
# true in .gaia/project.json of the checkout that holds this script.
# `answer` replies to one comment and resolves its thread. On a comment that has
# an answer it only resolves. `rate` counts the answers in the repository.
#
# The answers are the record: each starts with a hidden mark that names its
# outcome, and `open` and `rate` read only marks by the repository's owner, members
# and collaborators, and your own. A security comment that was not fixed is marked `checked`, which
# does not say whether it was right, because anyone can read the mark.
#
# The request names no effort level, so GitHub picks it: a level in the person's
# own Copilot settings comes before the repository's.
#
# Exit: 0 done (OFF and REVIEWED included), 1 GitHub refused or could not be
# read, 2 usage, 3 NO_REVIEW.
#
# Bash 3.2 compatible. The jq and GraphQL texts are single-quoted so their `$`
# reach jq and GitHub.
# shellcheck disable=SC2016
set -uo pipefail

PROGRAM_NAME="copilot-review"
SCRIPT_DIRECTORY="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_CONFIG="$SCRIPT_DIRECTORY/../project.json"
# gh and git take the repository of the checkout that holds this script.
cd "$SCRIPT_DIRECTORY" || exit 1
API_VERSION_HEADER="X-GitHub-Api-Version: 2026-03-10"
# A review request older than this gets no more waiting.
MAXIMUM_WAIT_SECONDS=900
DEFAULT_INTERVAL=30
# One read at the start, then one after each interval.
DEFAULT_ATTEMPTS=$((MAXIMUM_WAIT_SECONDS / DEFAULT_INTERVAL + 1))

# `reviews(author:)` matches a bot only with the `[bot]` suffix, while `login`
# and the request event leave it out.
REVIEW_QUERY='query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){state
  timelineItems(last:100,itemTypes:[REVIEW_REQUESTED_EVENT]){nodes{... on ReviewRequestedEvent{createdAt requestedReviewer{... on Bot{login}}}}}
  reviews(last:100,author:"copilot-pull-request-reviewer[bot]"){nodes{isCopilotCodeReview submittedAt body comments{totalCount}}}}}}'

THREADS_QUERY='query($owner:String!,$name:String!,$number:Int!,$endCursor:String){repository(owner:$owner,name:$name){pullRequest(number:$number){
  reviewThreads(first:100,after:$endCursor){pageInfo{hasNextPage endCursor} nodes{id isResolved
    comments(first:100){nodes{databaseId isCopilotCodeReview copilotCodeReviewSeverity path line originalLine url body viewerDidAuthor authorAssociation}}}}}}}'

RATE_QUERY='query($search:String!,$endCursor:String){search(query:$search,type:ISSUE,first:25,after:$endCursor){issueCount pageInfo{hasNextPage endCursor}
  nodes{... on PullRequest{number reviewThreads(first:100){totalCount nodes{
    comments(first:20){nodes{isCopilotCodeReview body viewerDidAuthor authorAssociation}}}}}}}}'

# The outcome a thread's comments record, or null. Only the first comment of a
# thread can be Copilot's own.
ANSWER_FILTER='def answer:
  [.comments.nodes[1:][]
    | select(.viewerDidAuthor or (.authorAssociation | IN("OWNER", "MEMBER", "COLLABORATOR")))
    | .body | capture("^<!-- gaia-copilot-answer: (?<outcome>[a-z]+) -->") | .outcome]
  | first // null;
def is_copilot: (.comments.nodes[0].isCopilotCodeReview // false);'

# pending: Copilot owes an answer to the newest request. age: seconds since it.
# A review that says it could not review is a review to GitHub, so a real one has
# a comment, Copilot's overview mark, or the heading an overview opens with.
STATE_FILTER='.data.repository.pullRequest
  | ([.timelineItems.nodes[] | select((.requestedReviewer.login // "") | startswith("copilot")) | .createdAt] | max) as $requested
  | [.reviews.nodes[] | select(.isCopilotCodeReview)] as $reviews
  | ([$reviews[].submittedAt | select(. != null)] | max) as $answered
  | [$reviews[] | select(.comments.totalCount > 0 or (.body | test("ccr-overview|^\\s*#{2,3} ")))] as $real
  | {
      state,
      pending: ($requested != null and ($answered == null or $answered < $requested)),
      age: (if $requested == null then 0 else (now - ($requested | fromdateiso8601) | floor) end),
      reviews: ($reviews | length),
      real: ($real | length),
      comments: ([$real[].comments.totalCount] | add // 0),
      failure: ([$reviews[].body] | last // "")
    }
  | [.state, .pending, .age, .reviews, .real, .comments, (.failure | gsub("<!--.*?-->|[[:cntrl:]]"; " "))]
  | map(tostring) | join("\u001f")'

usage() {
  sed -n '2,/^# read, 2 usage/p' "$SCRIPT_DIRECTORY/$PROGRAM_NAME.sh" | sed 's/^# \{0,1\}//'
}

die_usage() {
  printf '%s: %s\n' "$PROGRAM_NAME" "$1" >&2
  exit 2
}

die_github() {
  printf '%s: %s\n' "$PROGRAM_NAME" "$1" >&2
  exit 1
}

is_positive_integer() {
  case "$1" in
    '' | 0* | *[!0-9]*) return 1 ;;
    *) return 0 ;;
  esac
}

is_turned_on() {
  [ "$(jq -r '.copilot_review == true' "$PROJECT_CONFIG" 2>/dev/null)" = true ]
}

# One line of text from outside: its first sentence, without control characters.
first_sentence() {
  printf '%s' "$1" | tr '[:cntrl:]' ' ' |
    sed -e 's/^ *//' -e 's/^Copilot was unable to review this pull request because //' -e 's/\. .*/./' | cut -c1-200
}

no_review() {
  printf 'NO_REVIEW %s\n' "$(first_sentence "$1")"
  exit 3
}

# Sets the STATE_FILTER fields; 1 when GitHub gave no readable answer.
read_review_state() {
  local line
  line="$(gh api graphql -F owner='{owner}' -F name='{repo}' -F number="$PR" -f query="$REVIEW_QUERY" 2>/dev/null |
    jq -r "$STATE_FILTER" 2>/dev/null)" || return 1
  [ -n "$line" ] || return 1
  IFS=$'\037' read -r PR_STATE IS_PENDING REQUEST_AGE REVIEW_COUNT REAL_COUNT COMMENT_COUNT FAILURE_TEXT <<<"$line"
}

# 0 when the request is made or was already on its way; else the reason is in
# REFUSAL.
request_review() {
  local answer errors status
  errors="$(mktemp)" || die_github "no temporary file"
  answer="$(gh api -X POST -H "$API_VERSION_HEADER" "repos/{owner}/{repo}/pulls/$PR/copilot-code-review" 2>"$errors")"
  status=$?
  if [ "$status" -ne 0 ] && ! grep -qF '(HTTP 409)' "$errors"; then
    REFUSAL="$(jq -r '[.message, .failure_reason] | map(select(. != null)) | join(" ")' <<<"$answer" 2>/dev/null)"
    [ -n "$REFUSAL" ] || REFUSAL="$(head -n 1 "$errors")"
    rm -f "$errors"
    [ -n "$REFUSAL" ] || REFUSAL="GitHub refused the request"
    return 1
  fi
  rm -f "$errors"
}

run_review() {
  local attempt=0 is_asked=0 reads=0
  while :; do
    attempt=$((attempt + 1))
    if read_review_state; then
      reads=$((reads + 1))
      [ "$PR_STATE" = OPEN ] || no_review "the pull request is not open"
      if [ "$IS_PENDING" = false ] && [ "$REVIEW_COUNT" -gt 0 ]; then
        [ "$REAL_COUNT" -gt 0 ] || no_review "$FAILURE_TEXT"
        printf 'REVIEWED %s\n' "$COMMENT_COUNT"
        return 0
      fi
      [ "$REQUEST_AGE" -lt "$MAXIMUM_WAIT_SECONDS" ] || break
      if [ "$IS_PENDING" = false ] && [ "$is_asked" -eq 0 ]; then
        request_review || no_review "$REFUSAL"
        is_asked=1
      fi
    fi
    [ "$attempt" -lt "$ATTEMPTS" ] || break
    sleep "$INTERVAL"
  done
  # An earlier real review stands when a newer request gets no answer.
  if [ "$reads" -gt 0 ] && [ "$REAL_COUNT" -gt 0 ]; then
    printf 'REVIEWED %s\n' "$COMMENT_COUNT"
    return 0
  fi
  [ "$reads" -gt 0 ] || no_review "GitHub could not be read"
  no_review "nothing arrived within $((MAXIMUM_WAIT_SECONDS / 60)) minutes"
}

read_threads() {
  THREADS="$(gh api graphql --paginate --slurp -F owner='{owner}' -F name='{repo}' -F number="$PR" -f query="$THREADS_QUERY" 2>/dev/null |
    jq -c '[.[].data.repository.pullRequest.reviewThreads.nodes[]]' 2>/dev/null)" && [ -n "$THREADS" ] ||
    die_github "the review threads of pull request $PR could not be read"
}

list_open() {
  local open_comments
  read_threads
  open_comments="$(jq "$ANSWER_FILTER"'
    [.[] | select(is_copilot and (.isResolved | not) and answer == null) | .comments.nodes[0]
      | {id: .databaseId, path, line: (.line // .originalLine), severity: .copilotCodeReviewSeverity, url, body}]' <<<"$THREADS")" ||
    die_github "the review threads of pull request $PR could not be read"
  printf 'OPEN %s\n%s\n' "$(jq length <<<"$open_comments")" "$open_comments"
}

# Prints the reply for the outcome, or refuses what the outcome lacks.
compose_reply() {
  local mark="$OUTCOME" text
  case "$OUTCOME" in
    fixed)
      git rev-parse --verify --quiet "$COMMIT^{commit}" >/dev/null || die_usage "--outcome fixed needs --commit, a commit of this repository"
      text="Fixed in $(git rev-parse "$COMMIT^{commit}")."
      ;;
    filed)
      [ "$IS_SECURITY" -eq 0 ] || die_usage "a security comment is never filed as an issue"
      is_positive_integer "$ISSUE" || die_usage "--outcome filed needs --issue, a number"
      text="Right, but not part of this change: #$ISSUE."
      ;;
    kept | wrong)
      if [ "$IS_SECURITY" -eq 1 ]; then
        mark=checked
        text="Checked."
      else
        [ -n "$REASON" ] || die_usage "--outcome $OUTCOME needs --reason"
        text="Not changed: $REASON"
        [ "$OUTCOME" = wrong ] || text="Right, but not changed: $REASON"
      fi
      ;;
    *) die_usage "--outcome is fixed, filed, kept or wrong" ;;
  esac
  printf '<!-- gaia-copilot-answer: %s -->\n%s\n' "$mark" "$text"
}

answer_comment() {
  local hits reply thread thread_id
  is_positive_integer "$COMMENT" || die_usage "answer needs --comment, a number"
  reply="$(compose_reply)" || exit 2
  if ! hits="$(bash "$SCRIPT_DIRECTORY/machine-local-ref-lib.sh" text - <<<"$reply" 2>&1)"; then
    die_usage "the reason names something only this machine has: $hits"
  fi
  read_threads
  thread="$(jq -c --argjson comment "$COMMENT" "$ANSWER_FILTER"'
    [.[] | select(is_copilot and .comments.nodes[0].databaseId == $comment) | {id, isResolved, answer: answer}] | first // empty' <<<"$THREADS")"
  [ -n "$thread" ] || die_github "pull request $PR has no Copilot comment $COMMENT"
  if [ "$(jq -r .answer <<<"$thread")" = null ]; then
    gh api -X POST "repos/{owner}/{repo}/pulls/$PR/comments/$COMMENT/replies" -f body="$reply" >/dev/null ||
      die_github "the reply to comment $COMMENT was not posted"
  fi
  if [ "$(jq -r .isResolved <<<"$thread")" = false ]; then
    thread_id="$(jq -r .id <<<"$thread")"
    gh api graphql -f thread="$thread_id" -f query='mutation($thread:ID!){resolveReviewThread(input:{threadId:$thread}){thread{id}}}' >/dev/null ||
      die_github "comment $COMMENT is answered, but its thread was not resolved; run the same command again"
  fi
  printf 'ANSWERED %s\n' "$COMMENT"
}

show_rate() {
  local pages repository
  repository="$(gh repo view --json nameWithOwner --jq .nameWithOwner)" || die_github "the repository could not be read"
  pages="$(gh api graphql --paginate --slurp -f search="repo:$repository is:pr reviewed-by:copilot-pull-request-reviewer[bot]" -f query="$RATE_QUERY")" ||
    die_github "the Copilot reviews of $repository could not be read"
  jq -r "$ANSWER_FILTER"'
    def percent($part; $whole): "\($part * 100 / $whole | round)%";
    (.[0].data.search.issueCount) as $found
    | [.[].data.search.nodes[]] as $pulls
    | [$pulls[].reviewThreads.nodes[] | select(is_copilot) | answer] as $answers
    | def count($outcome): [$answers[] | select(. == $outcome)] | length;
      count("fixed") as $fixed | count("filed") as $filed | count("kept") as $kept | count("wrong") as $wrong
    | ($fixed + $filed + $kept + $wrong) as $judged
    | "Copilot responded on \($found) pull requests and made \($answers | length) comments.",
      "fixed \($fixed), filed \($filed), kept \($kept), wrong \($wrong)",
      (if $judged == 0 then "No comment has an answer to count."
       else "Right: \(percent($fixed + $filed + $kept; $judged)). Led to a change or an issue: \(percent($fixed + $filed; $judged))." end),
      (count("checked") | select(. > 0) | "Security comments not counted above: \(.)"),
      (count(null) | select(. > 0) | "Without an answer: \(.)"),
      (select($found > ($pulls | length)) | "GitHub listed only \($pulls | length) of the pull requests, so the counts are too low."),
      ($pulls[] | select(.reviewThreads.totalCount > (.reviewThreads.nodes | length))
        | "Pull request #\(.number) has more review threads than were read, so its comments may be missing from the counts.")
  ' <<<"$pages" || die_github "the Copilot reviews of $repository could not be read"
}

SUBCOMMAND="${1-}"
[ $# -gt 0 ] && shift
PR="" ATTEMPTS="$DEFAULT_ATTEMPTS" INTERVAL="$DEFAULT_INTERVAL"
COMMENT="" OUTCOME="" COMMIT="" ISSUE="" REASON="" IS_SECURITY=0
REAL_COUNT=0 COMMENT_COUNT=0 REFUSAL="" THREADS=""
while [ $# -gt 0 ]; do
  case "$1" in
    --security) IS_SECURITY=1; shift; continue ;;
    -h | --help) usage; exit 0 ;;
  esac
  [ $# -ge 2 ] || die_usage "$1 needs a value"
  case "$1" in
    --pr) PR="$2" ;;
    --attempts) ATTEMPTS="$2" ;;
    --interval) INTERVAL="$2" ;;
    --comment) COMMENT="$2" ;;
    --outcome) OUTCOME="$2" ;;
    --commit) COMMIT="$2" ;;
    --issue) ISSUE="$2" ;;
    --reason) REASON="$2" ;;
    *) die_usage "unrecognized argument: $1" ;;
  esac
  shift 2
done

case "$SUBCOMMAND" in
  run | open | answer) is_positive_integer "$PR" || die_usage "$SUBCOMMAND needs --pr, a pull request number" ;;
  rate) ;;
  -h | --help) usage; exit 0 ;;
  *) die_usage "the command is run, open, answer or rate" ;;
esac
is_positive_integer "$ATTEMPTS" || die_usage "--attempts needs a positive number"
[ "$INTERVAL" = 0 ] || is_positive_integer "$INTERVAL" || die_usage "--interval needs a number of seconds"
for tool in gh jq; do
  command -v "$tool" >/dev/null 2>&1 || die_github "$tool is not on PATH"
done

case "$SUBCOMMAND" in
  run | open)
    is_turned_on || {
      echo OFF
      exit 0
    }
    ;;
esac

case "$SUBCOMMAND" in
  run) run_review ;;
  open) list_open ;;
  answer) answer_comment ;;
  rate) show_rate ;;
esac
