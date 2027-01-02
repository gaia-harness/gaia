# Usage limits

GAIA's mod watches the account's 5-hour and 7-day windows and tells you when one matters. Do what its note says. This file says how to save, how to go on, and what to check before an audit. What the person sees and can choose: `wiki/concepts/Usage Limits.md`.

## Saving the state

1. Finish the step you are in. Start nothing new.
2. Commit and push work that is at a clean point, when the running command lets you commit.
3. Bring `STATE.md` up to date by `.claude/doctrine/execution.md` `## Run folder`, or write one when there is none. Name the next step, and every background agent or workflow you stop, with what it still owes.

## After the pause

GAIA's note that the limit has reset starts you again. Read `STATE.md`, start again what you stopped, and go on with the next step.

When a note says that GAIA no longer starts you, or the person chose to save and stop, nothing starts you again. Go on when they say so.

## When nothing starts the work again

After "Save and stop now" and in a headless run:

1. Run `bash .gaia/scripts/usage.sh handoff`. When it prints lines, write them into `STATE.md`.
2. Say when the limit resets. With a person there, add that they can write in this session to go on.
3. In a headless run, print one line that says to start a new session after the reset and paste the prompt below. Then print the prompt in a bare fenced block: the first line `handoff` printed, verbatim, as the step to run first, then the absolute path of the state file, the goal and the next step. The second line it printed is used only when the run's own record step never runs.

## Before an audit

An audit's model calls run in sessions of their own, which never load the mod, so nothing pauses an audit at the limit. Run `bash .gaia/scripts/rate-limits.sh read`. Each window's line says `at its <red>% line` when it has reached the person's red percentage.

- **No window at its line, or the person asked for no pause until that window resets:** start the audit.
- **Headless, with the 5-hour window at its line:** do not start it. Save the state, and end the run by `## When nothing starts the work again`. The 7-day window alone does not hold the audit back.
- **Anything else:** ask one `AskUserQuestion`, header `Usage`, that names the window, its percentage and its reset. Options: `Wait until <reset>` (one `CronCreate` with `recurring: false`, pinned two minutes after the reset, and start the audit then) and `Start it now` (at the limit the audit stops and says so). Recommend waiting for the 5-hour window, and starting for the 7-day window, whose reset can be days off: that option comes first and its label ends ` (Recommended)`. Ask once per audit.

## The 7-day window in a headless run

At its line it stops no work that was asked for. Defer optional heavy work: fitness sweeps, tuning trials, debt batches.
