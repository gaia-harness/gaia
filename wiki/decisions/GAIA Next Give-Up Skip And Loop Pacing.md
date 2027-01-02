---
type: decision
status: active
created: 2026-12-01
updated: 2027-01-03
promoted_at: 2026-12-01T09:05:51Z
promoted_hash: sha256:7b22bac053d1a41d936965d7461d1af34cdb6eeccc3543a83b81177904a6ee3c
pr_number: 3960
tags: [promoted, decisions]
---

# GAIA Next Give-Up Skip and Loop Pacing

A `/loop` running `/gaia-next` skips a pull request this session already gave up on until a new commit or new activity lands on it, and a self-paced loop schedules its next wake itself after every ending that continues the loop. [[GAIA Next]] owns the skip's behavior and releases, `.gaia/scripts/gaia-next-give-up-lib.sh` owns its test (`gaia_next_give_up_skip`) and the record (`gaia_next_give_up_write`), and `.claude/skills/gaia-next/SKILL.md` `## 3. End the run` owns each ending's wake or stop.

## Decisions

- **Skip by a recorded fact, in every run, in one session.** The unattended park already held a stuck pull request, but an attended loop parks nothing, so the picker handed the same pull request back on every wake and debt fixes never ran. The give-up record is the attended counterpart: the picker skips by comparing values, not by a model's judgment, and scoping it to `CLAUDE_CODE_SESSION_ID` leaves every other session free to take the pull request.
- **Release on the pull request's own head and last-updated time.** A new commit moves `headRefOid` wherever it was pushed from, and a comment, review or label moves `updatedAt`, so a review arriving mid-loop lets the same session tend it again. Both come from the picker's `gh pr list` call. A CI rerun moves neither, so an infrastructure failure fixed by a rerun waits for a push, new activity or a fresh session, an accepted limit.
- **The writer reads what it records.** `gaia-next-give-up.sh` fetches the head and updated time itself and builds the JSON with `jq --arg`, so the model never composes a path or a record. A wait for a review is decided from the comments, so there the run takes both values before it reads them and passes them to the writer: a review posted after the read then differs from the record. After an ending it runs as the run's last action on the pull request, and after the park when there is one, so the park's own comment is inside the recorded updated time and does not release the skip.
- **A wait for a review holds in every session.** No session can do anything on such a pull request while it has no merge conflict, and it is not parked, because a park releases only on a new commit, while an approval or a review comment has to release it too. So its record carries `every_session`, unless the run withheld comments that an attended session still has to see, and the picker does not apply that record to a `CONFLICTING` pull request, since a conflict is work a session can do and a merge to the base branch moves neither the head nor the last-updated time.
- **Before a merge that is put to the person, the record comes first.** A refusal in Claude Code's own prompt ends the turn, so nothing can be written after it. An approved merge clears the record: queueing a merge does not move the last-updated time, so a record left standing would hide the pull request when a check fails later.
- **Every unknown is no skip.** A missing session id (unless the record holds for every session), an absent, corrupt or incomplete record, an unkeyable branch or an empty pull request value offers the pull request. This differs on purpose from the parked marker, where an unreadable marker still stands: a wrongly kept park costs one wake, a wrongly kept give-up would hide a pull request for good.
- **One record per branch, last writer wins.** A second session's give-up replaces the first, so the first session re-tends the pull request once and records again; a per-session record was not worth its extra state.
- **A checks-running ending is a wait, not a give-up.** A required check that never started (queued with no runner, or Expected with no run while no other GitHub Actions job runs on the head), or one that came back `STALE_CHECK` after its job was restarted, is not running, so it takes the no-progress ending and is skipped like any other stuck pull request. A person's `Stop here` answer to the audit's question is the exception: in a pull request job or a debt job, it records a give-up even while a required check runs. Otherwise a running check records nothing and wakes a self-paced loop 300 seconds out so the next wake finds the checks finished; every other continuing ending wakes 60 seconds out, because `ScheduleWakeup`'s own idle default of 20 to 30 minutes would stall a loop with work queued, and the command cannot know the next job without picking.
- **Failures stop a self-paced loop.** A failed pick or worktree, or a step 1 ending, calls `ScheduleWakeup` with `stop: true`, so the loop does not wake into the same failure; a step 1 ending for a missing hook script calls nothing. A fixed-interval loop keeps its cron interval throughout.
- **`/goal` stays out of the queue driver.** A goal ends on a model's reading of the transcript, which would replace the picker's deterministic stop outputs, so a human may set one for a single job but GAIA never runs `/gaia-next` under it.
- **The usage pause in a backgrounded loop depends on the GAIA mod.** The pause acts only on the reading that mod stores ([[Usage Limits]]), whatever the status bar does. The mod has not been tested in an unattended `claude --bg` session; where it does not run, such a loop never pauses for usage.
