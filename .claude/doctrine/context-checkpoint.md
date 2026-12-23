# Context checkpoint

The header above names the band this session's context reached, the session id and the fallback save path. Apply this yourself: the hook cannot see whether a person is present or work is in flight.

## When

Act once no background task, sub-agent or monitor is running and nothing is half-applied. Until then, finish the step.

## Save first, then ask

1. Commit and push work that is at a clean point.
2. Save your place before you ask anything, never in the scratchpad: in the research folder's current-state file when there is one, else in `.gaia/local/runs/<branch>/STATE.md`, or in `.gaia/local/runs/session-<session id>/STATE.md` on the default branch or a detached HEAD with no run folder.
3. STATE.md holds the goal, open decisions and re-verify commands under `Facts`, done items in a `Status checklist`, and the next step as the one `NEXT:` line. At most 4 KB, rewritten in place. Keep a `## Parked` section unchanged: it is a park's saved state.
4. With a person present, ask one `AskUserQuestion` (header `Checkpoint`) with exactly two options, `Continue here` and `Clear and resume`, the recommended one first and marked `(Recommended)`, with a one-line reason.

## Recommending

- **Red**: `Clear and resume`, unless the rest is a few steps, runs mostly in sub-agents, or would be riskier to hand off now than to finish. Nearly done is a reason to recommend `Continue here`, never to skip the save or the question.
- **Fire and skull**: always `Clear and resume`, with the band as the reason. After skull, auto-compaction can lose work in flight.

## Answers

- `Continue here`: keep working until the next band. A `/gaia-next` run finishes its current job and takes no new one.
- `Clear and resume`: print one line (run `/clear`, then paste the prompt below) and a continuation prompt naming the state file, the goal and the next step. Then end the turn with no further tool calls. Inside a `/loop` running `/gaia-next`, first end the old loop (`## 3. End the run`), then print the same line with the loop restart prompt that `.claude/skills/gaia-next/SKILL.md` `## 2. Pick the job` gives for `handoff`, in place of the continuation prompt.

## Carry the run's cost across

Before printing any continuation prompt, run `bash .gaia/scripts/usage.sh handoff`. When it prints lines, write them into STATE.md. The first runs verbatim as the prompt's first step. The second is used only if the skill's own record step never runs.

## Unattended

A `/loop` in an interactive session with the switch off has a person: ask. With nobody able to answer (`wiki/concepts/Autonomy Switch.md`), never ask. At red and fire, save and continue. At skull, save, print the continuation prompt in a bare fenced block, report, and stop. In a `/loop` running `/gaia-next` the next iteration is at or past the red band, so it takes no new job and hands off the loop instead of resuming from the saved state (`.claude/skills/gaia-next/SKILL.md`, `## 2. Pick the job`).
