# Rate-limit checkpoint

The header above names a usage window that reached a band, then prints the reading: one line per window from `bash .gaia/scripts/rate-limits.sh read`. The checkpoint acts on this session's own reading, and the reader prints each window's band word (`warning` or `critical`) on its line when the window is in a band. The hook cannot see whether a human is present, so judge it by `wiki/concepts/Autonomy Switch.md`: a `/loop` in an interactive session with the autonomy switch off has one. The dispatch that triggered the hook already ran; this policy governs your next dispatches.

Bands are `warning` and `critical`. The 5-hour window uses one set of bands; the 7-day bands follow the account's plan tier. Every value and the tier sets live in `.gaia/scripts/rate-limits-lib.sh`; this file spells none.

## Human present, 5-hour window at or above the warning band

Ask one `AskUserQuestion` (header `Rate limit`), recommendation first and its label ending `(Recommended)`. Options:

- `Chunk it`: offered when the work splits at a phase boundary.
- `Wait until HH:MM` (the reset time): offered when the reader's projection reaches 100% before the reset. A projection of `unknown` counts as not reaching it.
- `Push through`: always offered (it draws paid credits).

Recommend `Chunk it` when it is offered beside `Wait until`; `Wait until` when it is offered without `Chunk it`; otherwise `Push through`. When only `Push through` qualifies, ask nothing and proceed.

Never offer a smaller model: nothing verifies that a smaller model draws less from the same pool.

## No human

Never ask.

- At the warning band, chunk the work at the next phase boundary.
- At the critical band, commit and push work that is at a clean point, bring STATE.md up to date by `.claude/doctrine/execution.md` `## Run folder` (write one when there is none), then stop with a continuation prompt naming the reset time (`## The continuation prompt`). Under a self-pacing loop, schedule the wakeup after the reset.

Outside such a loop nothing resumes the work after the reset; the continuation prompt is the only way back.

## The continuation prompt

1. Run `bash .gaia/scripts/usage.sh handoff`. When it prints lines, write them into STATE.md.
2. Print one line: start a new session after the reset, with its time, and paste the prompt below.
3. Print the prompt in a bare fenced block: the first line `handoff` printed, verbatim, as the step to run first, then the absolute path of the state file, the goal and the next step. The second line it printed is used only when the run's own record step never runs.

## Coordinated lane

Send the reading to the coordinator and ask the maintainer nothing. With no answer from the coordinator, apply the no-human policy.

## The 7-day window

It never gates a single dispatch. At or above the warning band it names optional heavy work for deferral: fitness sweeps, tuning trials, debt batches.

## Before a fan-out

Each large fan-out step runs `bash .gaia/scripts/rate-limits.sh read` before it dispatches, whatever the hook's once-per-band marker says. It opens this file only when a reader line prints `warning` or `critical`.
