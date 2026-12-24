#!/usr/bin/env bash
# resolve-check-base.sh: resolve the incremental "since last green" base for a
# named CI check.
#
# Purpose
#   Expensive required checks (Vitest+Playwright, etc.) re-run on every push to
#   a PR even when the newest commits changed nothing they can act on. This
#   helper resolves the most recent ancestor of HEAD on which the named check
#   already concluded SUCCESS, so the caller can diff only <base>...HEAD and
#   skip the check when that delta touches no relevant files. Everything up to
#   that commit was already green, so re-running it is wasted work.
#
#   When no green ancestor exists, first run of a PR, every prior run
#   failed/cancelled (those do not anchor), or the API is unreachable; the
#   helper emits the main ref so the caller falls back to a full-scope diff. It
#   can never skip un-passed code: a commit with no green signal for this check
#   is never chosen as a base.
#
# Invocation
#   .github/audit/resolve-check-base.sh "<check-context-name>"
#
#   $1 is the check context name, matched against check-run names exactly
#   (e.g. "Vitest and Playwright"). Reads HEAD's ancestry and (when GH_TOKEN +
#   gh + GITHUB_REPOSITORY are available) the GitHub Checks API.
#
#   .github/audit/resolve-check-base.sh --pull-request <number>
#     --head-commit <sha> --print commit|tested "<check-context-name>"
#
#   The stricter form. A success counts only when its run also recorded the
#   commit it tested, as a notice annotation titled RECORD_TITLE whose message
#   is that commit's full sha. The job that carries the check's name writes the
#   record, and only when its suites ran or the change it compared, since an
#   earlier recorded run or the whole pull request, held nothing they test: a
#   run that skipped them for another reason (a dependency bump, a release fast
#   path) is green and records nothing, so no later commit rests on it. A record
#   counts only when the workflow run that wrote it came from this repository:
#   another repository's workflow could name any commit, such as one holding the
#   very code under test. One made on <sha>, the head commit this run tests,
#   never counts, so a re-run tests again what its first attempt tested.
#   GraphQL reads the pull request's newest commits a small page at a time,
#   stopping at the first usable record, so the checkout needs no history for
#   `tested`, and one call per record reads its run.
#     commit  prints the newest such commit that HEAD descends from, with the
#             fallbacks below
#     tested  prints the commit that run tested, which on a pull_request event
#             is the merge with the base branch as it was then, so a two-dot
#             diff from it holds whatever changed since, the base branch's own
#             changes included. Prints an empty line when there is none: the
#             caller then compares the whole pull request.
#   An empty <number> (a run no pull request started) takes the fallback, and so
#   does a <sha> that is not one. A log line on stderr gives the answer and its
#   reason.
#
# Output (stdout, single line; suitable for `base...HEAD` diffs, except
# `--print tested`, described above)
#   <40-hex-sha>: resolved incremental base (a green ancestor of HEAD)
#   origin/<base-ref>: fallback: diff the full PR/branch scope, scoped to the
#     branch the PR merges into (GITHUB_BASE_REF, read under Actions only,
#     which sets it on every pull_request event)
#   origin/main: the same fallback outside Actions, or when no base ref is
#     declared
#   (or main when neither remote-tracking ref resolves)
#
# Exit code
#   0 always. Callers consume the single stdout line.
#
# Why "last GREEN", not "last run"
#   Only a SUCCESS conclusion anchors a base. A failed/cancelled run on a
#   commit leaves no green signal, so the walk continues past it, a later
#   prose-only commit then still diffs back to the last truly-green tree and
#   re-runs the check, catching the broken code in between.
#
# Why bound the walk to merge-base..HEAD
#   The base must be one of THIS PR's commits (or the divergence point as the
#   floor). Walking into main's own history could anchor on a deeper main
#   commit and shrink the diff scope below the PR's own changes. The merge-base
#   bound prevents that; reaching the floor yields the main ref.
#
# Conventions
#   - Bash 3.2 compatible (macOS default). No associative arrays / mapfile.
#   - Never `cd`s (per .claude/rules/shell-cwd.md). Uses git -C "$repo_root".

set -euo pipefail

# Defensive cap on the ancestry walk (PRs rarely exceed this many commits; the
# merge-base bound usually keeps the list far shorter).
MAXIMUM_WALK_COMMIT_COUNT=50
# The --pull-request form's bounds. One query's rate-limit cost grows with its
# commit count times its suite count, and every job that makes one draws on the
# repository's hourly limit, so commits are read a page at a time.
# A pull request whose last green run is further back than the commit bound is
# compared whole. The suite bound is wide because every title or body edit of the
# pull request can start one more workflow run, and so one more suite, on its
# head commit.
LOOKUP_COMMIT_COUNT=20
LOOKUP_PAGE_COMMIT_COUNT=5
LOOKUP_CHECK_SUITE_COUNT=50
RECORD_TITLE='Tested commit'

pull_request_given=0
pull_request=""
head_commit=""
print_kind=commit
while [ "$#" -gt 0 ]; do
  case "$1" in
    --pull-request)
      pull_request_given=1
      pull_request="${2:-}"
      shift 2 || shift $#
      ;;
    --head-commit)
      head_commit="${2:-}"
      shift 2 || shift $#
      ;;
    --print)
      print_kind="${2:-}"
      shift 2 || shift $#
      ;;
    *) break ;;
  esac
done
check_name="${1:-}"

# -----------------------------------------------------------------------------
# Resolve repo root
# -----------------------------------------------------------------------------

repo_root=$(git rev-parse --show-toplevel 2>/dev/null || true)
if [ -z "$repo_root" ]; then
  # Defensive: not in a git repo. Full scope; the caller's git will error
  # loudly on the broken environment.
  if [ "$print_kind" = tested ]; then printf '\n'; else printf 'origin/main\n'; fi
  exit 0
fi

# -----------------------------------------------------------------------------
# Resolve a "main ref": used both for the fallback output and to bound the
# ancestry walk via merge-base.
# -----------------------------------------------------------------------------

resolve_main_reference() {
  # The declared base ref comes first because it names the branch THIS pull
  # request merges into; the repository default does not whenever the pull
  # request is stacked on another branch, and falling back to the default
  # there re-runs the check over the base branch's whole divergence.
  # Read only under Actions, where the event sets the
  # value rather than whoever invoked the script: this resolver scopes what a
  # check re-runs over, so a value resolving near HEAD skips work nothing
  # proved green. The sibling resolver this one mirrors keeps the same order
  # and the same gate, and states the full reasoning.
  if [ "${GITHUB_ACTIONS:-}" = "true" ] \
    && [ -n "${GITHUB_BASE_REF:-}" ] \
    && git -C "$repo_root" rev-parse --verify --quiet "origin/${GITHUB_BASE_REF}" >/dev/null 2>&1; then
    printf 'origin/%s' "$GITHUB_BASE_REF"
    return 0
  fi
  if git -C "$repo_root" rev-parse --verify --quiet origin/main >/dev/null 2>&1; then
    printf 'origin/main'
    return 0
  fi
  if git -C "$repo_root" rev-parse --verify --quiet main >/dev/null 2>&1; then
    printf 'main'
    return 0
  fi
  printf 'origin/main'
}
main_reference="$(resolve_main_reference)"

# -----------------------------------------------------------------------------
# The --pull-request form.
# -----------------------------------------------------------------------------

# recorded_runs <cursor>: reads one page of the pull request's commits, the newest
# for an empty cursor, else those before it. Prints `older <cursor>` when more
# commits precede the page, then `<commit> <tested commit> <workflow run id>` for
# each success of the check on the page's commits that recorded what it tested,
# newest first; the id is `none` for a check no workflow run made. Non-zero when
# GitHub did not give a complete answer. The check's name filters the runs, never
# the suites: GitHub answers a suite filter by name with no suite at all for a
# check that GitHub Actions ran.
recorded_runs() {
  local query filter
  local page=(-F commits="$LOOKUP_PAGE_COMMIT_COUNT")
  [ -z "$1" ] || page+=(-f before="$1")
  # shellcheck disable=SC2016 # GraphQL variables, not shell ones
  query='query($owner: String!, $name: String!, $number: Int!, $check: String!, $commits: Int!, $before: String, $suites: Int!) {
    repository(owner: $owner, name: $name) { pullRequest(number: $number) {
      commits(last: $commits, before: $before) { pageInfo { hasPreviousPage startCursor } nodes { commit { oid
        checkSuites(last: $suites) { nodes { workflowRun { databaseId }
          checkRuns(first: 1, filterBy: {checkName: $check, checkType: LATEST}) { nodes {
            name conclusion annotations(first: 10) { nodes { title message } } } } } } } } } } } }'
  # shellcheck disable=SC2016 # jq variables
  filter='.data.repository.pullRequest.commits
    | (.pageInfo | select(.hasPreviousPage) | "older \(.startCursor)"),
      (.nodes | reverse | .[].commit
        | .oid as $commit
        | [.checkSuites.nodes[]
            | (.workflowRun.databaseId // "none") as $run
            | .checkRuns.nodes[]
            | select(.name == env.CHECK_NAME and .conclusion == "SUCCESS")
            | .annotations.nodes[] | select(.title == env.RECORD_TITLE) | .message
            | select(test("^[0-9a-f]{40}$"))
            | "\($commit) \(.) \($run)"]
        | reverse | .[])'
  CHECK_NAME="$check_name" RECORD_TITLE="$RECORD_TITLE" gh api graphql \
    -f query="$query" -f owner="${GITHUB_REPOSITORY%%/*}" -f name="${GITHUB_REPOSITORY#*/}" \
    -F number="$pull_request" -f check="$check_name" "${page[@]}" -F suites="$LOOKUP_CHECK_SUITE_COUNT" \
    --jq "$filter"
}

# came_from_this_repository <workflow run id>: 0 when GitHub names this
# repository as the one whose commit the run was started for, 1 when it names
# another or none, 2 when it did not answer.
came_from_this_repository() {
  local head_repository
  [ "$1" != none ] || return 1
  head_repository="$(gh api "repos/${GITHUB_REPOSITORY}/actions/runs/$1" --jq '.head_repository.full_name // ""')" || return 2
  [ "$head_repository" = "$GITHUB_REPOSITORY" ]
}

# print_fallback <reason>: the whole pull request, as each --print kind says it.
print_fallback() {
  printf 'resolve-check-base: %s: comparing the whole pull request (%s)\n' "$check_name" "$1" >&2
  if [ "$print_kind" = tested ]; then
    printf '\n'
  else
    printf '%s\n' "$main_reference"
  fi
  exit 0
}

if [ "$pull_request_given" -eq 1 ]; then
  case "$pull_request" in
    '') print_fallback "no pull request started this run" ;;
    *[!0-9]*) print_fallback "the pull request number is not a number" ;;
  esac
  if ! [[ "$head_commit" =~ ^[0-9a-f]{40}$ ]]; then
    print_fallback "no head commit given, so a run could rest on its own earlier attempt"
  fi
  if [ -z "$check_name" ] || [ -z "${GH_TOKEN:-}" ] || [ -z "${GITHUB_REPOSITORY:-}" ] \
    || ! command -v gh >/dev/null 2>&1; then
    print_fallback "no check name, repository, token or gh to look up earlier runs with"
  fi
  cursor=""
  looked=0
  while [ "$looked" -lt "$LOOKUP_COMMIT_COUNT" ]; do
    runs="$(recorded_runs "$cursor")" || print_fallback "GitHub did not answer the lookup of earlier runs"
    cursor=""
    while read -r commit tested run; do
      if [ "$commit" = older ]; then
        cursor="$tested"
        continue
      fi
      [ -n "$run" ] || continue
      [ "$commit" != "$head_commit" ] || continue
      if [ "$print_kind" = tested ]; then
        base="$tested"
      elif git -C "$repo_root" merge-base --is-ancestor "$commit" HEAD 2>/dev/null; then
        base="$commit"
      else
        continue
      fi
      origin_status=0
      came_from_this_repository "$run" || origin_status=$?
      [ "$origin_status" -ne 2 ] || print_fallback "GitHub did not say which repository an earlier run came from"
      [ "$origin_status" -eq 0 ] || continue
      printf 'resolve-check-base: %s: comparing with %s (the check passed on %s, testing %s)\n' \
        "$check_name" "$base" "$commit" "$tested" >&2
      printf '%s\n' "$base"
      exit 0
    done <<<"$runs"
    [ -n "$cursor" ] || break
    looked=$((looked + LOOKUP_PAGE_COMMIT_COUNT))
  done
  [ -z "$cursor" ] \
    || print_fallback "the lookup was cut off after the pull request's newest $looked commits, and older ones were not read"
  print_fallback "no earlier commit passed this check in a run of this repository that recorded what it tested"
fi

# -----------------------------------------------------------------------------
# A check name is required, and the Checks API is the only signal; without
# gh + GH_TOKEN + repo slug no commit can be confirmed green, so fall back to
# full scope.
# -----------------------------------------------------------------------------

repo="${GITHUB_REPOSITORY:-}"
if [ -z "$check_name" ] \
  || [ -z "${GH_TOKEN:-}" ] \
  || ! command -v gh >/dev/null 2>&1 \
  || [ -z "$repo" ]; then
  printf '%s\n' "$main_reference"
  exit 0
fi

# -----------------------------------------------------------------------------
# Build the candidate list (PR commits, newest first).
# -----------------------------------------------------------------------------

head_sha=$(git -C "$repo_root" rev-parse HEAD 2>/dev/null || true)
if [ -z "$head_sha" ]; then
  printf '%s\n' "$main_reference"
  exit 0
fi

merge_base=$(git -C "$repo_root" merge-base "$main_reference" HEAD 2>/dev/null || true)
if [ -n "$merge_base" ]; then
  candidates=$(git -C "$repo_root" rev-list --max-count="$MAXIMUM_WALK_COMMIT_COUNT" "${merge_base}..HEAD" 2>/dev/null || true)
else
  candidates=$(git -C "$repo_root" rev-list --max-count="$MAXIMUM_WALK_COMMIT_COUNT" HEAD 2>/dev/null || true)
fi

# -----------------------------------------------------------------------------
# green_check_count <sha> → number of check-runs on <sha> named "$check_name"
# whose conclusion is "success". 0 (or empty → treated as 0) means no green
# signal for this check on that commit. per_page=100 avoids pagination for the
# handful of check-runs a commit carries.
# -----------------------------------------------------------------------------

green_check_count() {
  local sha="$1" filter api_output
  # check_name is controlled by the caller (a workflow's own job name) and
  # carries no quotes; embedding it in the jq string literal is safe.
  filter="[.check_runs[] | select(.name == \"${check_name}\" and .conclusion == \"success\")] | length"
  api_output=$(gh api "repos/${repo}/commits/${sha}/check-runs?per_page=100" \
    --jq "$filter" 2>/dev/null || true)
  case "$api_output" in
    '' | *[!0-9]*) printf '0' ;;
    *) printf '%s' "$api_output" ;;
  esac
}

# -----------------------------------------------------------------------------
# Walk newest → oldest; first commit with a green check for this context wins.
# -----------------------------------------------------------------------------

for sha in $candidates; do
  # HEAD itself can't be the base (an empty diff); a green check on HEAD would
  # have skipped this run upstream anyway.
  [ "$sha" = "$head_sha" ] && continue

  if [ "$(green_check_count "$sha")" -gt 0 ]; then
    printf '%s\n' "$sha"
    exit 0
  fi
done

# No green ancestor in range → full scope.
printf '%s\n' "$main_reference"
exit 0
