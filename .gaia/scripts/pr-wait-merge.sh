#!/usr/bin/env bash
# shellcheck shell=bash
#
# pr-wait-merge.sh: wait for a pull request to reach a terminal merge state,
# and stop early on any state that means it never will. The script itself reads
# nothing from the working directory, so run it by any path that resolves; the
# spelling below assumes a shell at the checkout root:
#   bash .gaia/scripts/pr-wait-merge.sh --pr <N> [--repo <[HOST/]OWNER/REPO>]
#                                       [--attempts <N>] [--interval <seconds>]
#                                       [--until-green | --where-unenforced]
#
# --until-green, for a repository with auto-merge off: GREEN means CI is green
# and the caller merges. Every required check the base branch declares (branch
# protection and rulesets) and every workflow a ruleset requires has passed or
# been skipped, and the pull request is mergeable. The merge gate decides the
# audit, so an absent GAIA-Audit does not hold it; pr-wait-merge-green-lib.sh
# says why. Where GitHub offers the repository no required checks, GAIA's own CI
# jobs stand in for them on a pull request into a branch their workflow runs for,
# and a GREEN there says so on stderr.
#
# --where-unenforced, before the merge of a pull request that no audit waits
# for: --until-green where GitHub offers the repository no required checks and
# so holds no merge, and NOT_NEEDED at once everywhere else, whatever state the
# pull request is in. NO_CHECKS says that nothing there stands in for the
# required checks, so CI was not read.
#
# Exit codes, one per verdict, so a caller branches on the status rather than
# parsing prose. The verdict token is also printed to stdout on its own line.
#   0   MERGED        the merge landed
#   0   GREEN         --until-green and --where-unenforced only: required checks
#                     passed, ready to merge
#   0   NOT_NEEDED    --where-unenforced only: GitHub offers required checks here,
#                     so it holds the merge for whatever the branch requires
#   3   CONFLICTING   the base branch conflicts with the pull request
#   4   CHECK_FAILED  a REQUIRED check or workflow failed or was cancelled
#   5   TIMEOUT       the attempt bound was spent with the pull request still open,
#                     or, with --until-green, the base branch requires no
#                     check or workflow and nothing stands in, which ends
#                     the wait at once
#   6   CLOSED        the pull request was closed without merging
#   7   STALE_CHECK   GitHub still lists a required check as running although its
#                     Actions run has ended; stderr gives the command that
#                     starts the job again, which this script never runs itself
#   8   NO_CHECKS     --where-unenforced only: GitHub offers no required checks and
#                     none of GAIA's CI jobs stands in. It says nothing about CI
#   9   AWAITING_REVIEW
#                     a wait for the merge itself: everything the branch requires
#                     of CI has passed, and GitHub still requires a review, or
#                     blocks the merge after a reviewer asked for changes. An
#                     absent GAIA-Audit does not hold it, as it does not hold GREEN
#   2   a refusal rather than a verdict: a usage error, no gh on PATH, or a gh
#       that never answered across the whole bound (see $reads_ok below)
#   130 / 143         a SIGINT or SIGTERM interrupted the wait
#
# EXIT 2 IS A REFUSAL, NEVER A VERDICT, and the distinction is the reason the
# arm exists. Every other code above reports something read from GitHub. Exit 2
# reports that nothing was read, so a caller must not treat it as "still
# pending" and proceed to cleanup or to a second wait.
#
# WHY THIS IS A SCRIPT AND NOT A SNIPPET. It was a snippet, in
# `wiki/concepts/PR Merge Workflow.md`, and a snippet is retyped by whoever
# needs it. A retyped safety property decays the moment retyping it gets hard,
# and there is a specific, reproducible thing that makes it hard here: the
# compound `gh pr view --jq 'if .state == "MERGED" then ...'` form is refused
# outright by the worktree-isolation guard, which cannot verify that a `gh`
# call wrapped in a construct that complex stays inside the worktree. The
# caller is then one keystroke from a loop that waits only for `MERGED`.
#
# The failure is concrete: the refusal lands, an ad-hoc
# `until [ "$(gh pr view <N> --json state --jq .state)" != "OPEN" ]` is
# substituted, `origin/main` lands a conflicting `CHANGELOG.md` entry, the
# pull request goes CONFLICTING with auto-merge still queued, and the loop has
# no exit condition that can ever fire. It spins until a human notices.
# A single `bash .gaia/scripts/pr-wait-merge.sh --pr <N>` invocation is plain
# enough for that guard to read, so the documented path stops being the one
# the guard refuses.
#
# The workflow page carries the TEXT of the polls; this file is the other
# half, making that text the only reachable way to wait.
# `.claude/hooks/block-handrolled-pr-poll.sh` is the enforcement half, and it
# names this script in its denial: a denial with no blessed alternative is
# what produces the next improvisation.
#
# THE WAITING RULES, preserved from the prose this replaces, because each one
# exists to stop the poll abandoning a merge that is about to land:
#
#   1. `mergeable` reads UNKNOWN for a short while after any push, while
#      GitHub recomputes it. UNKNOWN is still waiting, never clean and never
#      conflicting.
#   2. Only REQUIRED checks count. A failed optional check does not block a
#      queued merge, so exiting on one would abandon a live merge.
#   3. `gh pr checks` prints nothing and exits non-zero while no check has
#      registered yet. That is still waiting, not a failure.
#
# NO `gh pr merge` OF ITS OWN, deliberately. The merge and the wait are
# separate acts with separate callers: one queues its merge with
# `--squash --auto` and `/gaia-debt` with `--squash`, and a caller resuming a
# wait after a conflict repair must not re-merge at all. Folding a merge in
# here would make the wait unusable for the third case and would hide which
# spelling the second ran.
#
# Bash 3.2 compatible. Never `cd`.

set -uo pipefail

PROGRAM_NAME="pr-wait-merge.sh"

# Defaults match the prose this replaces: five attempts, thirty seconds apart,
# which is the ~2-3 minute bound its callers cite. A caller whose merge waits
# on a full CI run passes a longer bound, because that outlasts this one; grep
# the tree for `--attempts` to see which do rather than trusting a list here,
# since a list is what goes stale when the next caller is added.
DEFAULT_ATTEMPTS=5
DEFAULT_INTERVAL=30

# Seconds between the two reads that must both show a check unfinished after its
# run has ended. The default bound has room for both.
STALE_CHECK_SPACING=120

usage() {
  cat <<EOF
Usage: bash .gaia/scripts/$PROGRAM_NAME --pr <number> [--repo <[HOST/]OWNER/REPO>]
                                [--attempts <n>] [--interval <seconds>]
                                [--until-green | --where-unenforced]

  --pr        the pull request number to wait on. Required.
  --repo      the repository holding it, in gh's own [HOST/]OWNER/REPO
              spelling. Defaults to whatever gh resolves from the working
              directory, which is what a wait on this checkout's own pull
              request wants.
  --attempts  how many times to read the state before giving up.
              Default $DEFAULT_ATTEMPTS.
  --interval  seconds to sleep between reads. Default $DEFAULT_INTERVAL.
              Zero is allowed, which polls without sleeping.
  --until-green
              return GREEN when every check and workflow the base branch
              requires has passed or been skipped and the pull request is
              mergeable, for a repository with auto-merge off. Where GitHub
              offers no required checks, GAIA's own CI jobs stand in for them
              on a pull request into a branch their workflow runs for.
              An absent GAIA-Audit is left to the merge gate, and other checks
              are ignored. The caller then runs gh pr merge.
  --where-unenforced
              --until-green where GitHub offers the repository no required
              checks, as in a private repository on its free plan. Everywhere
              else return NOT_NEEDED at once. Run it before the merge of a pull
              request that takes no audit.

Prints one verdict token on stdout and exits:
  MERGED (0), GREEN (0, --until-green and --where-unenforced only),
  NOT_NEEDED (0, --where-unenforced only), CONFLICTING (3), CHECK_FAILED (4),
  TIMEOUT (5), CLOSED (6), STALE_CHECK (7), NO_CHECKS (8, --where-unenforced
  only), AWAITING_REVIEW (9, never with --until-green or --where-unenforced:
  nothing the branch requires of CI is missing, only a person's review on GitHub).
Exit 2 is a refusal rather than a verdict: a usage error, no gh, or a gh that
never answered.
EOF
}

PR=""
REPO=""
ATTEMPTS="$DEFAULT_ATTEMPTS"
INTERVAL="$DEFAULT_INTERVAL"
UNTIL_GREEN=0
WHERE_UNENFORCED=0

# A non-negative integer, and nothing else. Rejecting a bad value loudly
# matters more here than in most argument parsing: a bound that silently
# defaulted would turn a caller's deliberate 20-attempt release wait into a
# 5-attempt one, and the only symptom is a TIMEOUT on a merge that was going
# to land.
is_non_negative_integer() {
  case "$1" in
    '' | *[!0-9]*) return 1 ;;
    *) return 0 ;;
  esac
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --pr)
      [ "$#" -ge 2 ] || { printf '%s: --pr needs a value\n' "$PROGRAM_NAME" >&2; exit 2; }
      PR="$2"
      shift 2
      ;;
    --repo)
      [ "$#" -ge 2 ] || { printf '%s: --repo needs a value\n' "$PROGRAM_NAME" >&2; exit 2; }
      REPO="$2"
      shift 2
      ;;
    --attempts)
      [ "$#" -ge 2 ] || { printf '%s: --attempts needs a value\n' "$PROGRAM_NAME" >&2; exit 2; }
      ATTEMPTS="$2"
      shift 2
      ;;
    --interval)
      [ "$#" -ge 2 ] || { printf '%s: --interval needs a value\n' "$PROGRAM_NAME" >&2; exit 2; }
      INTERVAL="$2"
      shift 2
      ;;
    --until-green)
      UNTIL_GREEN=1
      shift
      ;;
    --where-unenforced)
      UNTIL_GREEN=1
      WHERE_UNENFORCED=1
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      printf '%s: unrecognized argument: %s\n' "$PROGRAM_NAME" "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [ -z "$PR" ]; then
  printf '%s: --pr is required\n' "$PROGRAM_NAME" >&2
  usage >&2
  exit 2
fi
if ! is_non_negative_integer "$PR"; then
  printf '%s: --pr must be a pull request number, got: %s\n' "$PROGRAM_NAME" "$PR" >&2
  exit 2
fi
if ! is_non_negative_integer "$ATTEMPTS" || [ "$ATTEMPTS" -lt 1 ]; then
  printf '%s: --attempts must be a positive integer, got: %s\n' "$PROGRAM_NAME" "$ATTEMPTS" >&2
  exit 2
fi
if ! is_non_negative_integer "$INTERVAL"; then
  printf '%s: --interval must be a non-negative integer, got: %s\n' "$PROGRAM_NAME" "$INTERVAL" >&2
  exit 2
fi
if ! command -v gh >/dev/null 2>&1; then
  printf '%s: gh is not on PATH, so the merge state cannot be read. This is a\n' "$PROGRAM_NAME" >&2
  printf 'refusal, not a verdict: nothing here reports the wait succeeded or failed.\n' >&2
  exit 2
fi

trap 'exit 130' INT
trap 'exit 143' TERM

# Reads the pull request's state, mergeability, base branch and review decision
# as one tab-separated line, and returns gh's own exit status. A draft gives no
# review decision: nobody is asked to review it yet. Requested changes count
# only once GitHub reports the merge BLOCKED: not every branch rule makes them
# hold it.
#
# The `// "UNKNOWN"` is what keeps rule 1 above true when GitHub answers with
# a null `mergeable` rather than the literal string, which it does on a pull
# request it has not computed yet. Only the field reads live in the jq
# filter; the decision is made in shell below, where it is readable and where
# the bats suite can drive it.
#
# The status matters as much as the output. A `gh` that is present but cannot
# answer at all (expired auth, a rate limit, a network outage, a pull-request
# number that does not exist) prints nothing, and a blank state is otherwise
# indistinguishable from a live pending merge: the loop would spend its whole
# bound and report TIMEOUT, whose message reports the pull request as still
# open. Nothing would have established that pull request, let alone any state
# of it. `$reads_ok` below is what separates the two.
# Each filter is named once and expanded at both call sites below. The two
# explicit branches are deliberate, because `--repo` is optional and every way
# of carrying an optional argument through in bash 3.2 (an array under
# `set -u`, an unquoted expansion, `${x:+...}`) trades the duplication for a
# quoting or emptiness hazard on a command that has to be exactly right. What
# must NOT be duplicated along with the branch is the filter: two copies drift,
# and the suite asserts only that `--repo` reaches each call, never what the
# filter says, so a repair landing in one branch alone would leave a wait that
# passes `--repo` reading a different shape than one that does not.
# shellcheck disable=SC2016
VIEW_JQ='[.state, (.mergeable // "UNKNOWN"), .baseRefName, (if .isDraft or (.reviewDecision == "CHANGES_REQUESTED" and .mergeStateStatus != "BLOCKED") then "" else .reviewDecision // "" end)] | @tsv'
# shellcheck disable=SC2016
CHECKS_JQ='map(select(.bucket == "fail" or .bucket == "cancel")) | length'

self_directory="${BASH_SOURCE[0]%/*}"
[ "$self_directory" != "${BASH_SOURCE[0]}" ] || self_directory="."
# shellcheck source=.gaia/scripts/pr-wait-merge-green-lib.sh
. "$self_directory/pr-wait-merge-green-lib.sh"

read_state() {
  if [ -n "$REPO" ]; then
    gh pr view "$PR" --repo "$REPO" --json state,mergeable,baseRefName,isDraft,mergeStateStatus,reviewDecision --jq "$VIEW_JQ" 2>/dev/null
  else
    gh pr view "$PR" --json state,mergeable,baseRefName,isDraft,mergeStateStatus,reviewDecision --jq "$VIEW_JQ" 2>/dev/null
  fi
}

# 0 when a required check has failed or been cancelled, 1 otherwise.
#
# Both "not yet registered" cases resolve to 1 (keep waiting), and they are
# different cases: `gh pr checks` exits non-zero with no output before any
# check registers, and answers `0` once checks exist and none has failed.
# Neither is a failure, so neither ends the wait. A non-numeric answer is
# treated the same way for the same reason: this predicate's job is to end a
# wait on proof of failure, and anything it cannot read is not proof.
required_check_failed() {
  local failed
  if [ -n "$REPO" ]; then
    failed=$(gh pr checks "$PR" --repo "$REPO" --required --json bucket \
      --jq "$CHECKS_JQ" 2>/dev/null) || return 1
  else
    failed=$(gh pr checks "$PR" --required --json bucket \
      --jq "$CHECKS_JQ" 2>/dev/null) || return 1
  fi
  is_non_negative_integer "$failed" || return 1
  [ "$failed" -gt 0 ]
}

verdict="TIMEOUT"
attempt=0
# Whether ANY read across the whole bound came back with a state. Zero is what
# separates "nothing answered" from "the merge is still pending", which are
# otherwise the same blank line. Gated on the whole bound rather than on a
# single failure, so one transient error still keeps waiting.
reads_ok=0
DECLARED_REQUIRED=""
GREEN_BLOCKER=""
next_stale_read=0

while [ "$attempt" -lt "$ATTEMPTS" ]; do
  attempt=$((attempt + 1))

  line=$(read_state)
  state="${line%%$'\t'*}"
  rest="${line#*$'\t'}"
  mergeable="${rest%%$'\t'*}"
  base_branch=""
  review_decision=""
  if [ "$mergeable" != "$rest" ]; then
    rest="${rest#*$'\t'}"
    base_branch="${rest%%$'\t'*}"
    [ "$base_branch" = "$rest" ] || review_decision="${rest#*$'\t'}"
  fi
  # An unreadable answer leaves `state` equal to the whole line (no tab to split
  # on), the empty string included. Blank every field rather than letting a gh
  # error message flow into the comparisons below as if it were a state.
  if [ "$state" = "$line" ]; then
    state=""
    mergeable=""
    base_branch=""
    review_decision=""
  fi
  [ -n "$state" ] && reads_ok=$((reads_ok + 1))

  # Ahead of every verdict: where GitHub holds the merge, a conflict or a failed
  # check is GitHub's to act on and must not stop the caller. Rules that could
  # not be read go on below, where they never turn green.
  if [ "$WHERE_UNENFORCED" -eq 1 ] && read_branch_rules "$base_branch" &&
    [ "$RULES_ARE_UNAVAILABLE" = no ]; then
    verdict="NOT_NEEDED"
    break
  fi

  # MERGED is tested before every arm below, and that order is load-bearing.
  # GitHub can leave a stale `mergeable` on a pull request that has already
  # merged, so reading the conflict first would report a failure on a landed
  # merge and the caller would skip its cleanup.
  if [ "$state" = "MERGED" ]; then
    verdict="MERGED"
    break
  fi

  # Closed without merging. A third state that means the merge will never
  # land, and without an arm of its own it spends the whole bound and reports
  # TIMEOUT, which on a release wait is ten minutes on a pull request somebody
  # closed. The snippet this script replaces had the same gap.
  if [ "$state" = "CLOSED" ]; then
    verdict="CLOSED"
    break
  fi

  if [ "$mergeable" = "CONFLICTING" ]; then
    verdict="CONFLICTING"
    break
  fi

  # Gated on a state having been read: under a rate limit, more calls make the
  # recovery slower.
  if [ -n "$state" ] && { required_check_failed || unlisted_requirement_failed "$base_branch"; }; then
    verdict="CHECK_FAILED"
    break
  fi

  # MERGEABLE only, so a green read during the UNKNOWN window after a push keeps
  # waiting instead of handing the caller a merge that may conflict.
  if [ "$UNTIL_GREEN" -eq 1 ] && [ "$mergeable" = "MERGEABLE" ] && until_green_reached; then
    verdict="GREEN"
    break
  fi

  # Not under --until-green, whose callers act on CI alone: the audit waits for
  # green before anybody is asked to review.
  if [ "$UNTIL_GREEN" -eq 0 ] && only_a_review_is_missing && review_still_holds; then
    verdict="AWAITING_REVIEW"
    break
  fi

  # Read once and held, so a branch that requires nothing can never turn green. A
  # wait for the merge itself goes on: that branch can still merge.
  if [ "$UNTIL_GREEN" -eq 1 ] && [ "$DECLARED_REQUIRED" = "[]" ] && [ -z "$REQUIRED_WORKFLOWS" ]; then
    if [ "$WHERE_UNENFORCED" -eq 1 ]; then
      # The rules may have been read only after the test at the top of this
      # attempt failed, and rules that are offered leave nothing to stand in for.
      verdict="NO_CHECKS"
      [ "$RULES_ARE_UNAVAILABLE" = yes ] || verdict="NOT_NEEDED"
    fi
    break
  fi

  # Counted in sleeps, and skipped in a wait too short for two reads.
  waited_seconds=$(((attempt - 1) * INTERVAL))
  if [ -n "$state" ] && [ "$waited_seconds" -ge "$next_stale_read" ] &&
    [ $(((ATTEMPTS - 1) * INTERVAL)) -ge "$STALE_CHECK_SPACING" ]; then
    next_stale_read=$((waited_seconds + STALE_CHECK_SPACING))
    if stale_check_found; then
      verdict="STALE_CHECK"
      break
    fi
  fi

  # Sleep between reads, never after the last one: a bound of N attempts owes
  # N-1 waits, and sleeping after the final read would add the interval to
  # every timeout for nothing.
  if [ "$attempt" -lt "$ATTEMPTS" ] && [ "$INTERVAL" -gt 0 ]; then
    sleep "$INTERVAL"
  fi
done

# A bound spent without a single readable answer is a refusal, not a verdict.
# It reaches here from a gh that is present but can never answer: expired auth,
# a rate limit, a network outage, or a pull-request number that does not exist,
# which `is_non_negative_integer` accepts because it checks shape rather than existence. The
# TIMEOUT arm below would otherwise report the pull request as still open,
# having established neither that pull request nor any state of it. Print no
# verdict token at all: a caller reading stdout must not receive a word that
# looks like an answer.
if [ "$verdict" = "TIMEOUT" ] && [ "$reads_ok" -eq 0 ]; then
  printf '%s: the merge state of PR #%s could not be read on any of %s attempt(s).\n' \
    "$PROGRAM_NAME" "$PR" "$ATTEMPTS" >&2
  printf 'This is a refusal, not a verdict: nothing here reports the merge is pending,\n' >&2
  printf 'and no local cleanup should follow it. gh is on PATH but never answered, so\n' >&2
  printf 'check gh auth status, the pull-request number, and any --repo value.\n' >&2
  exit 2
fi

printf '%s\n' "$verdict"

case "$verdict" in
  MERGED)
    exit 0
    ;;
  NOT_NEEDED)
    exit 0
    ;;
  GREEN)
    [ "$CHECKS_STAND_IN" != yes ] ||
      printf "%s: GAIA's own CI jobs stood in for the required checks.\n" "$PROGRAM_NAME" >&2
    exit 0
    ;;
  CLOSED)
    printf '%s: PR #%s is closed without having merged, so no wait can succeed.\n' "$PROGRAM_NAME" "$PR" >&2
    printf 'Reopen it, or take the change forward on a new pull request.\n' >&2
    exit 6
    ;;
  CONFLICTING)
    printf '%s: the base branch conflicts with PR #%s, so it cannot merge.\n' "$PROGRAM_NAME" "$PR" >&2
    printf 'Repair it per wiki/concepts/PR Merge Workflow.md, "### Conflict found mid-wait",\n' >&2
    printf 'then run this wait again.\n' >&2
    exit 3
    ;;
  CHECK_FAILED)
    printf '%s: %s\n' "$PROGRAM_NAME" "$(explain_failure)" >&2
    exit 4
    ;;
  STALE_CHECK)
    printf '%s: %s\n' "$PROGRAM_NAME" "$(explain_stale_checks)" >&2
    exit 7
    ;;
  NO_CHECKS)
    printf '%s: GitHub offers this repository no required checks, and none of the CI jobs\n' "$PROGRAM_NAME" >&2
    printf 'GAIA waits for runs on PR #%s. This says nothing about CI: read gh pr checks %s.\n' "$PR" "$PR" >&2
    exit 8
    ;;
  AWAITING_REVIEW)
    if [ "$review_decision" = CHANGES_REQUESTED ]; then
      printf '%s: nothing the branch requires of CI is missing on PR #%s, but GitHub blocks the\n' "$PROGRAM_NAME" "$PR" >&2
      printf 'merge, and a reviewer asked for changes. Waiting longer changes neither.\n' >&2
      exit 9
    fi
    printf '%s: nothing the branch requires of CI is missing on PR #%s, and GitHub requires\n' "$PROGRAM_NAME" "$PR" >&2
    printf 'a review, so waiting longer changes nothing until somebody other than the author\n' >&2
    printf 'approves it.\n' >&2
    exit 9
    ;;
  *)
    printf '%s: PR #%s was still open after %s attempt(s) %s second(s) apart.\n' \
      "$PROGRAM_NAME" "$PR" "$attempt" "$INTERVAL" >&2
    printf 'This is not a failure, and it is not a report that a merge is pending: this\n' >&2
    printf 'script queues no merge and reads none, so both states arrive here alike. A\n' >&2
    printf 'merge queued with --auto completes when its checks pass; with none queued,\n' >&2
    printf 'nothing is merging this pull request yet and the wait alone will not change\n' >&2
    printf 'that. Do no local cleanup until gh pr view %s --json state reads MERGED.\n' "$PR" >&2
    explain_timeout >&2
    exit 5
    ;;
esac
