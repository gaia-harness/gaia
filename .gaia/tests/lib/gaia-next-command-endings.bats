#!/usr/bin/env bats
# Flow test: each ending of the /gaia-next command's `## 3. End the run` carries
# its own outcome in its own bullet. Every assertion reads one bullet only, so
# no bullet passes on a sibling's text.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/lib/gaia-next-command-endings.bats < /dev/null

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  COMMAND_FILE="$REPO_ROOT/.claude/skills/gaia-next/SKILL.md"
}

# The bullet of step 3 whose text opens with "- **<lead>", through the line before the next top-level bullet.
ending() {
  awk -v lead="- **$1" '
    /^## 3\. End the run/ { inside = 1; next }
    !inside { next }
    found && /^- \*\*/ { exit }
    index($0, lead) == 1 { found = 1 }
    found { print }
  ' "$COMMAND_FILE"
}

opening() {
  awk '/^## 3\. End the run/{f=1;next} f&&/^- \*\*/{exit} f' "$COMMAND_FILE"
}

@test "/gaia-next: the no-progress pr bullet covers an infrastructure check failure, parks with --reason question only in an unattended run, then runs the give-up writer as its last action on the PR" {
  local bullet before_park before_exit before_wake before_writer
  bullet=$(ending 'A pr job that ended with no progress')
  [ -n "$bullet" ]
  [[ "$bullet" == *'a required check failing on infrastructure the run cannot fix'* ]]
  [[ "$bullet" == *'In an unattended run'*'park the PR first'*'autonomy-park.sh --reason question --pr <pr> --detail'* ]]
  [[ "$bullet" == *"in every run and as the run's last action on the PR, record the give-up: \`bash .gaia/scripts/gaia-next-give-up.sh --pr <pr> --branch <branch>\`"* ]]
  [[ "$bullet" == *'Never write the record by hand'* ]]
  [[ "$bullet" == *'ExitWorktree({action: "keep"})'* ]]
  # Order: park, then the writer, then the wake, then ExitWorktree.
  before_park=${bullet%%autonomy-park.sh*}
  before_exit=${bullet%%ExitWorktree*}
  before_writer=${bullet%%gaia-next-give-up.sh*}
  before_wake=${bullet%%ScheduleWakeup*}
  [ ${#before_park} -lt ${#before_writer} ]
  [ ${#before_writer} -lt ${#before_wake} ]
  [ ${#before_wake} -lt ${#before_exit} ]
}

@test "/gaia-next: only the no-progress pr bullet holds the give-up writer's command, and that ending excludes a pushed commit, a merge, a close, and a running required check" {
  local bullet lead
  [ "$(grep -c 'gaia-next-give-up.sh' "$COMMAND_FILE")" -eq 1 ]
  [ "$(grep -c 'autonomy-park.sh --reason question' "$COMMAND_FILE")" -eq 1 ]
  bullet=$(ending 'A pr job that ended with no progress')
  [[ "$bullet" == *'gaia-next-give-up.sh'* ]]
  [[ "$bullet" == *'no commit pushed, and the PR neither merged nor closed'* ]]
  [[ "$bullet" == *'no required check still running'* ]]
  for lead in 'The job finished' 'A pr job that ended with its required' 'A pull request that only waits' 'A merge the person did not approve' 'A park:'; do
    bullet=$(ending "$lead")
    [ -n "$bullet" ] || { echo "no bullet: $lead"; return 1; }
    [[ "$bullet" == *gaia-next-give-up.sh* ]] && { echo "writer in: $lead"; return 1; }
    [[ "$bullet" == *'autonomy-park.sh --reason question'* ]] && { echo "park call in: $lead"; return 1; }
  done
  true
}

@test "/gaia-next: a wait for a review parks nothing and is recorded for every session, and a merge the person did not approve is parked as merge-ready with nobody present and recorded before its command runs" {
  local bullet before_merge
  bullet=$(ending 'A pull request that only waits for a review on GitHub')
  [[ "$bullet" == *'`AWAITING_REVIEW`'* ]] || return 1
  [[ "$bullet" == *'Park nothing'* ]] || return 1
  [[ "$bullet" == *'read the comments again'*'steps 2 to 4 of the no-progress ending above'*'`--every-session`'*'`withheld`'* ]] || return 1
  bullet=$(ending 'A merge the person did not approve')
  [[ "$bullet" == *'nobody present'*'autonomy-park.sh --reason merge-ready --pr <pr>'*'steps 2 to 4'* ]] || return 1
  before_merge=$(grep -F '**Before a merge that is put to the person**' "$COMMAND_FILE")
  [[ "$before_merge" == *'in any job: first record the give-up'*'Once the merge command has run'*'`--clear`'* ]]
}

@test "/gaia-next: each continuing ending's bullet schedules the next wake 60 seconds out in its own text, and the park bullet does what autonomy-park.sh prints and starts no other job before that wake, scheduling no work on the parked item" {
  local bullet lead
  for lead in 'The job finished' 'A pr job that ended with no progress' 'A park:'; do
    bullet=$(ending "$lead")
    [ -n "$bullet" ] || { echo "no bullet: $lead"; return 1; }
    [[ "$bullet" == *'In a self-paced `/loop`'*'`ScheduleWakeup` with `delaySeconds` 60'* ]] || { echo "no 60s wake in: $lead"; return 1; }
  done
  bullet=$(ending 'A park:')
  [[ "$bullet" == *'autonomy-park.sh'*'prints what to do next; do it, and start no other job this run'* ]]
  [[ "$bullet" == *'scheduling no work on the parked item'* ]]
  bullet=$(ending 'A pr job that ended with no progress')
  [[ "$bullet" == *'start no other job this run'* ]]
  [[ "$bullet" == *'scheduling no work on the PR'* ]]
}

@test "/gaia-next: only the checks-running bullet schedules the next wake 300 seconds out" {
  local bullet
  bullet=$(ending 'A pr job that ended with its required checks still running')
  [ -n "$bullet" ]
  [[ "$bullet" == *'`ScheduleWakeup` with `delaySeconds` 300'* ]]
  [[ "$bullet" == *'park nothing and record nothing'* ]]
  [ "$(grep 'delaySeconds' "$COMMAND_FILE" | grep -c '300')" -eq 1 ]
}

@test "/gaia-next: a fixed-interval loop and a one-off run schedule no wake after a job" {
  local text
  text=$(opening)
  [ -n "$text" ]
  [[ "$text" == *'applies inside a self-paced `/loop` only'* ]]
  [[ "$text" == *'a fixed-interval `/loop` calls no `ScheduleWakeup` and its cron job keeps its interval'* ]]
  [[ "$text" == *'a one-off `/gaia-next` calls no `ScheduleWakeup` and no `CronCreate`'* ]]
}

@test "/gaia-next: a failed park or writer is reported and blocks neither the writer nor the ending" {
  local bullet
  bullet=$(ending 'A pr job that ended with no progress')
  [ -n "$bullet" ]
  [[ "$bullet" == *'A failed park is reported, and the writer still runs'* ]]
  [[ "$bullet" == *'A failed `ExitWorktree` is reported'* ]]
  [[ "$bullet" == *"A failed writer's stderr line is reported, and the park stands"* ]]
  [[ "$bullet" == *'None of them blocks the ending'* ]]
}

@test "/gaia-next: a failed pick or worktree and each step 1 ending stop a self-paced loop, except that a missing hook script calls nothing, and leave a fixed-interval loop's cron job as it is" {
  local bullet
  bullet=$(ending 'A failed pick or worktree, or a step 1 ending')
  [ -n "$bullet" ]
  [[ "$bullet" == *'`gaia-next.sh pick` exited non-zero'* ]]
  [[ "$bullet" == *'`gaia-next.sh worktree` exited non-zero in a pr job'* ]]
  [[ "$bullet" == *'a debt branch, a named branch with an open pull request, a dirty checkout, or a missing hook script'* ]]
  [[ "$bullet" == *'When a missing hook script ended it, call nothing, as step 1 says.'* ]]
  [[ "$bullet" == *'Otherwise, in a self-paced `/loop`, call `ScheduleWakeup` with `stop: true`'* ]]
  [[ "$bullet" == *'A fixed-interval `/loop` makes no `CronDelete`, and its cron job keeps its interval'* ]]
}
