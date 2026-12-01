---
type: decision
status: active
created: 2026-12-01
updated: 2026-12-01
promoted_at: 2026-12-01T05:12:40Z
promoted_hash: sha256:15e91c031cc43f74caa69614cd08a45ebf6fccbfeafce0869f693efe3cbd1a01
pr_number: 3952
tags: [promoted, decisions]
---

# GAIA Next Usage Pause

Before `/gaia-next` takes a job, `gaia-next.sh pick` compares the session's own 5-hour and 7-day usage readings with two human-set lines (default 90). At or past a line it takes no job and prints a `pause` job object; the command stops the loop and schedules one one-shot resume a few minutes after that window resets. [[GAIA Next]] owns the behavior and edge cases, [[Autonomy Switch]] owns the line fields, and the `gaia-next.sh` header owns the `pause` output shape.

## Decisions

- **Pause between jobs, never inside one.** Only `pick` reads the lines or runs the check. A loop that starts a plan task or an audit near a limit hits the limit mid-job and leaves half-done work; between jobs, every job already resumes from its own saved state, so stopping there loses nothing.
- **The lines are the human's, in the protected autonomy file.** The windows belong to the account, not the project, so other Claude use draws from them and only the human knows how much headroom to keep. The protected folder's write guard keeps Claude from raising its own line. The lines apply whatever the switch says, so a human can bound an attended loop too, and a file holding only lines reads as switch off.
- **Fail open on the reading, fall back to 90 on the setting.** A missing reading, a missing window or a reset already passed never stops a job, because a pause on a guess would stall a loop for hours. An invalid or unreadable line reads as 90, never as no line, so a typo cannot disable the bound.
- **The session's own reading only.** The cross-session fallback the statusline reader offers may belong to another account sharing the cache, so a session with no reading of its own (headless) never pauses.
- **The window that resets last.** When both windows are over, the pause names the later reset, so one resume clears both instead of resuming into a second pause.
- **One one-shot cron per pause.** `ScheduleWakeup` clamps to an hour, so waiting out a 7-day reset would chain many wakes; one `CronCreate` one-shot pinned a couple of minutes past the reset restarts the same loop with one scheduled wake. The resumed iteration is an ordinary run, so it re-reads everything at pick.
- **Attended runs ask once.** An unattended run (switch live, or not an interactive terminal session) pauses on its own. An attended run asks, with the pause recommended, and `Take the job anyway` re-picks with `--skip-usage` for that pick only. The picker ignores the flag in an unattended run, so no driver can skip its own bound.
- **The red-band handoff answers first.** A session at its context red band hands off before any usage pause: the one-shot cron lives in the session, and a session at its red band is ending ([[GAIA Next Red-Band Handoff]]).
