#!/usr/bin/env bash
# shellcheck shell=bash
#
# What pr-wait-merge.sh reads beyond the checks `gh pr checks --required` lists:
# the --until-green verdict, whether only a review is missing, and in every mode the checks GitHub never marked
# finished and the workflows a ruleset requires, read by
# pr-wait-merge-workflows-lib.sh, sourced below. required-ci-checks.sh
# sources it for what a branch requires and whether GitHub offers rules at all,
# with REPO set and no PR.
# The audit sources it for what a branch requires and for the runs of required
# workflows, with REPO empty and no PR.
#
# Bash 3.2 compatible. Never `cd`.

# shellcheck disable=SC2034,SC2154  # the globals cross files: PR, REPO, UNTIL_GREEN, CHECKS_JQ, base_branch, mergeable and review_decision are the parent's

# Run over the rows read_pull_request_checks gives, with `$declared` bound to
# DECLARED_REQUIRED. It names each declared context not yet present and passed,
# because the registered list alone omits a required check whose job has not
# started: a `needs:` aggregator gets no check run until its dependencies finish,
# so it is absent, not pending.
#
# GAIA-Audit is the one declared context an absence does not hold: GREEN means
# CI is green, and the merge gate decides the audit. The merge hook denies a
# merge that owes a marker, and on a bypass it
# posts the status itself while `gh pr merge` runs, so waiting for it here would
# never end; the base branch's protection or ruleset still requires the status
# to merge. A present GAIA-Audit that is pending holds GREEN, and a failing one
# ends the wait as CHECK_FAILED like any required check.
# shellcheck disable=SC2016
GREEN_JQ='. as $checks | [$declared[] | . as $name | select([$checks[] | select(.name == $name)] | if length == 0 then $name != "GAIA-Audit" else any(.bucket != "pass" and .bucket != "skipping") end)] | if ($declared | length) == 0 then "waiting: no required check is declared" elif length == 0 then "green" else "waiting: " + join(", ") end'
# Prints one JSON-encoded context name per line, as RULESETS_JQ does for a
# ruleset's checks, so the names reach the green filter as jq literals.
# shellcheck disable=SC2016
PROTECTION_JQ='.protection.required_status_checks.contexts // [] | .[] | tojson'

# Names the Actions job behind each check that has not finished. A check another
# service posts has no job to start again.
# shellcheck disable=SC2016
PENDING_JOBS_JQ='.[] | select(.bucket == "pending") | .name as $name | (.link // "") | capture("/actions/runs/(?<run>[0-9]+)/job/(?<job>[0-9]+)") | "\(.run) \(.job) \($name)"'
SUSPECT_CHECKS=""
STALE_CHECKS=""

green_library_directory="${BASH_SOURCE[0]%/*}"
[ "$green_library_directory" != "${BASH_SOURCE[0]}" ] || green_library_directory="."
# shellcheck source=.gaia/scripts/pr-wait-merge-workflows-lib.sh
. "$green_library_directory/pr-wait-merge-workflows-lib.sh"

# yes where DECLARED_REQUIRED holds GAIA's own CI jobs because GitHub offers the
# repository no required checks. `gh pr checks --required` lists none there, so
# each read matches them by name.
CHECKS_STAND_IN=no

# `gh api` takes no --repo; GH_REPO is gh's own override for the `{owner}` and
# `{repo}` placeholders, so the declared set is read from the same repository
# as the pull request.
read_api() {
  if [ -n "$REPO" ]; then
    GH_REPO="$REPO" gh api "$1" --jq "$2" 2>/dev/null
  else
    gh api "$1" --jq "$2" 2>/dev/null
  fi
}

# Sets DECLARED_REQUIRED to a JSON array of the required contexts <base>
# declares, the union of branch protection and rulesets since GitHub enforces
# both, and DECLARED_OTHER_THAN_AUDIT to those names other than GAIA-Audit,
# comma-separated, and returns 0. On a failed read it sets GREEN_BLOCKER and
# returns 1, so the caller retries on the next attempt. It never records an
# unread set as `[]`, on which, with no required workflow, the parent ends the
# wait, reporting that no required check is declared. Both endpoints answer with
# read access, unlike the protection endpoint proper, which needs admin.
read_declared_required() {
  local base="$1" protection names name bare
  if ! protection=$(read_api "repos/{owner}/{repo}/branches/$base" "$PROTECTION_JQ") ||
    ! read_branch_rules "$base"; then
    GREEN_BLOCKER="the required checks declared for $base (branch protection and rulesets) could not be read"
    return 1
  fi
  names=""
  DECLARED_OTHER_THAN_AUDIT=""
  while IFS= read -r name; do
    case "$name" in
      '"'*) ;;
      *) continue ;;
    esac
    names="${names:+$names,}$name"
    [ "$name" = '"GAIA-Audit"' ] && continue
    bare="${name#\"}"
    DECLARED_OTHER_THAN_AUDIT="${DECLARED_OTHER_THAN_AUDIT:+$DECLARED_OTHER_THAN_AUDIT, }${bare%\"}"
  done <<EOF
$protection
$BRANCH_RULES
EOF
  DECLARED_REQUIRED="[$names]"
  return 0
}

# read_declared_required, with a stand-in where GitHub offers the repository no
# required checks: the jobs /setup-gaia would register if it did. A <base>
# without them leaves DECLARED_REQUIRED at `[]`, and so does one the tests
# workflow does not run for, where waiting for its jobs would never end.
resolve_declared_required() {
  local repository jobs reason_file reason
  read_declared_required "$1" || return 1
  [ "$RULES_ARE_UNAVAILABLE" = yes ] && [ "$DECLARED_REQUIRED" = "[]" ] || return 0
  reason_file=$(mktemp "${TMPDIR:-/tmp}/pr-wait-merge.XXXXXX") || reason_file=/dev/null
  if ! repository=$(read_api 'repos/{owner}/{repo}' .full_name) ||
    ! jobs=$(bash "$green_library_directory/required-ci-checks.sh" jobs --pull-requests-into "$1" \
      --owner "${repository%%/*}" --repo "${repository#*/}" 2>"$reason_file"); then
    reason=$(tail -n 1 "$reason_file")
    [ "$reason_file" = /dev/null ] || rm -f "$reason_file"
    DECLARED_REQUIRED=""
    GREEN_BLOCKER="GitHub offers this repository no required checks, and the CI jobs that stand in for them could not be read${reason:+: $reason}"
    return 1
  fi
  [ "$reason_file" = /dev/null ] || rm -f "$reason_file"
  [ -n "$jobs" ] || return 0
  CHECKS_STAND_IN=yes
  DECLARED_REQUIRED=$(jq -Rsc 'split("\n") | map(select(. != ""))' <<<"$jobs")
  DECLARED_OTHER_THAN_AUDIT="${jobs//$'\n'/, }"
}

# Reads the pull request's checks through the filter <1>, the required ones or,
# where others stand in for them, all: the filter then picks by name.
read_pull_request_checks() {
  local arguments=(pr checks "$PR")
  [ -z "$REPO" ] || arguments+=(--repo "$REPO")
  [ "$CHECKS_STAND_IN" = yes ] || arguments+=(--required)
  gh "${arguments[@]}" --json name,bucket,link --jq "$1"
}

# 0 when a required check that `gh pr checks --required` cannot show has failed:
# a workflow a ruleset requires, or a check that stands in for a required one. A
# stand-in counts only under --until-green: GitHub does not hold a merge for it,
# so a wait for the merge goes on.
unlisted_requirement_failed() {
  local failed
  required_workflow_failed "$1" && return 0
  [ "$RULES_ARE_UNAVAILABLE" = yes ] && [ "$UNTIL_GREEN" -eq 1 ] &&
    [ "$mergeable" = MERGEABLE ] || return 1
  [ -n "$DECLARED_REQUIRED" ] || resolve_declared_required "$1" || return 1
  [ "$CHECKS_STAND_IN" = yes ] || return 1
  # The count alone decides, not gh's exit status.
  failed=$(read_pull_request_checks "$DECLARED_REQUIRED as \$declared | map(select(.name as \$name | \$declared | index([\$name]))) | $CHECKS_JQ" 2>/dev/null)
  is_non_negative_integer "$failed" && [ "$failed" -gt 0 ]
}

# 0 when every declared required context is present and passed or skipped. A
# missing or pending context and an unreadable answer keep the wait going, and
# an empty declared set makes the parent end it at once: as TIMEOUT, as
# AWAITING_REVIEW where only a review is missing, or, under --where-unenforced, as
# NO_CHECKS or, where GitHub offers rules, NOT_NEEDED. Green has to be proved,
# never reported when nothing established it. The answer alone decides, not gh's
# exit status.
required_checks_green() {
  local answer standard_error_file filter="$DECLARED_REQUIRED as \$declared | $GREEN_JQ"
  standard_error_file=$(mktemp "${TMPDIR:-/tmp}/pr-wait-merge.XXXXXX")
  answer=$(read_pull_request_checks "$filter" 2>"$standard_error_file")
  if [ -z "$answer" ] && grep -qE 'no (required )?checks reported' "$standard_error_file"; then
    answer=$(answer_for_no_registered_checks)
  fi
  rm -f "$standard_error_file"
  case "$answer" in
    green) return 0 ;;
    'waiting: '*) GREEN_BLOCKER="not yet present and passed: ${answer#waiting: }" ;;
    *) GREEN_BLOCKER="the required checks on the head could not be read" ;;
  esac
  return 1
}

# What the green filter answers over an empty registered list. gh exits 1 with
# no stdout in that case, before its JSON exporter runs, so the filter never
# sees the list and the answer is derived from the declared set instead.
answer_for_no_registered_checks() {
  if [ "$DECLARED_REQUIRED" = "[]" ]; then
    printf 'waiting: no required check is declared'
  elif [ -z "$DECLARED_OTHER_THAN_AUDIT" ]; then
    printf 'green'
  else
    printf 'waiting: %s' "$DECLARED_OTHER_THAN_AUDIT"
  fi
}

# Resolves the declared set on the first attempt that can, then holds it for
# the rest of the bound. The workflows' verdict is the one this attempt's
# failure check read.
until_green_reached() {
  if [ -z "$DECLARED_REQUIRED" ]; then
    if [ -z "$base_branch" ]; then
      GREEN_BLOCKER="the pull request's base branch could not be read"
      return 1
    fi
    resolve_declared_required "$base_branch" || return 1
  fi
  # A branch can require a workflow and no check at all.
  if [ "$DECLARED_REQUIRED" != "[]" ] || [ -z "$REQUIRED_WORKFLOWS" ]; then
    required_checks_green || return 1
  fi
  [ "$WORKFLOWS_VERDICT" = passed ] && return 0
  GREEN_BLOCKER="$WORKFLOWS_NOTE"
  return 1
}

# 0 when GitHub holds the merge for a review, a missing one or one that asked for
# changes, and nothing the branch requires of CI is missing. A branch can require a review and no
# check at all.
only_a_review_is_missing() {
  case "$review_decision" in
    REVIEW_REQUIRED | CHANGES_REQUESTED) ;;
    *) return 1 ;;
  esac
  [ "$mergeable" = MERGEABLE ] || return 1
  until_green_reached && return 0
  [ "$DECLARED_REQUIRED" = "[]" ] && [ -z "$REQUIRED_WORKFLOWS" ]
}

# 0 when the review holds the merge after CI has passed. GitHub reports BLOCKED
# for a check that still runs too, so a BLOCKED read before the checks were does
# not prove that requested changes hold anything: read the pull request again.
review_still_holds() {
  [ "$review_decision" = REVIEW_REQUIRED ] && return 0
  [ "$(read_state | cut -f4)" = CHANGES_REQUESTED ]
}

# Prints `<run id> <job id> <check name>` for each required check GitHub still
# lists as unfinished although the Actions run behind it has ended. GitHub can
# finish a job and never mark its check completed, and then no wait sees it
# finish. It lags by seconds on every job, so one read proves nothing.
read_unfinished_checks_of_ended_runs() {
  local pending filter='.' run_id job_id name run_status ended_runs=" " live_runs=" "
  local view_arguments=(--json status --jq .status)
  [ -z "$REPO" ] || view_arguments+=(--repo "$REPO")
  [ "$CHECKS_STAND_IN" != yes ] ||
    filter="$DECLARED_REQUIRED as \$declared | map(select(.name as \$name | \$declared | index([\$name])))"
  pending=$(read_pull_request_checks "$filter | $PENDING_JOBS_JQ" 2>/dev/null)
  while read -r run_id job_id name; do
    [ -n "$name" ] || continue
    case "$ended_runs$live_runs" in
      *" $run_id "*) ;;
      *)
        run_status=$(gh run view "$run_id" "${view_arguments[@]}" 2>/dev/null)
        if [ "$run_status" = completed ]; then
          ended_runs="$ended_runs$run_id "
        else
          live_runs="$live_runs$run_id "
        fi
        ;;
    esac
    case "$ended_runs" in
      *" $run_id "*) printf '%s %s %s\n' "$run_id" "$job_id" "$name" ;;
    esac
  done <<<"$pending"
}

# Sets STALE_CHECKS to the checks of read_unfinished_checks_of_ended_runs that
# the read before this one listed too, and returns 0 when there is one. A job
# that was started again has a new id, so it counts from its own first read.
stale_check_found() {
  local now line
  now=$(read_unfinished_checks_of_ended_runs)
  STALE_CHECKS=""
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    case $'\n'"$SUSPECT_CHECKS"$'\n' in
      *$'\n'"$line"$'\n'*) STALE_CHECKS="${STALE_CHECKS:+$STALE_CHECKS$'\n'}$line" ;;
    esac
  done <<<"$now"
  SUSPECT_CHECKS="$now"
  [ -n "$STALE_CHECKS" ]
}

# What STALE_CHECK means and the command that starts each job again. GitHub
# refuses to rerun a job while its run is going, so a second job of one run
# waits for the first.
explain_stale_checks() {
  local run_id job_id name named_runs=" "
  while read -r run_id job_id name; do
    printf 'GitHub still lists the required check "%s" as running, although its Actions\n' "$name"
    case "$named_runs" in
      *" $run_id "*)
        printf 'run %s has ended. GitHub restarts one job of a run at a time, so start this\n' "$run_id"
        printf 'one only once the job above has finished:\n'
        ;;
      *)
        printf 'run %s has ended, so waiting longer changes nothing. Start the job again, then\n' "$run_id"
        printf 'run this wait again:\n'
        ;;
    esac
    named_runs="$named_runs$run_id "
    printf '  gh run rerun --job %s%s\n' "$job_id" "${REPO:+ --repo $REPO}"
  done <<<"$STALE_CHECKS"
}

# The last line of a TIMEOUT: what stood in the way of GREEN, or, in a wait for
# the merge itself, what is known of the workflows a ruleset requires.
explain_timeout() {
  if [ "$UNTIL_GREEN" -eq 1 ]; then
    printf 'GREEN was not proved: %s.\n' "${GREEN_BLOCKER:-the pull request never read MERGEABLE}"
  elif [ -n "$WORKFLOWS_NOTE" ]; then
    printf 'Note: %s.\n' "$WORKFLOWS_NOTE"
  fi
}
